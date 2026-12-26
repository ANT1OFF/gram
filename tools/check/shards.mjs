// Which test files one CI shard takes (`vitest --shard`, through the root `vitest.config.ts`).
//
// Vitest deals a shard's files by a hash of their paths, and they differ from milliseconds to a
// minute and a half: of four shards one ran 482 seconds and another 669, and the check waits for
// the slowest. Here each file goes, heaviest first, to the shard with the least so far, so the
// shards end together. Every file is in exactly one shard (shards.test.mjs).
import { FILE_SECONDS, UNLISTED_SECONDS } from "./shard-seconds.mjs";

/** How long `file` takes, in seconds: a file FILE_SECONDS lacks is one of the quick ones. */
export const secondsOf = (file, seconds = FILE_SECONDS) => seconds[file] ?? UNLISTED_SECONDS;

/** `files` dealt over `count` shards: heaviest first, each to the shard with the least so far. */
export function dealShards(files, count, seconds = FILE_SECONDS) {
  const shards = Array.from({ length: count }, () => ({ load: 0, files: [] }));
  const weight = (file) => secondsOf(file, seconds);
  const order = files.toSorted((a, b) => weight(b) - weight(a) || (a < b ? -1 : 1));
  for (const file of order) {
    const lightest = shards.reduce((least, next) => (next.load < least.load ? next : least));
    lightest.files.push(file);
    lightest.load += weight(file);
  }
  return shards.map((shard) => shard.files);
}
