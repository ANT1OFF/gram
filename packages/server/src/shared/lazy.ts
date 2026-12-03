import type { SharedListing } from "@gram/contracts/server";
import { standInName } from "./stand-in.ts";

const NAME_MOST_BYTES = 255;

/** A file this size or smaller comes to a lazy machine with the listing, within `SHARED_LAZY_SMALL_TOTAL`. */
export const SHARED_LAZY_SMALL_BYTES = 256 * 1024;
/** The most bytes of small files a lazy machine is sent with the listing, newest first. */
export const SHARED_LAZY_SMALL_TOTAL = 64 * 2 ** 20;

/** What a round with a lazy machine brings bodies for; every other file gets a stand-in. */
export interface SharedLazy {
  /** Paths the machine asked for (`shared_get`, files named in a brief): always brought. */
  readonly pinned: ReadonlySet<string>;
  /** When each pinned path was last asked for, in epoch milliseconds: what eviction goes by. */
  readonly askedAt?: ReadonlyMap<string, number>;
  /** The most bytes of files the machine's copy keeps before it evicts; `SHARED_FOLDER_MAX_BYTES`. */
  readonly capBytes?: number;
}

/** The control plane's files of `SHARED_LAZY_SMALL_BYTES` or less a lazy machine is sent at once. */
export const smallBodies = (server: SharedListing): ReadonlySet<string> => {
  const wanted = new Set<string>();
  let room = SHARED_LAZY_SMALL_TOTAL;
  const small = server.entries
    .filter((entry) => entry.size <= SHARED_LAZY_SMALL_BYTES)
    .toSorted((a, b) => b.mtimeMs - a.mtimeMs || (a.path < b.path ? -1 : 1));
  for (const entry of small) {
    if (entry.size > room) break;
    room -= entry.size;
    wanted.add(entry.path);
  }
  return wanted;
};

/**
 * The paths whose bodies a lazy machine gets: every file it already holds as a body (a mirror from
 * before, or a file fetched), so nothing is downloaded again and a held body is kept current; the
 * pinned ones; files whose stand-in's name would be too long for a file system to hold; and the
 * control plane's files of `SHARED_LAZY_SMALL_BYTES` or less, newest first,
 * up to `SHARED_LAZY_SMALL_TOTAL` in all.
 */
export const lazyBodies = (
  server: SharedListing,
  host: SharedListing,
  lazy: SharedLazy,
): ReadonlySet<string> => {
  const wanted = new Set<string>(lazy.pinned);
  for (const entry of host.entries) if (entry.remote !== true) wanted.add(entry.path);
  for (const entry of server.entries)
    if (Buffer.byteLength(standInName(entry.path.split("/").at(-1)!)) > NAME_MOST_BYTES)
      wanted.add(entry.path);
  for (const path of smallBodies(server)) wanted.add(path);
  return wanted;
};
