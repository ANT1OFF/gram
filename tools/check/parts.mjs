import { READS } from "./affected.mjs";
import { SHARDS, secondsOf } from "./shards.mjs";

/** The seconds of test files one shard holds. */
export const SECONDS_PER_SHARD = 2200;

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
export function checkParts(scope, totals, limit = SHARDS, omit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > SHARDS)
    throw new Error(`--max-shards must be an integer between 1 and ${SHARDS}`);
  if (scope.all) return ["--only static", ...tests(limit, "")];
  if (scope.projects.length === 0) return ["--only static"];
  const projects = [...new Set([...scope.projects, "tools"])];
  const seconds = projects.reduce((sum, project) => sum + (totals.get(project) ?? 0), 0);
  const saved = omit
    ? TOOL_FIXTURES.get(omit).reduce((total, file) => total + secondsOf("tools/" + file), 0)
    : 0;
  const count = Math.min(limit, Math.max(1, Math.ceil((seconds - saved) / SECONDS_PER_SHARD)));
  return [
    "--only static",
    ...tests(count, ` --projects ${projects.join(",")}${omit ? " " + omit : ""}`),
  ];
}

// Vitest's exclusions are relative to each project. Keep the fixture names
// literal and qualify them against all tracked paths before using them.
const synthetic = [
  "check/slots.test.mjs",
  "check/test-loop.test.mjs",
  "check/vitest-args.test.mjs",
  "release-rc/check-slot.test.mjs",
];
export const TOOL_FIXTURES = new Map([
  ["--omit-synthetic", synthetic],
  ["--omit-synthetic-and-stable", [...synthetic, "release-stable/stable.test.mjs"]],
]);

// The synthetic fixtures build their own projects. The stable release exercise
// also reads the native updater, desktop feed, shared contracts and What's New
// cards. Keep it for every change outside the narrow source allowlist.
export function fixtureFlag(changed, tracked) {
  const known = new Set(tracked);
  if (
    !changed.length ||
    changed.some(
      (path) =>
        !known.has(path) ||
        READS.some((read) => read.path.test(path)) ||
        !/^(?:(?:apps|packages)\/[\w-]+\/src\/.*\.(?:tsx?|css)|docs\/.*\.md)$/.test(path),
    )
  )
    return;
  const flag = changed.every((path) =>
    /^(packages\/(agents|server)\/src\/|apps\/web\/src\/(?!whats-new\/)|docs\/)/.test(path),
  )
    ? "--omit-synthetic-and-stable"
    : "--omit-synthetic";
  const omitted = TOOL_FIXTURES.get(flag);
  if (
    tracked.some(
      (path) => !path.startsWith("tools/") && omitted.some((file) => path.endsWith("/" + file)),
    )
  )
    return;
  return flag;
}
