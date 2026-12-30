// Which test files one CI shard takes (`vitest --shard`, through the root `vitest.config.ts`).
//
// Vitest deals a shard's files by a hash of their paths, and they differ from milliseconds to a
// minute and a half: of four shards one ran 482 seconds and another 669, and the check waits for
// the slowest. Here each batch goes, heaviest first, to the shard with the least so far, so the
// shards end together. Every file is in exactly one shard (shards.test.mjs).
import { FILE_SECONDS, UNLISTED_SECONDS } from "./shard-seconds.mjs";

/** The full check's shards. */
export const SHARDS = 4;

/** How long `file` takes, in seconds: a file FILE_SECONDS lacks is one of the quick ones. */
export const secondsOf = (file, seconds = FILE_SECONDS) => seconds[file] ?? UNLISTED_SECONDS;

// Vitest reuses a worker only if the next file belongs to the same shared project.
// Keep long files first across all projects so a lone slow test cannot hold up the
// tail. Batch the shorter files by project, with isolated files in one queue.
export function orderShard(files, seconds) {
  const longestFirst = files.toSorted((a, b) => seconds(b) - seconds(a));
  const batches = Map.groupBy(longestFirst, (file) => {
    if (seconds(file) > 20) return null;
    return file.project.config.isolate ? undefined : file.project;
  });
  return [...batches.values()].flat();
}

// A shared project pays to load its dependencies on every shard it reaches. Keep
// its cheap Node units together. Server and Git fixtures can do substantial work even
// in shared workers, so deal them individually along with the known slow files.
function shardBatches(files, count, seconds, shared) {
  const byProject = Map.groupBy(files.toSorted(), (file) =>
    seconds[file] === undefined && !/^packages\/(server|git)\//.test(file)
      ? shared.get(file)
      : undefined,
  );
  const result = [];
  for (const [project, paths] of byProject) {
    if (project === undefined) {
      for (const file of paths) result.push({ files: [file], weight: secondsOf(file, seconds) });
      continue;
    }
    // Spread neighbouring paths across equally sized batches. Warm Node units
    // averaged under half a worker-second each across the shared projects.
    // Give a project its share of the shards, even when it is all that ran.
    const share = Math.ceil((paths.length * count) / files.length);
    const length = Math.min(paths.length, Math.max(share, Math.ceil(paths.length / 128)));
    const parts = Array.from({ length }, () => []);
    paths.forEach((file, i) => parts[i % parts.length].push(file));
    for (const part of parts) result.push({ files: part, weight: part.length / 2 });
  }
  return result.toSorted((a, b) => b.weight - a.weight || (a.files[0] < b.files[0] ? -1 : 1));
}

/** Deal the heaviest remaining batch to the lightest shard. */
export function dealShards(
  files,
  count,
  seconds = FILE_SECONDS,
  pairedStatic = false,
  shared = new Map(),
) {
  const shards = Array.from({ length: count }, () => ({ load: 0, files: [] }));
  const order = shardBatches(files, count, seconds, shared);
  // The paired runner installs, checks and builds before its tests. Charge it half an
  // average shard up front. Every worker must compute the same assignment from this plan.
  if (pairedStatic && count === SHARDS)
    shards[0].load = order.reduce((sum, batch) => sum + batch.weight, 0) / (2 * count);
  for (const batch of order) {
    const lightest = shards.reduce((least, next) => (next.load < least.load ? next : least));
    lightest.files.push(...batch.files);
    lightest.load += batch.weight;
  }
  return shards.map((shard) => shard.files);
}
