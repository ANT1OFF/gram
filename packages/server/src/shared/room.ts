import { lstat, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

/** How long a file on its way in keeps its room with no part arriving, before a listing frees it. */
export const SHARED_INCOMING_IDLE_MS = 5 * 60 * 1000;
const MAX_DEPTH = 33;

const grownOutside = new Map<string, number>();

/**
 * Says that something other than a sync put `bytes` in the shared folder at `root` (a copy that
 * brings a mock from another machine, say), holding the folder's lock: the folder's tree counts
 * them against its room until its next listing counts them itself.
 */
export const sharedFolderGrew = (root: string, bytes: number) => {
  const key = resolve(root);
  grownOutside.set(key, (grownOutside.get(key) ?? 0) + bytes);
};

/** Bytes of plain files under `folder`, links not followed, leaving out what `skip` names. */
export const bytesUnder = async (
  folder: string,
  skip: (absolute: string, depth: number) => boolean = () => false,
  depth = 0,
): Promise<number> => {
  let total = 0;
  const names = await readdir(folder, { withFileTypes: true }).catch(() => []);
  for (const entry of names) {
    const absolute = join(folder, entry.name);
    if (skip(absolute, depth)) continue;
    if (entry.isDirectory()) {
      if (depth < MAX_DEPTH) total += await bytesUnder(absolute, skip, depth + 1);
    } else if (entry.isFile()) {
      total += (await lstat(absolute).catch(() => undefined))?.size ?? 0;
    }
  }
  return total;
};

class Tally {
  value: number | undefined = undefined;
  private readonly counting = new Set<{ grown: number }>();

  add(bytes: number) {
    if (this.value !== undefined) this.value = Math.max(0, this.value + bytes);
    if (bytes > 0) for (const count of this.counting) count.grown += bytes;
  }

  async countWith(count: () => Promise<number>) {
    const mine = { grown: 0 };
    this.counting.add(mine);
    try {
      const counted = await count();
      this.value = counted + mine.grown;
    } finally {
      this.counting.delete(mine);
    }
  }
}

/**
 * The bytes a shared folder's copy holds, kept as a running count rather than walked for each file
 * that comes in: set by each listing, which already reads every file's size, and moved by what the
 * tree itself places, deletes and empties from its trash. A file on its way in holds its whole
 * size from its first part until it is placed or given up, so copies arriving side by side can't
 * each pass the quota on the room another is about to take. A count taken while the folder
 * changes keeps what it grew by meanwhile, which the count may also have seen: it errs high until
 * the next count, never low, so it never lets in more than there is room for.
 */
export const sharedRoom = (
  root: string,
  maxBytes: number,
  options: {
    readonly now: () => number;
    /** The folder's files, the trash and incoming files left out, for a first count. */
    readonly countFiles: () => Promise<number>;
    readonly trash: string;
  },
) => {
  const base = resolve(root);
  const files = new Tally();
  const trash = new Tally();
  const incoming = new Map<string, { size: number; touched: number }>();
  let outsideCounted = grownOutside.get(base) ?? 0;

  const used = () => {
    let total = (files.value ?? 0) + (trash.value ?? 0);
    for (const one of incoming.values()) total += one.size;
    return total + (grownOutside.get(base) ?? 0) - outsideCounted;
  };

  const countTrash = () => trash.countWith(() => bytesUnder(options.trash));

  return {
    /** Counts the folder when nothing has yet. */
    counted: async () => {
      if (files.value === undefined) {
        const outside = grownOutside.get(base) ?? 0;
        await files.countWith(options.countFiles);
        outsideCounted = outside;
      }
      if (trash.value === undefined) await countTrash();
    },
    /** Whether `size` more bytes, in place of `replaced`, fit beside what is there and coming. */
    fits: (replaced: number, size: number) => used() - replaced + size <= maxBytes,
    /** Whether what is there and coming, less `replaced`, is still within the room. */
    within: (replaced: number) => used() - replaced <= maxBytes,
    /** Holds `size` bytes for a file on its way in at `at`, or keeps it held a while longer. */
    hold: (at: string, size: number) => {
      incoming.set(at, { size, touched: options.now() });
    },
    isHeld: (at: string) => incoming.has(at),
    /** The file on its way in at `at` is gone, placed or not; `placed` the bytes it then added. */
    release: (at: string, placed = 0) => {
      incoming.delete(at);
      files.add(placed);
    },
    /** A file of `size` bytes moved from the folder to its trash. */
    trashed: (size: number) => {
      files.add(-size);
      trash.add(size);
    },
    /** A file of `size` bytes in the trash is gone from it: dropped, or moved out of the folder. */
    untrashed: (size: number) => {
      trash.add(-size);
    },
    countTrash,
    /**
     * A listing's count of the folder's files: `count` walks them, skipping incoming files still
     * held. Files on their way in with no part for `SHARED_INCOMING_IDLE_MS` are let go first, so
     * the walk counts what they left on disk.
     */
    listed: async (count: (held: (at: string) => boolean) => Promise<number>) => {
      const at = options.now();
      for (const [path, one] of incoming)
        if (at - one.touched > SHARED_INCOMING_IDLE_MS) incoming.delete(path);
      const outside = grownOutside.get(base) ?? 0;
      await files.countWith(() => count((path) => incoming.has(path)));
      outsideCounted = outside;
    },
  };
};

export type SharedRoom = ReturnType<typeof sharedRoom>;
