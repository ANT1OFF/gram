import type { Stats } from "node:fs";
import { readdir, stat } from "node:fs/promises";

/** A file written this recently is never turned back into a stand-in: it may still be in use. */
export const SHARED_EVICT_QUIET_MS = 10 * 60 * 1000;

const inodeOf = (info: Pick<Stats, "dev" | "ino">) => `${info.dev}:${info.ino}`;

/**
 * The files some process holds open, by inode, read from `/proc`; `undefined` where the system
 * doesn't say (anything but Linux), where nothing may be evicted.
 */
export const openFiles = async (): Promise<ReadonlySet<string> | undefined> => {
  if (process.platform !== "linux") return undefined;
  const open = new Set<string>();
  for (const pid of await readdir("/proc").catch(() => [])) {
    if (!/^\d+$/.test(pid)) continue;
    for (const fd of await readdir(`/proc/${pid}/fd`).catch(() => [])) {
      const info = await stat(`/proc/${pid}/fd/${fd}`).catch(() => undefined);
      if (info?.isFile() === true) open.add(inodeOf(info));
    }
  }
  return open;
};

/**
 * Whether the file `info` describes may go back to a stand-in now: a plain file with no other name,
 * not written in the last `SHARED_EVICT_QUIET_MS`, that no process holds open (`openFiles`). Where
 * open files can't be told, nothing may.
 */
export const idleFile = async (info: Stats, now: number): Promise<boolean> => {
  if (!info.isFile() || info.nlink !== 1 || now - info.mtimeMs < SHARED_EVICT_QUIET_MS)
    return false;
  const open = await openFiles();
  return open !== undefined && !open.has(inodeOf(info));
};

/**
 * Whether `info` is the same file as `before`, untouched: its inode, size, modification time and
 * change time. A write that keeps the size and sets the modification time back still moves the
 * change time; so does a rename, so compare two stats taken on the same side of one.
 */
export const sameFile = (before: Stats, info: Stats): boolean =>
  info.dev === before.dev &&
  info.ino === before.ino &&
  info.size === before.size &&
  info.mtimeMs === before.mtimeMs &&
  info.ctimeMs === before.ctimeMs;
