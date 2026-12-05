import { errnoCode } from "@gram/contracts";
import { realPath } from "@gram/git";
import { randomBytes } from "node:crypto";
import { constants, existsSync, type Stats } from "node:fs";
import {
  chmod,
  type FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rmdir,
  symlink,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";

const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const DIRECTORY = constants.O_DIRECTORY ?? 0;
const LINUX_O_PATH = 0o10000000;
const HANDLES = process.platform === "linux" && existsSync("/proc/self/fd");

/**
 * For tests only: runs before each step that changes the tree (and before the check that guards
 * it), which is where a swap has to land, so a test can make one there every time.
 */
export const ownedTreeSteps: {
  before: ((step: string, path: string) => Promise<void> | void) | undefined;
} = { before: undefined };

/**
 * A folder of Gram's own, held so that what Gram does in it stays in it, and made private (0700)
 * when held. On Linux it is held by a handle (`O_PATH`, which needs no permission on the folder)
 * and every later step names its children through that handle, so a folder swapped for a link
 * meanwhile is never followed. Elsewhere it is held by path and checked against what was found
 * before each step, which a swap timed between the check and the step can still win.
 */
export interface OwnedFolder {
  /** Where it was found. */
  readonly path: string;
  /** The folder itself, as the operating system reaches the held folder. */
  readonly here: string;
  /** A name directly in it, reached through the held folder, never through its path again. */
  readonly at: (name: string) => string;
  /** Fails when the folder is no longer the one held (only where the system has no handle path). */
  readonly check: () => Promise<void>;
  readonly id: { readonly dev: number; readonly ino: number };
  readonly close: () => Promise<void>;
}

const gone = (error: unknown) => errnoCode(error) === "ENOENT";

const notFolder = (error: unknown) => {
  const code = errnoCode(error);
  return code === "ENOTDIR" || code === "ELOOP";
};

const moved = (path: string) =>
  Object.assign(new Error(`${path} changed while Gram reset it`), { code: "EGRAMMOVED" });

const sameId = (a: Stats, b: OwnedFolder["id"]) => a.dev === b.dev && a.ino === b.ino;

const step = async (kind: string, parent: OwnedFolder, name: string) => {
  await ownedTreeSteps.before?.(kind, join(parent.path, name));
  await parent.check();
};

const hold = async (
  reach: string,
  path: string,
  parent: OwnedFolder | undefined,
  follow: boolean,
): Promise<OwnedFolder> => {
  if (HANDLES) {
    const handle = await open(reach, LINUX_O_PATH | DIRECTORY | (follow ? 0 : NOFOLLOW));
    try {
      const base = `/proc/self/fd/${handle.fd}`;
      await chmod(base, 0o700);
      const id = await handle.stat();
      return {
        path,
        here: base,
        at: (name) => `${base}/${name}`,
        check: async () => {},
        id,
        close: () => handle.close(),
      };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
  const found = await lstat(path);
  if (!follow && (found.isSymbolicLink() || !found.isDirectory()))
    throw Object.assign(new Error(`${path} isn't a folder`), { code: "ENOTDIR" });
  await chmod(path, 0o700);
  let handle: FileHandle | undefined;
  if (DIRECTORY !== 0) {
    handle = await open(path, constants.O_RDONLY | DIRECTORY | (follow ? 0 : NOFOLLOW));
    if (!sameId(await handle.stat(), found) && !follow) {
      await handle.close();
      throw moved(path);
    }
  }
  const id = follow ? ((await handle?.stat()) ?? found) : found;
  const check = async () => {
    await parent?.check();
    const now = await lstat(path).catch(() => undefined);
    if (now === undefined || (!follow && now.isSymbolicLink()) || !sameId(now, id))
      throw moved(path);
  };
  return {
    path,
    here: path,
    at: (name) => join(path, name),
    check,
    id,
    close: async () => handle?.close(),
  };
};

/** Holds Gram's own folder at `path`, which a link may lead to (its data folder). */
export const holdTrusted = async (path: string): Promise<OwnedFolder> => {
  await mkdir(path, { recursive: true });
  const real = await realPath(path);
  return hold(real, real, undefined, true);
};

/** The names in `folder`; one removed meanwhile has none. */
export const namesIn = async (folder: OwnedFolder): Promise<ReadonlyArray<string>> => {
  await folder.check();
  try {
    return await readdir(folder.here);
  } catch (error) {
    if (gone(error)) return [];
    throw error;
  }
};

/** What is at `name` in `folder`, never following a link; `undefined` when nothing is. */
export const entryIn = async (folder: OwnedFolder, name: string): Promise<Stats | undefined> => {
  try {
    return await lstat(folder.at(name));
  } catch (error) {
    if (gone(error)) return undefined;
    throw error;
  }
};

const ATTEMPTS = 4;

/**
 * Removes whatever is at `name` in `folder`: a link or a file is unlinked, never followed; a
 * folder is held, emptied through its handle and removed. Something put back meanwhile is removed
 * again, a few times, then the reset fails.
 */
export const removeIn = async (folder: OwnedFolder, name: string): Promise<void> => {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const found = await entryIn(folder, name);
    if (found === undefined) return;
    if (!found.isDirectory()) {
      await step("unlink", folder, name);
      try {
        await unlink(folder.at(name));
        return;
      } catch (error) {
        if (gone(error)) return;
        if (process.platform === "win32" && found.isSymbolicLink()) {
          await rmdir(folder.at(name));
          return;
        }
        throw error;
      }
    }
    let child: OwnedFolder;
    try {
      child = await hold(folder.at(name), join(folder.path, name), folder, false);
    } catch (error) {
      if (gone(error)) return;
      if (notFolder(error)) continue;
      throw error;
    }
    try {
      for (const each of await namesIn(child)) await removeIn(child, each);
    } finally {
      await child.close();
    }
    await step("rmdir", folder, name);
    try {
      await rmdir(folder.at(name));
      return;
    } catch (error) {
      if (gone(error)) return;
      const code = errnoCode(error);
      if (code === "ENOTEMPTY" || code === "EEXIST" || notFolder(error)) continue;
      throw error;
    }
  }
  throw moved(join(folder.path, name));
};

/**
 * Holds the folder `name` in `folder`, made private. A link, a file or anything else standing in
 * for it is removed; with `create`, a missing folder is made. `undefined` when there is none.
 */
export const holdIn = async (
  folder: OwnedFolder,
  name: string,
  create = false,
): Promise<OwnedFolder | undefined> => {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    try {
      return await hold(folder.at(name), join(folder.path, name), folder, false);
    } catch (error) {
      if (notFolder(error)) await removeIn(folder, name);
      else if (!gone(error)) throw error;
      if (!create) return undefined;
      await step("mkdir", folder, name);
      try {
        await mkdir(folder.at(name), { mode: 0o700 });
      } catch (made) {
        if (errnoCode(made) !== "EEXIST") throw made;
      }
    }
  }
  throw moved(join(folder.path, name));
};

/** Fails unless `name` in `folder` is still the folder `held`, reached without a link. */
export const stillIn = async (folder: OwnedFolder, name: string, held: OwnedFolder) => {
  await folder.check();
  const now = await entryIn(folder, name);
  if (now === undefined || now.isSymbolicLink() || !now.isDirectory() || !sameId(now, held.id))
    throw moved(join(folder.path, name));
};

/**
 * Writes `content` to `name` in `folder`, readable by its owner alone: to a new file there opened
 * without following a link, renamed over whatever stood at `name`, never written through it.
 */
export const writeIn = async (folder: OwnedFolder, name: string, content: string) => {
  const temp = `.${name}.${randomBytes(6).toString("hex")}.tmp`;
  await step("write", folder, temp);
  const handle = await open(
    folder.at(temp),
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW,
    0o600,
  );
  let placed = false;
  try {
    try {
      await handle.writeFile(content);
      await handle.chmod(0o600);
    } finally {
      await handle.close();
    }
    await step("rename", folder, name);
    await rename(folder.at(temp), folder.at(name));
    placed = true;
  } finally {
    if (!placed) await unlink(folder.at(temp)).catch(() => {});
  }
};

/** Makes `name` in `folder` a link to `target`, in place of whatever stood there. */
export const linkIn = async (folder: OwnedFolder, name: string, target: string) => {
  await removeIn(folder, name);
  await step("link", folder, name);
  await symlink(target, folder.at(name), "file");
};
