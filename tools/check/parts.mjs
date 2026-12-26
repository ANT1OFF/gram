import { secondsOf } from "./shards.mjs";

/** The full check's shards, and the seconds of test files one of them holds. */
export const SHARDS = 10;
const SECONDS_PER_SHARD = 800;

/** How many seconds of test files each Vitest project has among `tracked` paths. */
export function testSeconds(tracked, graph, seconds = secondsOf) {
  const totals = new Map();
  for (const path of tracked) {
    if (!/\.test\.(ts|tsx|mjs)$/.test(path)) continue;
    const project = path.startsWith("tools/")
      ? "tools"
      : graph.find((ws) => path.startsWith(`${ws.dir}/`))?.project;
    if (project !== undefined) totals.set(project, (totals.get(project) ?? 0) + seconds(path));
  }
  return totals;
}

const tests = (count, extra) =>
  Array.from({ length: count }, (_, i) => `--only tests --shard ${i + 1}/${count}${extra}`);

/**
 * run.mjs's arguments for each CI job of a check of `scope` (affected.mjs): the static stages, then
 * the tests' shards. The `tools` tests read sources across the workspaces, so they run with any.
 */
export function checkParts(scope, totals, limit = SHARDS) {
  if (!Number.isInteger(limit) || limit < 1 || limit > SHARDS)
    throw new Error(`--max-shards must be an integer between 1 and ${SHARDS}`);
  if (scope.all) return ["--only static", ...tests(limit, "")];
  if (scope.projects.length === 0) return ["--only static"];
  const projects = [...new Set([...scope.projects, "tools"])];
  const seconds = projects.reduce((sum, project) => sum + (totals.get(project) ?? 0), 0);
  const count = Math.min(limit, Math.max(1, Math.ceil(seconds / SECONDS_PER_SHARD)));
  return ["--only static", ...tests(count, ` --projects ${projects.join(",")}`)];
}
