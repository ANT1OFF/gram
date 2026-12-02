import { InvalidState } from "@gram/contracts";
import {
  isSharedHeldName,
  isSharedPath,
  SHARED_ABSENT,
  SHARED_FILE_MAX_BYTES,
  SHARED_FILES_MAX,
  SHARED_FOLDER_MAX_BYTES,
  SHARED_PART_BYTES,
  SHARED_RESERVED_PREFIX,
  type SharedEntry,
  type SharedListing,
  type SharedPart,
} from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  utimes,
  writeFile,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isStrictlyInside, realPath } from "@gram/git";
import { DAY_MS } from "../zone-time.ts";
import { bytesOf } from "./bytes.ts";
import { withFolderLock } from "./folder-lock.ts";
import { KNOWN_HASHES, type Known, readKnownHashes, writeKnownHashes } from "./known-hashes.ts";
import { bytesUnder, sharedRoom } from "./room.ts";

const INCOMING = `${SHARED_RESERVED_PREFIX}incoming`;
const MIRROR_MARKER = `${SHARED_RESERVED_PREFIX}mirror`;
const MIRROR_ID = /^[0-9a-f-]{16,64}$/;
const TRASH_BY_DELETE_TIME = `${SHARED_RESERVED_PREFIX}trash`;
/** How long a file a sync deleted stays in the folder's trash before it is gone. */
export const SHARED_TRASH_KEEP_MS = 7 * DAY_MS;
const TRASH_PRUNE_EVERY_MS = 60 * 60 * 1000;
const MAX_DEPTH = 32;
/** What a write refused for want of room starts with, as a host of any release words it. */
export const SHARED_FOLDER_FULL = "The shared folder is full";
const MAX_HELD = SHARED_FILES_MAX;
const isMarkerOrHashes = (name: string) => name === MIRROR_MARKER || name.startsWith(KNOWN_HASHES);

export interface SharedWrite {
  readonly path: string;
  readonly offset: number;
  /** Base64. */
  readonly data: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly sha256: string;
  /** The hash the file there must still have for this write to land; `absent` for none. */
  readonly ifMatch: string;
}

/**
 * How an agent's tool asks the tree to write or remove. Its `ifMatch` is held against a fresh hash
 * of the bytes there, not one remembered by size and time. The real path of the file's folder must
 * be inside the folder's, through plain folders spelled as named, just before the step. A file it
 * replaces first gets a second name in a new trash bin, or isn't replaced (`setAside` answers that
 * name). And no room is made by emptying the trash.
 */
export interface SharedCareful {
  readonly careful: true;
}

/** A second name `sharedTree`'s `setAside` gave the file a write replaces, outside the folder. */
export interface SetAside {
  readonly path: string;
  /** Removes that name, when the write it was taken for didn't land. */
  readonly drop: () => Promise<void>;
}

/** A shared folder's files on one machine, read and written as a sync does. */
export interface SharedTree {
  readonly root: string;
  /** Makes the folder when it isn't there; answers where it is. */
  readonly open: Effect.Effect<string, InvalidState>;
  /**
   * Lists the folder, and counts toward its room every plain file's bytes there, listed or not
   * (held, past a cut, leftovers under Gram's own names), but the trash, which the room keeps
   * apart, and the files on their way in, which hold their own.
   */
  readonly list: Effect.Effect<SharedListing, InvalidState>;
  readonly read: (
    path: string,
    offset: number,
    length: number,
  ) => Effect.Effect<SharedPart, InvalidState>;
  /**
   * Takes in one part of a file. The first part checks the room and holds the file's whole size
   * with nothing awaited between, so files coming in side by side can't both pass on one room.
   */
  readonly write: (
    write: SharedWrite,
    careful?: SharedCareful,
  ) => Effect.Effect<{ readonly placed: boolean; readonly setAside?: string }, InvalidState>;
  readonly remove: (
    path: string,
    ifMatch: string,
    careful?: SharedCareful,
  ) => Effect.Effect<{ readonly removed: boolean; readonly trash?: string }, InvalidState>;
  /** Where the trash holds each path a remove put there, newest first. */
  readonly trashed: Effect.Effect<ReadonlyMap<string, ReadonlyArray<string>>, InvalidState>;
  /**
   * Copies the plain file at `from` (a path in the folder, or a file `remove` put in the trash) to a
   * new file `into`, outside the folder, once `admit` takes its size: a copy-on-write clone where the
   * file system makes one, and otherwise a copy of at most that size through the file it opened,
   * never through a link. Refused through a part that isn't a folder, as `read` is. Answers the
   * size copied, `"gone"` when the file isn't there or isn't the same file once copied, and
   * `"refused"` when `admit` turned it away; `into` is left only for a size.
   */
  readonly snapshot: (
    from: string,
    into: string,
    admit: (size: number) => boolean,
  ) => Effect.Effect<number | "gone" | "refused", InvalidState>;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const codeOf = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined;

const invalid = (message: string) => new InvalidState({ message });

const attempt = <A>(what: string, run: () => Promise<A>): Effect.Effect<A, InvalidState> =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      error instanceof InvalidState ? error : invalid(`${what}: ${messageOf(error)}`),
  });

/** Copies at most `size` bytes of the open file `from` into a new file `into`, through both handles. */
export const copyBounded = async (from: FileHandle, into: string, size: number) => {
  const target = await open(into, "wx", 0o600);
  try {
    const buffer = Buffer.alloc(Math.min(size, SHARED_PART_BYTES));
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await from.read(
        buffer,
        0,
        Math.min(buffer.length, size - offset),
        offset,
      );
      if (bytesRead === 0) break;
      await target.write(buffer, 0, bytesRead, offset);
      offset += bytesRead;
    }
  } finally {
    await target.close();
  }
};

/**
 * Whether nothing is at `path` under `root` by that exact spelling, in every part: on a file
 * system that matches names without regard to case or normalization, a file or a folder above it
 * renamed to another spelling leaves the old path gone, though it still opens.
 */
export const goneByName = async (root: string, path: string): Promise<boolean> => {
  const absolute = join(root, ...path.split("/"));
  const there = await lstat(absolute).then(
    () => true,
    (error: unknown) => (codeOf(error) === "ENOENT" ? false : undefined),
  );
  if (there !== true) return there === false;
  let folder = root;
  for (const part of path.split("/")) {
    const names = await readdir(folder).catch(() => undefined);
    if (names === undefined) return false;
    if (!names.includes(part)) return true;
    folder = join(folder, part);
  }
  return false;
};

/**
 * The SHA-256 of the bytes at `path` under `root` now, reached through plain folders only and read
 * without following a link: `absent` when nothing is there, `undefined` when it can't be read so.
 */
export const hashNowAt = async (root: string, path: string): Promise<string | undefined> => {
  let at = root;
  for (const part of path.split("/").slice(0, -1)) {
    at = join(at, part);
    const info = await lstat(at).catch(() => undefined);
    if (info === undefined) return SHARED_ABSENT;
    if (!info.isDirectory()) return undefined;
  }
  const info = await lstat(join(at, path.split("/").at(-1)!)).catch(() => undefined);
  if (info === undefined) return SHARED_ABSENT;
  if (!info.isFile()) return undefined;
  return hashFile(join(root, ...path.split("/"))).catch(() => undefined);
};

/** A file's SHA-256, read without following a link. */
export const hashFile = async (path: string): Promise<string> => {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const hash = createHash("sha256");
    for await (const chunk of bytesOf(handle.createReadStream({ autoClose: false })))
      hash.update(chunk);
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
};

/** The shared folder at `root` on this machine; `maxBytes` the most a sync fills it to. */
export const sharedTree = (
  root: string,
  maxBytes: number = SHARED_FOLDER_MAX_BYTES,
  options: {
    readonly now?: () => number;
    /**
     * Gives the file a write is about to replace a second name outside the folder, by a hard link
     * on the same file system, for the shared store, before the write's rename replaces it: the
     * path is never absent, and a crash leaves the folder as it was. Answers that name, or
     * `undefined` to let the write replace the file as before.
     */
    readonly setAside?: (absolute: string, size: number) => Promise<SetAside | undefined>;
    /** Told where in the trash `remove` moved the file at `absolute`. */
    readonly trashed?: (absolute: string, kept: string) => void;
  } = {},
): SharedTree => {
  const base = resolve(root);
  const now = options.now ?? Date.now;
  const trashAt = join(base, TRASH_BY_DELETE_TIME);
  const room = sharedRoom(base, maxBytes, {
    now,
    trash: trashAt,
    countFiles: () =>
      bytesUnder(
        base,
        (absolute, depth) =>
          depth === 0 &&
          (absolute === trashAt || isMarkerOrHashes(absolute.slice(base.length + 1))),
      ),
  });

  const known = new Map<string, Known>();
  let knownChanged = false;
  let knownRead: Promise<void> | undefined;
  const knownFromDisk = () =>
    (knownRead ??= readKnownHashes(base).then((kept) => {
      for (const [path, entry] of kept) if (!known.has(path)) known.set(path, entry);
    }));
  const knowAs = (path: string, entry: Known) => {
    known.set(path, entry);
    knownChanged = true;
  };
  const forget = (path: string) => {
    if (known.delete(path)) knownChanged = true;
  };

  const readMirror = async (): Promise<string | undefined> => {
    const text = await readFile(join(base, MIRROR_MARKER), "utf8").catch((error: unknown) => {
      if (codeOf(error) === "ENOENT" || codeOf(error) === "EISDIR") return undefined;
      throw error;
    });
    const id = text?.trim();
    return id !== undefined && MIRROR_ID.test(id) ? id : undefined;
  };

  const mirrorNameMadeIfLost = async (): Promise<string> => {
    const found = await readMirror();
    if (found !== undefined) return found;
    await mkdir(base, { recursive: true, mode: 0o700 });
    const marker = join(base, MIRROR_MARKER);
    const notAMarker = await lstat(marker).then(
      () => true,
      () => false,
    );
    if (notAMarker) await rm(marker, { recursive: true, force: true });
    const id = randomUUID();
    const made = await writeFile(marker, id, { flag: "wx", mode: 0o600 }).then(
      () => true,
      (error: unknown) => {
        if (codeOf(error) === "EEXIST") return false;
        throw error;
      },
    );
    if (made) return id;
    const other = await readMirror();
    if (other === undefined) throw invalid(`Couldn't name the shared folder at ${base}`);
    return other;
  };

  const trashFolderNeverALink = async (make: boolean): Promise<string | undefined> => {
    const trash = join(base, TRASH_BY_DELETE_TIME);
    if (make)
      await mkdir(trash, { mode: 0o700 }).catch((error: unknown) => {
        if (codeOf(error) !== "EEXIST") throw error;
      });
    const info = await lstat(trash).catch(() => undefined);
    if (info === undefined) return undefined;
    if (!info.isDirectory()) throw invalid(`${trash} isn't a folder`);
    return trash;
  };

  const emptyTrashOlderThan = async (keepMs: number) => {
    const trash = await trashFolderNeverALink(false);
    if (trash === undefined) return;
    const at = now();
    let emptied = false;
    for (const name of await readdir(trash)) {
      const made = Number.parseInt(name, 10);
      if (Number.isFinite(made) && at - made < keepMs) continue;
      await rm(join(trash, name), { recursive: true, force: true });
      emptied = true;
    }
    if (emptied) await room.countTrash();
  };

  let prunedAt = Number.NEGATIVE_INFINITY;
  const pruneTrash = async () => {
    if (now() - prunedAt < TRASH_PRUNE_EVERY_MS) return;
    prunedAt = now();
    await emptyTrashOlderThan(SHARED_TRASH_KEEP_MS).catch(() => undefined);
  };

  const resolveIn = async (path: string): Promise<string> => {
    if (!isSharedPath(path)) throw invalid(`Not a path in a shared folder: ${path}`);
    const parts = path.split("/");
    let at = base;
    for (const part of parts.slice(0, -1)) {
      at = join(at, part);
      const info = await lstat(at).catch((error: unknown) => {
        if (codeOf(error) === "ENOENT") return undefined;
        throw error;
      });
      if (info === undefined) break;
      if (!info.isDirectory()) throw invalid(`${path} goes through something that isn't a folder`);
    }
    return join(base, ...parts);
  };

  const hashOf = async (absolute: string, path: string): Promise<string> => {
    const info = await lstat(absolute).catch((error: unknown) => {
      if (codeOf(error) === "ENOENT") return undefined;
      throw error;
    });
    if (info === undefined) return SHARED_ABSENT;
    if (!info.isFile()) throw invalid(`${path} isn't a plain file`);
    await knownFromDisk();
    const before = known.get(path);
    if (before !== undefined && before.size === info.size && before.mtimeMs === info.mtimeMs)
      return before.sha256;
    const sha256 = await hashFile(absolute);
    knowAs(path, { size: info.size, mtimeMs: info.mtimeMs, sha256 });
    return sha256;
  };

  const hashNow = async (absolute: string, path: string, careful: SharedCareful | undefined) => {
    if (careful === undefined) return hashOf(absolute, path);
    await confinedParent(path);
    if (await goneByName(base, path)) return SHARED_ABSENT;
    const info = await lstat(absolute).catch(() => undefined);
    if (info === undefined) return SHARED_ABSENT;
    if (!info.isFile()) throw invalid(`${path} isn't a plain file`);
    return hashFile(absolute);
  };

  const confinedParent = async (path: string) => {
    const parts = path.split("/").slice(0, -1);
    let at = base;
    for (const part of parts) {
      if (!(await readdir(at)).includes(part)) {
        const alias = await lstat(join(at, part)).then(
          () => true,
          () => false,
        );
        if (alias) throw invalid(`${path} isn't spelled as the folder has it`);
        break;
      }
      at = join(at, part);
      const info = await lstat(at).catch(() => undefined);
      if (info !== undefined && !info.isDirectory())
        throw invalid(`${path} goes through something that isn't a folder`);
      if (info === undefined) return;
    }
    const real = await realPath(at);
    const top = await realPath(base);
    if (real !== top && !isStrictlyInside(top, real))
      throw invalid(`${path} isn't inside the shared folder`);
  };

  const linkedIntoTrash = async (
    absolute: string,
    path: string,
    size: number,
  ): Promise<SetAside | undefined> => {
    try {
      const trash = (await trashFolderNeverALink(true))!;
      const bin = join(trash, `${now()}-${randomBytes(4).toString("hex")}`);
      await mkdir(bin, { mode: 0o700 });
      const kept = join(bin, ...path.split("/"));
      await mkdir(dirname(kept), { recursive: true, mode: 0o700 });
      await link(absolute, kept);
      room.trashed(size);
      return { path: kept, drop: () => rm(bin, { recursive: true, force: true }) };
    } catch {
      return undefined;
    }
  };

  const trashed = attempt("Couldn't list the shared folder's trash", async () => {
    const found = new Map<string, string[]>();
    const trash = await trashFolderNeverALink(false);
    if (trash === undefined) return found;
    const walk = async (folder: string, prefix: string, depth: number): Promise<void> => {
      if (depth > MAX_DEPTH) return;
      for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
        const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
        if (entry.isDirectory()) await walk(join(folder, entry.name), path, depth + 1);
        else if (entry.isFile())
          found.set(path, [...(found.get(path) ?? []), join(folder, entry.name)]);
      }
    };
    for (const bin of (await readdir(trash)).toSorted().toReversed()) {
      const at = join(trash, bin);
      if ((await lstat(at).catch(() => undefined))?.isDirectory() === true) await walk(at, "", 0);
    }
    return found;
  });

  const openFolder = attempt("Couldn't make the shared folder", async () => {
    await mkdir(base, { recursive: true, mode: 0o700 });
    const info = await lstat(base);
    if (!info.isDirectory()) throw invalid(`${base} isn't a folder`);
    return base;
  });

  const list = attempt("Couldn't list the shared folder", async () => {
    const mirror = await mirrorNameMadeIfLost();
    await knownFromDisk();
    const entries: SharedEntry[] = [];
    const held: string[] = [];
    const seen = new Set<string>();
    let complete = true;
    const hold = (path: string) => {
      if (held.length < MAX_HELD) held.push(path);
      else complete = false;
    };
    let bytes = 0;
    const walk = async (
      folder: string,
      prefix: string,
      depth: number,
      onItsWay: (absolute: string) => boolean,
    ): Promise<void> => {
      const names = await readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
        if (codeOf(error) === "ENOENT") return [];
        throw error;
      });
      names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of names) {
        const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
        const absolute = join(folder, entry.name);
        const ours = entry.name.startsWith(SHARED_RESERVED_PREFIX);
        if (ours && depth === 0 && (isMarkerOrHashes(entry.name) || absolute === trashAt)) continue;
        if (onItsWay(absolute)) continue;
        if (entry.isDirectory()) {
          const listed = complete && !ours && depth < MAX_DEPTH && isSharedPath(path);
          if (listed) await walk(absolute, path, depth + 1, onItsWay);
          else {
            if (complete && !ours) hold(path);
            bytes += await bytesUnder(absolute, onItsWay, depth + 1);
          }
          continue;
        }
        if (!entry.isFile()) continue;
        const info = await lstat(absolute).catch(() => undefined);
        if (info === undefined || !info.isFile()) continue;
        bytes += info.size;
        if (ours || !complete) continue;
        if (!isSharedPath(path) || isSharedHeldName(path) || info.size > SHARED_FILE_MAX_BYTES) {
          hold(path);
          continue;
        }
        if (entries.length >= SHARED_FILES_MAX) {
          complete = false;
          continue;
        }
        const sha256 = await hashOf(absolute, path).catch(() => undefined);
        if (sha256 === undefined || sha256 === SHARED_ABSENT) continue;
        seen.add(path);
        entries.push({ path, size: info.size, mtimeMs: info.mtimeMs, sha256 });
      }
    };
    await room.listed(async (onItsWay) => {
      await walk(base, "", 0, onItsWay);
      return bytes;
    });
    for (const path of known.keys()) if (!seen.has(path)) forget(path);
    const swappedWhileWalked = (await readMirror()) !== mirror;
    if (swappedWhileWalked) complete = false;
    await pruneTrash();
    if (knownChanged) {
      knownChanged = false;
      await writeKnownHashes(base, known).catch(() => {
        knownChanged = true;
      });
    }
    return { entries, held, complete, mirror };
  });

  const read = (path: string, offset: number, length: number) =>
    attempt(`Couldn't read ${path}`, async () => {
      const absolute = await resolveIn(path);
      const sha256 = await hashOf(absolute, path);
      if (sha256 === SHARED_ABSENT) throw invalid(`${path} isn't there`);
      const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const info = await handle.stat();
        const want = Math.max(0, Math.min(length, SHARED_PART_BYTES, info.size - offset));
        const buffer = Buffer.alloc(want);
        let filled = 0;
        while (filled < want) {
          const { bytesRead } = await handle.read(buffer, filled, want - filled, offset + filled);
          if (bytesRead === 0) break;
          filled += bytesRead;
        }
        return { data: buffer.subarray(0, filled).toString("base64"), size: info.size, sha256 };
      } finally {
        await handle.close();
      }
    });

  const incomingOf = (path: string, sha256: string) =>
    join(
      base,
      INCOMING,
      `${createHash("sha256").update(path).digest("hex").slice(0, 16)}-${sha256.slice(0, 16)}`,
    );

  const makeParents = async (absolute: string, path: string) => {
    const parts = path.split("/").slice(0, -1);
    let at = base;
    for (const part of parts) {
      at = join(at, part);
      await mkdir(at, { mode: 0o700 }).catch((error: unknown) => {
        if (codeOf(error) !== "EEXIST") throw error;
      });
      const info = await lstat(at);
      if (!info.isDirectory()) throw invalid(`${path} goes through something that isn't a folder`);
    }
    if (dirname(absolute) !== at) throw invalid(`${path} isn't inside the shared folder`);
  };

  const full = (path: string) =>
    invalid(
      `${SHARED_FOLDER_FULL} (${Math.round(maxBytes / 2 ** 20)} MB here), so ${path} isn't taken in`,
    );

  const write = (request: SharedWrite, careful?: SharedCareful) =>
    attempt(`Couldn't write ${request.path}`, async () => {
      const { path, offset, size, sha256, ifMatch, mtimeMs } = request;
      if (size > SHARED_FILE_MAX_BYTES) throw invalid(`${path} is too large to share`);
      if (isSharedHeldName(path))
        throw invalid(`${path} may hold a secret, so it isn't carried between machines`);
      if (!/^[0-9a-f]{64}$/.test(sha256)) throw invalid(`Not a file hash: ${sha256}`);
      const absolute = await resolveIn(path);
      const bytes = Buffer.from(request.data, "base64");
      if (bytes.length > SHARED_PART_BYTES || offset + bytes.length > size)
        throw invalid(`A part of ${path} that doesn't fit it`);
      const incoming = incomingOf(path, sha256);
      if (offset === 0) {
        await room.counted();
        const replaced = (await lstat(absolute).catch(() => undefined))?.size ?? 0;
        if (!room.fits(replaced, size)) {
          if (careful === undefined) await emptyTrashOlderThan(0);
          if (!room.fits(replaced, size)) throw full(path);
        }
        room.hold(incoming, size);
      }
      await mkdir(join(base, INCOMING), { recursive: true, mode: 0o700 });
      const handle = await open(
        incoming,
        offset === 0
          ? constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0)
          : constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
        0o600,
      ).catch((error: unknown) => {
        if (codeOf(error) === "ENOENT") throw invalid(`${path}'s earlier parts aren't here`);
        throw error;
      });
      try {
        if ((await handle.stat()).size !== offset) {
          throw invalid(`${path}'s earlier parts aren't here`);
        }
        if (offset > 0) room.hold(incoming, size);
        await handle.write(bytes, 0, bytes.length, offset);
        if (offset + bytes.length < size) return { placed: false };
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        if ((await hashFile(incoming)) !== sha256) throw invalid(`${path} didn't arrive whole`);
        return await withFolderLock(base, async () => {
          if ((await hashNow(absolute, path, careful)) !== ifMatch) return { placed: false };
          const replaced = (await lstat(absolute).catch(() => undefined))?.size ?? 0;
          if (!room.within(replaced)) throw full(path);
          await makeParents(absolute, path);
          const seconds = mtimeMs / 1000;
          await utimes(incoming, seconds, seconds);
          if (careful !== undefined) await confinedParent(path);
          const aside =
            ifMatch === SHARED_ABSENT
              ? undefined
              : careful === undefined
                ? await options.setAside?.(absolute, replaced)
                : await linkedIntoTrash(absolute, path, replaced);
          if (careful !== undefined && ifMatch !== SHARED_ABSENT && aside === undefined)
            return { placed: false };
          await rename(incoming, absolute).catch(async (error: unknown) => {
            await aside?.drop();
            throw error;
          });
          room.release(incoming, size - replaced);
          const info = await lstat(absolute);
          knowAs(path, { size: info.size, mtimeMs: info.mtimeMs, sha256 });
          return aside === undefined ? { placed: true } : { placed: true, setAside: aside.path };
        });
      } finally {
        await rm(incoming, { force: true });
        room.release(incoming);
      }
    });

  const remove = (path: string, ifMatch: string, careful?: SharedCareful) =>
    attempt(`Couldn't delete ${path}`, async (): Promise<{ removed: boolean; trash?: string }> => {
      if (isSharedHeldName(path)) return { removed: false };
      const absolute = await resolveIn(path);
      const there = await hashNow(absolute, path, careful);
      if (there === SHARED_ABSENT) return { removed: true };
      if (there !== ifMatch) return { removed: false };
      const size = known.get(path)?.size ?? 0;
      const trash = (await trashFolderNeverALink(true))!;
      const bin = join(trash, `${now()}-${randomBytes(4).toString("hex")}`);
      await mkdir(bin, { mode: 0o700 });
      const kept = join(bin, ...path.split("/"));
      await mkdir(dirname(kept), { recursive: true, mode: 0o700 });
      if (careful !== undefined) await confinedParent(path);
      await rename(absolute, kept);
      room.trashed(size);
      forget(path);
      let folder = dirname(absolute);
      while (isStrictlyInside(base, folder)) {
        const gone = await rmdir(folder).then(
          () => true,
          () => false,
        );
        if (!gone) break;
        folder = dirname(folder);
      }
      if (careful !== undefined) return { removed: true, trash: kept };
      options.trashed?.(absolute, kept);
      return { removed: true };
    });

  const foldersAllTheWay = async (top: string, absolute: string) => {
    let at = base;
    for (const part of relative(base, absolute).split(sep).slice(0, -1)) {
      at = join(at, part);
      if (!(await lstat(at)).isDirectory())
        throw invalid(`${absolute} goes through something that isn't a folder`);
    }
    if (!isStrictlyInside(top, absolute)) throw invalid(`${absolute} isn't in ${top}`);
    return absolute;
  };

  const snapshot = (from: string, into: string, admit: (size: number) => boolean) =>
    attempt(`Couldn't copy ${from}`, async (): Promise<number | "gone" | "refused"> => {
      const inTrash = isStrictlyInside(trashAt, from);
      if (!(await lstat(base)).isDirectory()) throw invalid(`${base} isn't a folder`);
      const confined = () => (inTrash ? foldersAllTheWay(trashAt, from) : resolveIn(from));
      const absolute = await confined();
      const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(
        (error: unknown) => {
          if (codeOf(error) === "ENOENT" || codeOf(error) === "ELOOP") return undefined;
          throw error;
        },
      );
      if (handle === undefined) return "gone";
      const sameFile = async () => {
        const there = await lstat(absolute).catch(() => undefined);
        const opened = await handle.stat();
        return there?.isFile() === true && there.ino === opened.ino && there.dev === opened.dev;
      };
      try {
        const opened = await handle.stat();
        if (!opened.isFile()) return "gone";
        if (!admit(opened.size)) return "refused";
        const cloned =
          (await sameFile()) &&
          (await copyFile(absolute, into, constants.COPYFILE_FICLONE_FORCE).then(
            () => true,
            () => false,
          ));
        if (!cloned) {
          await rm(into, { force: true });
          await copyBounded(handle, into, opened.size);
        }
        const copied = await lstat(into);
        await confined();
        if (!(await sameFile()) || copied.size !== opened.size) {
          await rm(into, { force: true });
          return "gone";
        }
        return copied.size;
      } catch (error) {
        await rm(into, { force: true });
        throw error;
      } finally {
        await handle.close();
      }
    });

  return { root: base, open: openFolder, list, read, write, remove, snapshot, trashed };
};
