/** The full check's shards, and the test files one of them holds. */
export const SHARDS = 4;
const FILES_PER_SHARD = 480;

/** How many test files each Vitest project has among `tracked` paths. */
export function testFiles(tracked, graph) {
  const counts = new Map();
  for (const path of tracked) {
    if (!/\.test\.(ts|tsx|mjs)$/.test(path)) continue;
    const project = path.startsWith("tools/")
      ? "tools"
      : graph.find((ws) => path.startsWith(`${ws.dir}/`))?.project;
    if (project !== undefined) counts.set(project, (counts.get(project) ?? 0) + 1);
  }
  return counts;
}

const tests = (count, extra) =>
  Array.from({ length: count }, (_, i) => `--only tests --shard ${i + 1}/${count}${extra}`);

/**
 * run.mjs's arguments for each CI job of a check of `scope` (affected.mjs): the static stages, then
 * the tests' shards. The `tools` tests read sources across the workspaces, so they run with any.
 */
export function checkParts(scope, counts) {
  if (scope.all) return ["--only static", ...tests(SHARDS, "")];
  if (scope.projects.length === 0) return ["--only static"];
  const projects = [...new Set([...scope.projects, "tools"])];
  const files = projects.reduce((sum, project) => sum + (counts.get(project) ?? 0), 0);
  const count = Math.min(SHARDS, Math.max(1, Math.ceil(files / FILES_PER_SHARD)));
  return ["--only static", ...tests(count, ` --projects ${projects.join(",")}`)];
}
