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
import { constants, existsSync, type Stats } from "node:fs";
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
/**
 * What a trash bin's name ends with while the file in it is only held: taken out of its path by a
 * write or a delete that hasn't finished. The name loses it once the step is done, and a bin still
 * carrying it when the folder is next opened is put back.
 */
const HELD = ".held";
const PROC_FDS = "/proc/self/fd";
/** Whether a folder held open can be named by its handle, so a step on it can't be led elsewhere. */
const NAMES_BY_HANDLE = process.platform === "linux" && existsSync(PROC_FDS);
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);
const NO_FOLDER_FLUSH = new Set(["EINVAL", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);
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
 * How an agent's tool asks the tree to write. What every write and delete does, a sync's too, is
 * in `sharedTree`. A tool's write besides leaves the file it replaced in the trash, counts that
 * against the folder's room with the new file, and never makes room by emptying the trash.
 */
export interface SharedCareful {
  readonly careful: true;
}

/** A file in the store's staging, and how to remove it. */
export interface SetAside {
  readonly path: string;
  readonly drop: () => Promise<void>;
}

/** A file a write or delete took out of its path and left in the folder's trash. */
export interface SharedDisplaced {
  /** Where in the trash it is. */
  readonly at: string;
  /** The hash of its bytes, read once it was there; absent when it couldn't be read. */
  readonly sha256: string | undefined;
  readonly size: number;
}

/** What became of a write's last part. */
export interface SharedPlaced {
  readonly placed: boolean;
  /** Where `claimReplaced` put the file it replaced. */
  readonly setAside?: string;
  /**
   * The file it took out of the path and left in the trash: the one it replaced, for a tool's
   * write; or, when it didn't place, what was there and couldn't be put back, because another
   * writer took the name meanwhile.
   */
  readonly displaced?: SharedDisplaced;
}

/** What became of a delete. */
export interface SharedRemoved {
  readonly removed: boolean;
  /** Where in the trash the file is. */
  readonly trash?: string;
  /** When it didn't delete: what it took out and couldn't put back, as `SharedPlaced.displaced`. */
  readonly displaced?: SharedDisplaced;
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
  ) => Effect.Effect<SharedPlaced, InvalidState>;
  readonly remove: (path: string, ifMatch: string) => Effect.Effect<SharedRemoved, InvalidState>;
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

/**
 * Flushes `folder`'s own entries to disk, so a name made, moved or removed in it survives a power
 * loss. A file system with no such flush has nothing more to give; any other failure is one.
 */
export const syncFolder = async (folder: string): Promise<void> => {
  const handle = await open(folder, constants.O_RDONLY);
  try {
    await handle.sync();
  } catch (error) {
    if (!NO_FOLDER_FLUSH.has(codeOf(error) ?? "")) throw error;
  } finally {
    await handle.close();
  }
};

const lstatIfThere = (path: string): Promise<Stats | undefined> =>
  lstat(path).catch((error: unknown) => {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  });

/**
 * Gives the file `from` the name `to` as well, unless something has that name: `false` then. A
 * hard link, which never replaces what is there. Where the file system has no hard links, it looks
 * and then renames, and `from` is gone when it answers `true`.
 */
const nameUnlessTaken = async (from: string, to: string): Promise<boolean> => {
  try {
    await link(from, to);
    return true;
  } catch (error) {
    if (codeOf(error) === "EEXIST") return false;
    if (!NO_HARD_LINKS.has(codeOf(error) ?? "")) throw error;
  }
  if ((await lstatIfThere(to)) !== undefined) return false;
  await rename(from, to);
  return true;
};

/** The hash and size of the plain file at `path`, read through one handle; none for anything else. */
const hashOfPlainFile = async (
  path: string,
): Promise<{ readonly sha256: string; readonly size: number } | undefined> => {
  if ((await lstatIfThere(path))?.isFile() !== true) return undefined;
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  ).catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile()) return undefined;
    const hash = createHash("sha256");
    for await (const chunk of bytesOf(handle.createReadStream({ autoClose: false })))
      hash.update(chunk);
    return { sha256: hash.digest("hex"), size: info.size };
  } finally {
    await handle.close();
  }
};

interface Taking {
  /** The paths a write or delete has taken its file out of and not yet finished with. */
  readonly now: Set<string>;
  /** The listings now walking the folder, each with the paths taken since it began. */
  readonly walks: Set<Set<string>>;
}
const takings = new Map<string, Taking>();
/** What is being taken out of its path in the folder at `base`, by any tree over it here. */
const takingIn = (base: string): Taking => {
  let taking = takings.get(base);
  if (taking === undefined) {
    taking = { now: new Set(), walks: new Set() };
    takings.set(base, taking);
  }
  return taking;
};

/** A folder inside the shared folder, held open while a step works in it. */
interface HeldFolder {
  /** How the step names it: by the handle where the system allows, else by its path. */
  readonly at: string;
  /** Whether its path still names the folder that was opened. */
  readonly stillThere: () => Promise<boolean>;
  readonly close: () => Promise<void>;
}

/**
 * The shared folder at `root` on this machine; `maxBytes` the most a sync fills it to.
 *
 * Every write and delete, a sync's and a tool's alike, changes a path in one way (`take`, `place`):
 *
 * - The path's folder is reached through plain folders, each spelled exactly as the folder has it,
 *   and held open; a path that only matches through another spelling (case, Unicode form) is
 *   refused, never taken as absent.
 * - A file to replace or delete is first moved, in one rename, into a bin in the trash whose name
 *   marks it held, so what the step holds is exactly what was at the path. Its bytes are hashed
 *   there, and only a file with the hash the caller named is replaced or deleted. Any other is put
 *   back.
 * - A file is given its place by a hard link, which fails when the name is taken, never by a rename
 *   over what is there: so a file another writer made meanwhile is never replaced.
 * - A step cut off leaves its held bin, and the folder's next opening puts the file back unless
 *   its path has one again.
 * - The folders it changed are flushed to disk before it answers.
 *
 * A path being replaced is therefore absent for as long as hashing the old file takes. A listing
 * of this folder that was walking it meanwhile looks at that path again once the step is done, so
 * it never reports a file gone that was only being replaced.
 */
export const sharedTree = (
  root: string,
  maxBytes: number = SHARED_FOLDER_MAX_BYTES,
  options: {
    readonly now?: () => number;
    /**
     * Offered the file a sync's write replaced, once the new one is in place, at `held` in the
     * trash: answers where it moved it (the shared store's staging), or `undefined` to leave it
     * to the tree, which then keeps it in the trash. Without this the file is dropped: a machine's
     * mirror keeps no versions, and the round replaced exactly the version it had seen there.
     */
    readonly claimReplaced?: (held: string, size: number) => Promise<string | undefined>;
  } = {},
): SharedTree => {
  const base = resolve(root);
  const taking = takingIn(base);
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
      if (name.endsWith(HELD)) continue;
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

  const hold = async (path: string, make: boolean): Promise<HeldFolder | undefined> => {
    let at = base;
    for (const part of path.split("/").slice(0, -1)) {
      const next = join(at, part);
      let info = await lstatIfThere(next);
      if (info === undefined) {
        if (!make) return undefined;
        await mkdir(next, { mode: 0o700 }).catch((error: unknown) => {
          if (codeOf(error) !== "EEXIST") throw error;
        });
        info = await lstat(next);
      }
      if (!info.isDirectory()) throw invalid(`${path} goes through something that isn't a folder`);
      if (!(await readdir(at)).includes(part))
        throw invalid(`${path} isn't spelled as the folder has it`);
      at = next;
    }
    const handle = await open(
      at,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const opened = await handle.stat();
      const stillThere = async () => {
        const named = await lstatIfThere(at);
        if (named?.isDirectory() !== true) return false;
        if (named.ino !== opened.ino || named.dev !== opened.dev) return false;
        const [real, top] = await Promise.all([realPath(at), realPath(base)]);
        return real === top || isStrictlyInside(top, real);
      };
      if (!opened.isDirectory() || !(await stillThere()))
        throw invalid(`${path} isn't inside the shared folder`);
      return {
        at: NAMES_BY_HANDLE ? join(PROC_FDS, String(handle.fd)) : at,
        stillThere,
        close: () => handle.close(),
      };
    } catch (error) {
      await handle.close();
      throw error;
    }
  };

  const plainFileAt = async (
    folder: HeldFolder,
    name: string,
    path: string,
  ): Promise<Stats | undefined> => {
    const info = await lstatIfThere(join(folder.at, name));
    if (info === undefined) return undefined;
    if (!(await readdir(folder.at)).includes(name))
      throw invalid(`${path} isn't spelled as the folder has it`);
    if (!info.isFile()) throw invalid(`${path} isn't a plain file`);
    return info;
  };

  const heldBin = async (path: string) => {
    const trash = (await trashFolderNeverALink(true))!;
    const name = `${now()}-${randomBytes(4).toString("hex")}`;
    const bin = join(trash, `${name}${HELD}`);
    await mkdir(bin, { mode: 0o700 });
    const file = join(bin, ...path.split("/"));
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    return {
      file,
      /** Where the file is once `settle` has made the bin an ordinary one of the trash. */
      settled: join(trash, name, ...path.split("/")),
      settle: async () => {
        await syncFolder(dirname(file));
        await rename(bin, join(trash, name));
        await syncFolder(trash);
      },
      drop: () => rm(bin, { recursive: true, force: true }),
    };
  };
  type HeldBin = Awaited<ReturnType<typeof heldBin>>;

  /**
   * Moves the plain file `name` in `folder` into a held bin and hashes it there. `undefined` when
   * it is `expected`'s file and the folder is still where it was: the caller goes on, and settles
   * or drops the bin. Otherwise the file is put back and nothing has changed, or, when its name
   * was taken meanwhile, it stays in the trash and is answered.
   */
  const take = async (
    folder: HeldFolder,
    name: string,
    path: string,
    expected: string,
    bin: HeldBin,
  ): Promise<{ readonly unchanged: true } | { readonly left: SharedDisplaced } | undefined> => {
    taking.now.add(path);
    for (const walk of taking.walks) walk.add(path);
    await rename(join(folder.at, name), bin.file).catch(async (error: unknown) => {
      await bin.drop().catch(() => undefined);
      throw error;
    });
    forget(path);
    const size = (await lstat(bin.file)).size;
    room.trashed(size);
    let held: Awaited<ReturnType<typeof hashOfPlainFile>>;
    try {
      held = await hashOfPlainFile(bin.file);
      if (held?.sha256 === expected && (await folder.stillThere())) return undefined;
    } catch (error) {
      await putBack(folder, name, bin, undefined).catch(() => undefined);
      throw error;
    }
    return putBack(folder, name, bin, held);
  };

  const putBack = async (
    folder: HeldFolder,
    name: string,
    bin: HeldBin,
    held: { readonly sha256: string; readonly size: number } | undefined,
  ): Promise<{ readonly unchanged: true } | { readonly left: SharedDisplaced }> => {
    const target = join(folder.at, name);
    const info = await lstat(bin.file);
    const back =
      (NAMES_BY_HANDLE || (await folder.stillThere())) &&
      (info.isFile()
        ? await nameUnlessTaken(bin.file, target)
        : (await lstatIfThere(target)) === undefined &&
          (await rename(bin.file, target).then(() => true)));
    if (back) {
      await bin.drop();
      room.trashed(-info.size);
      return { unchanged: true };
    }
    await bin.settle();
    return { left: { at: bin.settled, sha256: held?.sha256, size: info.size } };
  };

  /**
   * What a step that was cut off left held: each file goes back to its path unless the path has a
   * file again, and the bin then becomes an ordinary one of the trash, or is removed when empty.
   */
  const putBackWhatWasHeld = async () => {
    const trash = await trashFolderNeverALink(false).catch(() => undefined);
    if (trash === undefined) return;
    const names = (await readdir(trash).catch(() => [])).filter((name) => name.endsWith(HELD));
    for (const name of names) {
      const bin = join(trash, name);
      let left = 0;
      const walk = async (at: string, prefix: string, depth: number): Promise<void> => {
        if (depth > MAX_DEPTH) return;
        for (const entry of await readdir(at, { withFileTypes: true }).catch(() => [])) {
          const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
          const file = join(at, entry.name);
          if (entry.isDirectory()) {
            await walk(file, path, depth + 1);
            continue;
          }
          const back = await (async () => {
            if (!entry.isFile() || !isSharedPath(path)) return false;
            const folder = await hold(path, true);
            if (folder === undefined) return false;
            try {
              const target = join(folder.at, path.split("/").at(-1)!);
              const there = await lstatIfThere(target);
              const held = await lstat(file);
              if (there !== undefined) return there.ino === held.ino && there.dev === held.dev;
              return await nameUnlessTaken(file, target);
            } finally {
              await folder.close();
            }
          })().catch(() => false);
          if (back) await rm(file, { force: true });
          else left += 1;
        }
      };
      await walk(bin, "", 0);
      if (left === 0) await rm(bin, { recursive: true, force: true }).catch(() => undefined);
      else await rename(bin, join(trash, name.slice(0, -HELD.length))).catch(() => undefined);
    }
    if (names.length > 0) await room.countTrash();
  };

  let recovered: Promise<void> | undefined;
  const afterRecovery = () =>
    (recovered ??= withFolderLock(base, putBackWhatWasHeld).catch(() => {
      recovered = undefined;
    }));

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
      if (bin.endsWith(HELD)) continue;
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
    await afterRecovery();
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
    const taken = new Set(taking.now);
    taking.walks.add(taken);
    try {
      await room.listed(async (onItsWay) => {
        await walk(base, "", 0, onItsWay);
        return bytes;
      });
    } finally {
      taking.walks.delete(taken);
    }
    if (taken.size > 0)
      await withFolderLock(base, async () => {
        for (const path of taken) {
          if (!isSharedPath(path) || isSharedHeldName(path)) continue;
          const absolute = join(base, ...path.split("/"));
          const at = entries.findIndex((entry) => entry.path === path);
          const info = await lstatIfThere(absolute).catch(() => undefined);
          const sha256 =
            info?.isFile() === true && info.size <= SHARED_FILE_MAX_BYTES
              ? await hashOf(absolute, path).catch(() => undefined)
              : undefined;
          if (info === undefined || sha256 === undefined || sha256 === SHARED_ABSENT) {
            if (at !== -1) entries.splice(at, 1);
            seen.delete(path);
            continue;
          }
          const entry = { path, size: info.size, mtimeMs: info.mtimeMs, sha256 };
          if (at !== -1) entries[at] = entry;
          else if (entries.length < SHARED_FILES_MAX) entries.push(entry);
          else complete = false;
          seen.add(path);
        }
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

  const full = (path: string) =>
    invalid(
      `${SHARED_FOLDER_FULL} (${Math.round(maxBytes / 2 ** 20)} MB here), so ${path} isn't taken in`,
    );

  /**
   * Gives the whole, checked file at `incoming` its place at `path`, if what is there has the hash
   * `ifMatch`, holding the folder's lock.
   */
  const place = async (
    request: SharedWrite,
    incoming: string,
    careful: SharedCareful | undefined,
  ): Promise<SharedPlaced> => {
    const { path, size, sha256, ifMatch } = request;
    const name = path.split("/").at(-1)!;
    const absolute = join(base, ...path.split("/"));
    const folder = await hold(path, ifMatch === SHARED_ABSENT);
    if (folder === undefined) return { placed: false };
    try {
      const target = join(folder.at, name);
      const there = await plainFileAt(folder, name, path);
      const placedAs = async () => {
        const info = await lstat(target);
        knowAs(path, { size: info.size, mtimeMs: info.mtimeMs, sha256 });
      };
      if (ifMatch === SHARED_ABSENT) {
        if (there !== undefined) return { placed: false };
        if (!room.within(0)) throw full(path);
        if (!(await nameUnlessTaken(incoming, target))) return { placed: false };
        if (!(await folder.stillThere())) {
          const [mine, landed] = await Promise.all([lstatIfThere(incoming), lstat(target)]);
          if (mine === undefined || (mine.ino === landed.ino && mine.dev === landed.dev))
            await rm(target, { force: true });
          throw invalid(`${path} isn't inside the shared folder`);
        }
        room.release(incoming, size);
        await placedAs();
        return { placed: true };
      }
      if (there === undefined) return { placed: false };
      if ((await hashOf(absolute, path)) !== ifMatch) return { placed: false };
      const kept = careful !== undefined;
      if (!room.within(kept ? 0 : there.size)) throw full(path);
      const bin = await heldBin(path);
      const refused = await take(folder, name, path, ifMatch, bin);
      if (refused !== undefined)
        return "left" in refused ? { placed: false, displaced: refused.left } : { placed: false };
      const taken = await nameUnlessTaken(incoming, target).catch(async (error: unknown) => {
        await putBack(folder, name, bin, { sha256: ifMatch, size: there.size });
        throw error;
      });
      if (!taken) {
        const back = await putBack(folder, name, bin, { sha256: ifMatch, size: there.size });
        return "left" in back ? { placed: false, displaced: back.left } : { placed: false };
      }
      room.release(incoming, size);
      const replaced = (await lstat(bin.file)).size;
      await placedAs();
      const claimed = kept
        ? undefined
        : await options.claimReplaced?.(bin.file, replaced).catch(() => undefined);
      if (!kept && (claimed !== undefined || options.claimReplaced === undefined)) {
        await bin.drop();
        room.untrashed(replaced);
      } else await bin.settle();
      await syncFolder(dirname(absolute));
      if (claimed !== undefined) return { placed: true, setAside: claimed };
      if (!kept && options.claimReplaced === undefined) return { placed: true };
      return { placed: true, displaced: { at: bin.settled, sha256: ifMatch, size: replaced } };
    } catch (error) {
      recovered = undefined;
      throw error;
    } finally {
      taking.now.delete(path);
      await folder.close();
    }
  };

  const write = (request: SharedWrite, careful?: SharedCareful) =>
    attempt(`Couldn't write ${request.path}`, async (): Promise<SharedPlaced> => {
      const { path, offset, size, sha256, mtimeMs } = request;
      if (size > SHARED_FILE_MAX_BYTES) throw invalid(`${path} is too large to share`);
      if (isSharedHeldName(path))
        throw invalid(`${path} may hold a secret, so it isn't carried between machines`);
      if (!/^[0-9a-f]{64}$/.test(sha256)) throw invalid(`Not a file hash: ${sha256}`);
      await afterRecovery();
      const absolute = await resolveIn(path);
      const bytes = Buffer.from(request.data, "base64");
      if (bytes.length > SHARED_PART_BYTES || offset + bytes.length > size)
        throw invalid(`A part of ${path} that doesn't fit it`);
      const incoming = incomingOf(path, sha256);
      if (offset === 0) {
        await room.counted();
        const replaced =
          careful === undefined ? ((await lstat(absolute).catch(() => undefined))?.size ?? 0) : 0;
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
        const seconds = mtimeMs / 1000;
        await utimes(incoming, seconds, seconds);
        return await withFolderLock(base, () => place(request, incoming, careful));
      } finally {
        await rm(incoming, { force: true });
        room.release(incoming);
      }
    });

  const remove = (path: string, ifMatch: string) =>
    attempt(`Couldn't delete ${path}`, async (): Promise<SharedRemoved> => {
      if (isSharedHeldName(path)) return { removed: false };
      await afterRecovery();
      const absolute = await resolveIn(path);
      return withFolderLock(base, async () => {
        const name = path.split("/").at(-1)!;
        const folder = await hold(path, false);
        if (folder === undefined) return { removed: true };
        let bin: HeldBin;
        try {
          const there = await plainFileAt(folder, name, path);
          if (there === undefined) return { removed: true };
          if ((await hashOf(absolute, path)) !== ifMatch) return { removed: false };
          bin = await heldBin(path);
          const refused = await take(folder, name, path, ifMatch, bin);
          if (refused !== undefined)
            return "left" in refused
              ? { removed: false, displaced: refused.left }
              : { removed: false };
          await bin.settle().catch(async (error: unknown) => {
            await putBack(folder, name, bin, { sha256: ifMatch, size: there.size }).catch(
              () => undefined,
            );
            throw error;
          });
        } catch (error) {
          recovered = undefined;
          throw error;
        } finally {
          taking.now.delete(path);
          await folder.close();
        }
        let emptied = dirname(absolute);
        while (isStrictlyInside(base, emptied)) {
          const gone = await rmdir(emptied).then(
            () => true,
            () => false,
          );
          if (!gone) break;
          emptied = dirname(emptied);
        }
        await syncFolder(emptied);
        return { removed: true, trash: bin.settled };
      });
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
