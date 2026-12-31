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
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  rmdir,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isStrictlyInside } from "@gram/git";
import { DAY_MS } from "../zone-time.ts";
import { bytesOf } from "./bytes.ts";
import { withFolderLock } from "./folder-lock.ts";
import {
  HELD,
  heldFiles,
  lstatIfThere,
  copyBounded,
  type HeldBin,
  type LeftInTrash,
  emptyOnceOfLeftovers,
  moveUnlessTaken,
  newUploadName,
  syncFolder,
  uploadKey,
} from "./held-files.ts";

export { copyBounded } from "./held-files.ts";
import { KNOWN_HASHES, type Known, readKnownHashes, writeKnownHashes } from "./known-hashes.ts";
import { bytesUnder, sharedRoom } from "./room.ts";

/** Where a copy's uploads arrive, unlinked once the folder is first opened after a start. */
export const SHARED_INCOMING = `${SHARED_RESERVED_PREFIX}incoming`;
const INCOMING = SHARED_INCOMING;
/** Names a copy of the folder: a machine's agreement with it holds only while the name does. */
export const SHARED_MIRROR_MARKER = `${SHARED_RESERVED_PREFIX}mirror`;
const MIRROR_ID = /^[0-9a-f-]{16,64}$/;
/** A copy's trash, where held bins and removed files go. */
export const SHARED_TRASH = `${SHARED_RESERVED_PREFIX}trash`;
const TRASH_BY_DELETE_TIME = SHARED_TRASH;
/** How long a file a sync deleted stays in the folder's trash before it is gone. */
export const SHARED_TRASH_KEEP_MS = 7 * DAY_MS;
const TRASH_PRUNE_EVERY_MS = 60 * 60 * 1000;
const MAX_DEPTH = 32;
/** What a write refused for want of room starts with, as a host of any release words it. */
export const SHARED_FOLDER_FULL = "The shared folder is full";
const MAX_HELD = SHARED_FILES_MAX;
const isMarkerOrHashes = (name: string) =>
  name === SHARED_MIRROR_MARKER || name.startsWith(KNOWN_HASHES);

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
export type SharedDisplaced = LeftInTrash;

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
   * Settles once the folder's first opening in this process has put back what a stop left held:
   * what every step here waits for, and a step of another kind over the folder must too.
   */
  readonly ready: () => Promise<void>;
  /**
   * Lists the folder, and counts toward its room every plain file's bytes there, listed or not
   * (held, past a cut, leftovers under Gram's own names), but the trash, which the room keeps
   * apart, and the files on their way in, which hold their own.
   */
  readonly list: Effect.Effect<SharedListing, InvalidState>;
  /** How many plain files the last `list` left out because it couldn't read their bytes. */
  readonly unread: () => number;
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
 * The shared folder at `root` on this machine; `maxBytes` the most a sync fills it to.
 *
 * Every write and delete, a sync's and a tool's alike, changes a path in one way (`heldFiles`):
 *
 * - The path's folder is reached through plain folders, each spelled exactly as the folder has it,
 *   and held open; a path that only matches through another spelling (case, Unicode form) is
 *   refused, never taken as absent.
 * - A file to replace or delete is first moved, in one rename, into a bin in the trash whose name
 *   marks it held, so what the step holds is exactly what was at the path. Its bytes are hashed
 *   there, and only a file with the hash the caller named is replaced or deleted. Any other is put
 *   back.
 * - A file is given its place by a hard link, which fails when the name is taken, never by a rename
 *   over what is there: so a file another writer made meanwhile is never replaced. The name it
 *   came in under is removed at once, holding the lock, so nothing can write through it later.
 * - Each upload comes in under a name of its own, made new and never opened over an existing
 *   file; what a stop left of earlier uploads is unlinked when the folder is first opened. One
 *   part at a time writes to an upload, and its handle is closed before the next begins, so no
 *   part can still write once the file is placed.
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
    const text = await readFile(join(base, SHARED_MIRROR_MARKER), "utf8").catch(
      (error: unknown) => {
        if (codeOf(error) === "ENOENT" || codeOf(error) === "EISDIR") return undefined;
        throw error;
      },
    );
    const id = text?.trim();
    return id !== undefined && MIRROR_ID.test(id) ? id : undefined;
  };

  const mirrorNameMadeIfLost = async (): Promise<string> => {
    const found = await readMirror();
    if (found !== undefined) return found;
    await mkdir(base, { recursive: true, mode: 0o700 });
    const marker = join(base, SHARED_MIRROR_MARKER);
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

  const hand = heldFiles({
    base,
    now,
    trash: trashFolderNeverALink,
    moved: (bytes) => room.trashed(bytes),
    forget,
  });
  const { taking } = hand;

  let recovered: Promise<void> | undefined;
  const afterRecovery = () =>
    (recovered ??= withFolderLock(base, async () => {
      await emptyOnceOfLeftovers(join(base, INCOMING));
      await hand.putBackAll();
      await room.countTrash();
    }).catch(() => {
      recovered = undefined;
    }));

  const trashed = attempt("Couldn't list the shared folder's trash", hand.trashIndex);

  const openFolder = attempt("Couldn't make the shared folder", async () => {
    await mkdir(base, { recursive: true, mode: 0o700 });
    const info = await lstat(base);
    if (!info.isDirectory()) throw invalid(`${base} isn't a folder`);
    return base;
  });

  let lastUnread = 0;
  const list = attempt("Couldn't list the shared folder", async () => {
    await afterRecovery();
    const mirror = await mirrorNameMadeIfLost();
    await knownFromDisk();
    const entries: SharedEntry[] = [];
    const held: string[] = [];
    const seen = new Set<string>();
    let complete = true;
    let unread = 0;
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
        if (sha256 === undefined) unread += 1;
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
    lastUnread = unread;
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

  const uploads = new Map<string, string>();

  const full = (path: string) =>
    invalid(
      `${SHARED_FOLDER_FULL} (${Math.round(maxBytes / 2 ** 20)} MB here), so ${path} isn't taken in`,
    );

  const placeHoldingTheLock = async (
    request: SharedWrite,
    incoming: string,
    careful: SharedCareful | undefined,
  ): Promise<SharedPlaced> => {
    const { path, size, sha256, ifMatch } = request;
    const name = path.split("/").at(-1)!;
    const absolute = join(base, ...path.split("/"));
    const folder = await hand.folder(path, ifMatch === SHARED_ABSENT);
    if (folder === undefined) return { placed: false };
    try {
      const target = join(folder.at, name);
      const there = await hand.plainFileIn(folder, name, path);
      const placedAs = async () => {
        const info = await lstat(target);
        knowAs(path, { size: info.size, mtimeMs: info.mtimeMs, sha256 });
      };
      const mine = await lstat(incoming);
      const takenBackIfLedElsewhere = async () => {
        if (await folder.stillThere()) return false;
        const landed = await lstatIfThere(target);
        if (landed !== undefined && landed.ino === mine.ino && landed.dev === mine.dev)
          await rm(target, { force: true });
        return true;
      };
      if (ifMatch === SHARED_ABSENT) {
        if (there !== undefined) return { placed: false };
        if (!room.within(0)) throw full(path);
        if (!(await moveUnlessTaken(incoming, target))) return { placed: false };
        if (await takenBackIfLedElsewhere())
          throw invalid(`${path} isn't inside the shared folder`);
        room.release(incoming, size);
        await placedAs();
        return { placed: true };
      }
      if (there === undefined) return { placed: false };
      if ((await hashOf(absolute, path)) !== ifMatch) return { placed: false };
      const kept = careful !== undefined;
      if (!room.within(kept ? 0 : there.size)) throw full(path);
      const bin = await hand.bin(path);
      const refused = await hand.take(folder, name, path, ifMatch, bin);
      if (refused !== undefined)
        return "left" in refused ? { placed: false, displaced: refused.left } : { placed: false };
      const old = { sha256: ifMatch, size: there.size };
      const taken = await moveUnlessTaken(incoming, target).catch(async (error: unknown) => {
        await hand.putBack(folder, name, bin, old);
        throw error;
      });
      if (!taken || (await takenBackIfLedElsewhere())) {
        const back = await hand.putBack(folder, name, bin, old);
        if (taken) throw invalid(`${path} isn't inside the shared folder`);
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
      const key = uploadKey(path, sha256);
      const whole = await withFolderLock(join(base, INCOMING, key), async () => {
        const abandoned = offset === 0 ? uploads.get(key) : undefined;
        if (abandoned !== undefined) {
          await rm(abandoned, { force: true });
          room.release(abandoned);
        }
        const incoming =
          offset === 0 ? newUploadName(join(base, INCOMING), path, sha256) : uploads.get(key);
        if (incoming === undefined) throw invalid(`${path}'s earlier parts aren't here`);
        if (offset === 0) {
          uploads.set(key, incoming);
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
            ? constants.O_WRONLY |
                constants.O_CREAT |
                constants.O_EXCL |
                (constants.O_NOFOLLOW ?? 0)
            : constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
          0o600,
        ).catch((error: unknown) => {
          if (codeOf(error) === "ENOENT") throw invalid(`${path}'s earlier parts aren't here`);
          throw error;
        });
        try {
          const sofar = await handle.stat();
          if (!sofar.isFile() || sofar.nlink !== 1 || sofar.size !== offset)
            throw invalid(`${path}'s earlier parts aren't here`);
          if (offset > 0) room.hold(incoming, size);
          await handle.write(bytes, 0, bytes.length, offset);
          if (offset + bytes.length < size) return undefined;
          await handle.sync();
        } finally {
          await handle.close();
        }
        if (uploads.get(key) === incoming) uploads.delete(key);
        return incoming;
      });
      if (whole === undefined) return { placed: false };
      const incoming = whole;
      try {
        if ((await hashFile(incoming)) !== sha256) throw invalid(`${path} didn't arrive whole`);
        const seconds = mtimeMs / 1000;
        await utimes(incoming, seconds, seconds);
        return await withFolderLock(base, () => placeHoldingTheLock(request, incoming, careful));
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
        const folder = await hand.folder(path, false);
        if (folder === undefined) return { removed: true };
        let bin: HeldBin;
        try {
          const there = await hand.plainFileIn(folder, name, path);
          if (there === undefined) return { removed: true };
          if ((await hashOf(absolute, path)) !== ifMatch) return { removed: false };
          bin = await hand.bin(path);
          const refused = await hand.take(folder, name, path, ifMatch, bin);
          if (refused !== undefined)
            return "left" in refused
              ? { removed: false, displaced: refused.left }
              : { removed: false };
          await bin.settle().catch(async (error: unknown) => {
            await hand
              .putBack(folder, name, bin, { sha256: ifMatch, size: there.size })
              .catch(() => undefined);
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

  return {
    root: base,
    open: openFolder,
    ready: afterRecovery,
    list,
    unread: () => lastUnread,
    read,
    write,
    remove,
    snapshot,
    trashed,
  };
};
