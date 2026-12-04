import { InvalidState } from "@gram/contracts";
import { isSharedPath, SHARED_PART_BYTES, SHARED_RESERVED_PREFIX } from "@gram/contracts/server";
import { isStrictlyInside, realPath } from "@gram/git";
import { createHash, randomBytes } from "node:crypto";
import { constants, existsSync, type Stats } from "node:fs";
import { link, lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { bytesOf } from "./bytes.ts";

/**
 * What a trash bin's name ends with while the file in it is only held: taken out of its path by a
 * write or a delete that hasn't finished. The name loses it once the step is done, and a bin still
 * carrying it when the folder is next opened is put back.
 */
export const HELD = ".held";

const PROC_FDS = "/proc/self/fd";
const NAMES_BY_HANDLE = process.platform === "linux" && existsSync(PROC_FDS);
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);
const NO_FOLDER_FLUSH = new Set(["EINVAL", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);
const MAX_DEPTH = 32;

const codeOf = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined;

const invalid = (message: string) => new InvalidState({ message });

/**
 * Flushes `folder`'s own entries to disk, so a name made, moved or removed in it survives a power
 * loss. A system with no such flush (Windows, some file systems) has nothing more to give; any
 * other failure is one.
 */
export const syncFolder = async (folder: string): Promise<void> => {
  if (process.platform === "win32") return;
  const handle = await open(folder, constants.O_RDONLY);
  try {
    await handle.sync();
  } catch (error) {
    if (!NO_FOLDER_FLUSH.has(codeOf(error) ?? "")) throw error;
  } finally {
    await handle.close();
  }
};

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

/** What is at `path`, a link not followed; `undefined` when nothing is. */
export const lstatIfThere = (path: string): Promise<Stats | undefined> =>
  lstat(path).catch((error: unknown) => {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  });

const LINK_PROBE = `${SHARED_RESERVED_PREFIX}link-`;

const hasNoHardLinks = async (file: string): Promise<boolean> => {
  const probe = join(dirname(file), `${LINK_PROBE}${randomBytes(4).toString("hex")}`);
  try {
    await link(file, probe);
    return false;
  } catch (error) {
    return NO_HARD_LINKS.has(codeOf(error) ?? "");
  } finally {
    await rm(probe, { force: true }).catch(() => undefined);
  }
};

/**
 * Moves the file `from` to the name `to`, unless something has that name: `false` then, and
 * `from` stays. It links, which never replaces what is there, and then removes the old name at
 * once, so the file never keeps a second name that something could later write through. Only
 * where the file system itself has no hard links (a link beside `from` fails the same way) does it
 * look and then rename; a link refused for any other reason fails the step.
 */
export const moveUnlessTaken = async (from: string, to: string): Promise<boolean> => {
  try {
    await link(from, to);
  } catch (error) {
    if (codeOf(error) === "EEXIST") return false;
    if (!NO_HARD_LINKS.has(codeOf(error) ?? "") || !(await hasNoHardLinks(from))) throw error;
    if ((await lstatIfThere(to)) !== undefined) return false;
    await rename(from, to);
    return true;
  }
  await rm(from, { force: true });
  return true;
};

/** What one upload of `path` at `sha256` goes by between its parts. */
export const uploadKey = (path: string, sha256: string) => `${path}\u0000${sha256}`;

/** A name in `folder` for one upload of `path` at `sha256`, which no other upload has. */
export const newUploadName = (folder: string, path: string, sha256: string) =>
  join(
    folder,
    `${createHash("sha256").update(path).digest("hex").slice(0, 16)}-${sha256.slice(0, 16)}-${randomBytes(6).toString("hex")}`,
  );

const emptied = new Set<string>();

/**
 * Unlinks every file in `folder`, once per folder for the life of this process: what uploads a
 * stop cut off left there, one of which may still be a second name of a file in the shared
 * folder. Unlinking a name never changes the file.
 */
export const emptyOnceOfLeftovers = async (folder: string): Promise<void> => {
  if (emptied.has(folder)) return;
  for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => []))
    if (!entry.isDirectory()) await rm(join(folder, entry.name), { force: true });
  emptied.add(folder);
};

/** A file's hash and size, as read once. */
export interface HashedFile {
  readonly sha256: string;
  readonly size: number;
}

/** The hash and size of the plain file at `path`, read through one handle; none for anything else. */
export const hashOfPlainFile = async (path: string): Promise<HashedFile | undefined> => {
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

/** What is being taken out of its path in one shared folder, by any tree over it in this process. */
export interface Taking {
  /** The paths a write or delete has taken its file out of and not yet finished with. */
  readonly now: Set<string>;
  /** The listings now walking the folder, each with the paths taken since it began. */
  readonly walks: Set<Set<string>>;
}
const takings = new Map<string, Taking>();

/** The `Taking` of the folder at `base`. */
export const takingIn = (base: string): Taking => {
  let taking = takings.get(base);
  if (taking === undefined) {
    taking = { now: new Set(), walks: new Set() };
    takings.set(base, taking);
  }
  return taking;
};

/** A folder inside the shared folder, held open while a step works in it. */
export interface HeldFolder {
  /** How the step names it: by the handle where the system allows, else by its path. */
  readonly at: string;
  /** Whether its path still names the folder that was opened, inside the shared folder. */
  readonly stillThere: () => Promise<boolean>;
  readonly close: () => Promise<void>;
}

/** A bin in the trash, marked held, for the one file a step takes out of its path. */
export interface HeldBin {
  /** Where the file is while held. */
  readonly file: string;
  /** Where the file is once `settle` has made the bin an ordinary one of the trash. */
  readonly settled: string;
  /** Makes the bin an ordinary one of the trash, flushed to disk: the file stays in it. */
  readonly settle: () => Promise<void>;
  /** Removes the bin and what it holds. */
  readonly drop: () => Promise<void>;
}

/** A file a step took out of its path and left in the folder's trash. */
export interface LeftInTrash {
  /** Where in the trash it is. */
  readonly at: string;
  /** The hash of its bytes, read once it was there; absent when it couldn't be read. */
  readonly sha256: string | undefined;
  readonly size: number;
}

/** What `take` and `putBack` answer when the step doesn't go on. */
export type NotTaken = { readonly unchanged: true } | { readonly left: LeftInTrash };

const plainFileIn = async (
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

/**
 * How a write or a delete takes a file out of its path in the shared folder at `base`, and puts
 * it back:
 *
 * - `folder` reaches the path's folder through plain folders, each spelled exactly as the folder
 *   has it, and holds it open. A path that only matches through another spelling (case, Unicode
 *   form) is refused, never taken as absent. Where the system names a folder by its handle
 *   (Linux), every later move goes through the handle, so swapping a folder for a link afterwards
 *   leads nowhere else; elsewhere the folder is checked again after each move.
 * - `take` moves the file, in one rename, into a held bin in the trash, so what it holds is
 *   exactly what was at the path, and hashes it there. Only a file with the hash the caller named
 *   lets the step go on. Any other is put back by a hard link, which never replaces a file made
 *   meanwhile; if one was, the taken file stays in the trash and is answered.
 * - `putBackAll` does the same for what a step that was cut off left held.
 */
export const heldFiles = (deps: {
  readonly base: string;
  readonly now: () => number;
  /** The folder's trash, made when asked; refused when it is a link. */
  readonly trash: (make: boolean) => Promise<string | undefined>;
  /** Told that `bytes` moved from the folder's files to its trash, or back when negative. */
  readonly moved: (bytes: number) => void;
  /** Told that the hash remembered for `path` no longer holds. */
  readonly forget: (path: string) => void;
}) => {
  const { base } = deps;
  const taking = takingIn(base);

  const folder = async (path: string, make: boolean): Promise<HeldFolder | undefined> => {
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
      const [opened, top] = await Promise.all([handle.stat(), realPath(base)]);
      const stillThere = async () => {
        const [named, real] = await Promise.all([
          lstatIfThere(at),
          realPath(at).catch(() => undefined),
        ]);
        if (named?.isDirectory() !== true || real === undefined) return false;
        if (named.ino !== opened.ino || named.dev !== opened.dev) return false;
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

  const bin = async (path: string): Promise<HeldBin> => {
    const trash = (await deps.trash(true))!;
    const name = `${deps.now()}-${randomBytes(4).toString("hex")}`;
    const held = join(trash, `${name}${HELD}`);
    await mkdir(held, { mode: 0o700 });
    const file = join(held, ...path.split("/"));
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    return {
      file,
      settled: join(trash, name, ...path.split("/")),
      settle: async () => {
        await syncFolder(dirname(file));
        await rename(held, join(trash, name));
        await syncFolder(trash);
      },
      drop: () => rm(held, { recursive: true, force: true }),
    };
  };

  const putBack = async (
    from: HeldFolder,
    name: string,
    held: HeldBin,
    hashed: HashedFile | undefined,
  ): Promise<NotTaken> => {
    const target = join(from.at, name);
    const info = await lstat(held.file);
    const back =
      (NAMES_BY_HANDLE || (await from.stillThere())) &&
      (info.isFile()
        ? await moveUnlessTaken(held.file, target)
        : (await lstatIfThere(target)) === undefined &&
          (await rename(held.file, target).then(() => true)));
    if (back) {
      await held.drop();
      deps.moved(-info.size);
      return { unchanged: true };
    }
    await held.settle();
    return { left: { at: held.settled, sha256: hashed?.sha256, size: info.size } };
  };

  const take = async (
    from: HeldFolder,
    name: string,
    path: string,
    expected: string,
    held: HeldBin,
  ): Promise<NotTaken | undefined> => {
    taking.now.add(path);
    for (const walk of taking.walks) walk.add(path);
    await rename(join(from.at, name), held.file).catch(async (error: unknown) => {
      await held.drop().catch(() => undefined);
      throw error;
    });
    deps.forget(path);
    deps.moved((await lstat(held.file)).size);
    let hashed: HashedFile | undefined;
    try {
      hashed = await hashOfPlainFile(held.file);
      if (hashed?.sha256 === expected && (await from.stillThere())) return undefined;
    } catch (error) {
      await putBack(from, name, held, undefined).catch(() => undefined);
      throw error;
    }
    return putBack(from, name, held, hashed);
  };

  const putBackOne = async (file: string, path: string): Promise<boolean> => {
    if (!isSharedPath(path)) return false;
    const from = await folder(path, true);
    if (from === undefined) return false;
    try {
      const target = join(from.at, path.split("/").at(-1)!);
      const [there, held] = await Promise.all([lstatIfThere(target), lstat(file)]);
      if (there !== undefined) return there.ino === held.ino && there.dev === held.dev;
      return await moveUnlessTaken(file, target);
    } finally {
      await from.close();
    }
  };

  const putBackAll = async (): Promise<void> => {
    const trash = await deps.trash(false).catch(() => undefined);
    if (trash === undefined) return;
    const names = (await readdir(trash).catch(() => [])).filter((name) => name.endsWith(HELD));
    for (const name of names) {
      const held = join(trash, name);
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
          if (entry.name.startsWith(LINK_PROBE)) {
            await rm(file, { force: true });
            continue;
          }
          const back = entry.isFile() && (await putBackOne(file, path).catch(() => false));
          if (back) await rm(file, { force: true });
          else left += 1;
        }
      };
      await walk(held, "", 0);
      if (left === 0) await rm(held, { recursive: true, force: true }).catch(() => undefined);
      else await rename(held, join(trash, name.slice(0, -HELD.length))).catch(() => undefined);
    }
  };

  const trashIndex = async (): Promise<ReadonlyMap<string, ReadonlyArray<string>>> => {
    const found = new Map<string, string[]>();
    const trash = await deps.trash(false);
    if (trash === undefined) return found;
    const walk = async (at: string, prefix: string, depth: number): Promise<void> => {
      if (depth > MAX_DEPTH) return;
      for (const entry of await readdir(at, { withFileTypes: true }).catch(() => [])) {
        const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
        if (entry.isDirectory()) await walk(join(at, entry.name), path, depth + 1);
        else if (entry.isFile())
          found.set(path, [...(found.get(path) ?? []), join(at, entry.name)]);
      }
    };
    for (const name of (await readdir(trash)).toSorted().toReversed()) {
      if (name.endsWith(HELD)) continue;
      const at = join(trash, name);
      if ((await lstatIfThere(at))?.isDirectory() === true) await walk(at, "", 0);
    }
    return found;
  };

  return {
    taking,
    /** Where the trash holds each path a delete or a replaced file went, newest first. */
    trashIndex,
    /** The folder `path` is in, held open; `undefined` when it isn't there and `make` is off. */
    folder,
    /** The plain file `name` in a held folder, spelled exactly so; `undefined` when absent. */
    plainFileIn,
    /** A new held bin for the file at `path`. */
    bin,
    /**
     * Moves `name` out of `from` into `held` and hashes it there: `undefined` when it is
     * `expected`'s file and the folder is still where it was, so the step goes on and settles or
     * drops the bin; otherwise what `putBack` answers.
     */
    take,
    /** Puts a taken file back unless its name was taken meanwhile; then it stays in the trash. */
    putBack,
    /**
     * Puts back what a step that was cut off left held, unless the path has a file again; a bin
     * that still holds something then becomes an ordinary one of the trash.
     */
    putBackAll,
  };
};
