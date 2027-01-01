export const DOCUMENTATION_POLICY = "gram-prose-v2";
export type CiKind = "docs" | "full";
/**
 * What a change runs beside `classify`/`qualification`: the static stages and bundle build, the
 * Vitest suite on Linux, the same suite on macOS, the unsigned packages, and the mock-API
 * Playwright suite.
 */
export type CiLane = "static" | "tests" | "macos" | "package" | "e2e";
export const CI_LANES: ReadonlyArray<CiLane> = ["static", "tests", "macos", "package", "e2e"];

const MACOS_SENSITIVE = /^(apps\/desktop|packages\/(agents|git|server|shell))\//;
const MACOS_NEUTRAL = /^(apps\/web|packages\/(contracts|themes))\//;

const ordinaryPath = (path: string) =>
  /^[\w@+.-]+(\/[\w@+.-]+)*$/.test(path) &&
  !path.split("/").some((segment) => segment === "." || segment === "..");

const READ_BY_TESTS: ReadonlyArray<readonly [RegExp, ReadonlyArray<CiLane>]> = [
  [/^docs\/design\/mocks\/needs-you-home\//, ["e2e"]],
  [/^docs\/design\/mocks\/tokens\.(config\.json|css)$/, []],
  [/^\.agents\/skills\/mock-build\/kit\//, ["e2e"]],
  [/^\.agents\/skills\/mock-build\//, []],
];

const prose = (path: string) =>
  path.startsWith("docs/") || (path.endsWith(".md") && !/^(apps|packages|tools)\//.test(path));

const extraLanes = (path: string): ReadonlyArray<CiLane> | undefined => {
  for (const [pattern, lanes] of READ_BY_TESTS) if (pattern.test(path)) return lanes;
  if (/^(apps|packages)\/[\w-]+\/(src|scripts)\/.+\.test\.(ts|tsx|mjs)$/.test(path)) return [];
  if (/^tools\/.+\.test\.mjs$/.test(path)) return [];
  if (path.startsWith("apps/web/e2e/")) return ["e2e"];
  if (/^apps\/web\/(e2e-real|pr-shots)\//.test(path)) return [];
  if (path.startsWith("apps/desktop/")) return ["package"];
  if (
    /^tools\/(release-rc|release-stable|mock-kit|dead-code|public-text)\//.test(path) ||
    /^tools\/(check-docs|check-public-scaffold|scaffold-boundaries|check-release-please|test-release-please|check-dependency-pins)\.mjs$/.test(
      path,
    )
  )
    return [];
  return undefined;
};

const pathLanes = (path: string): "docs" | ReadonlyArray<CiLane> => {
  if (!ordinaryPath(path)) return CI_LANES;
  const extra = extraLanes(path);
  if (extra === undefined) {
    if (prose(path)) return "docs";
    return MACOS_NEUTRAL.test(path) ? CI_LANES.filter((lane) => lane !== "macos") : CI_LANES;
  }
  return ["static", "tests", ...(MACOS_SENSITIVE.test(path) ? (["macos"] as const) : []), ...extra];
};

const editedSpec = /^apps\/web\/e2e\/([\w-]+)\.spec\.ts$/;
const requiredSpec = /^(ai-helpers|approval-states|folder-access|gateways|subscription-agents)$/;
const webFeature =
  /^apps\/web\/src\/(?:api|companion|components|composer|editor|history|inbox|keyboard|lib|motion|new-thread|orchestration|palette|panels|reviews|settings|side-chat|sidebar|stores|styles|theme|thread|threads|usage|views|welcome|whats-new)\//;
const serverFeature =
  /^packages\/server\/src\/(?:events|github|goals|helper|jobs|orchestration|plans|routines|runtime|thread-profiles|usage|waits|wakes)\//;
const portableContract =
  /^packages\/contracts\/src\/(?:deferred-output|errors|sent-replies|thread-profile|ui-message|worker-job)(?:\.test)?\.ts$/;
const nativeOrSensitive =
  /(?:^|[./_-])(?:access|approv\w*|auth\w*|broker|capabilit\w*|consent|credential\w*|device|electron|gateways?|grants?|hosted|identit\w*|ipc|launch\w*|login|macos|main|mcp|migration\w*|native|oauth\w*|packag(?:e|ing)|permission\w*|persistence|policy|preload|pty|sandbox\w*|scopes?|secrets?|security|session\w*|shell|sign-in|signature\w*|smoke|startup|terminal|tokens?|trust\w*|updates?)(?:$|[./_-])/i;
const portableServer =
  /^packages\/server\/src\/(?:github\/budget|helper\/(?:catch-up|feature-summary|material|stuck))(?:\.test)?\.ts$/;

/**
 * Complete `git diff --raw -z --no-abbrev` between the actual base and head, not a merge base:
 * `docs` when every path is prose, else the lanes the paths can affect. Both rename paths and modes
 * matter; malformed, empty or unknown input always selects every lane.
 */
export function ciPlan(
  raw: string,
  targeted = false,
): {
  lanes: "docs" | ReadonlySet<CiLane>;
  focused: boolean;
  specs?: string[];
} {
  const all = { lanes: new Set(CI_LANES), focused: false };
  if (raw === "" || !raw.endsWith("\0")) return all;
  const fields = raw.slice(0, -1).split("\0");
  const lanes = new Set<CiLane>();
  let docs = true;
  let focused = true;
  let applicationOnly = true;
  let portable = true;
  const specs = new Set<string>();
  const add = (path: string | undefined) => {
    if (path === undefined || path === "") return false;
    const selected = pathLanes(path);
    if (selected === "docs") return true;
    docs = false;
    const spec = editedSpec.exec(path)?.[1];
    const walkthrough = spec !== undefined && !requiredSpec.test(spec);
    if (walkthrough) specs.add(spec);
    const source =
      ordinaryPath(path) &&
      /\.(?:tsx?|css)$/.test(path) &&
      !path.endsWith(".d.ts") &&
      (webFeature.test(path) || serverFeature.test(path) || portableContract.test(path)) &&
      !nativeOrSensitive.test(path);
    const isolated = /^apps\/web\/(?:e2e-real\/[\w-]+\.spec|pr-shots\/[\w-]+)\.ts$/.test(path);
    if (!source && !walkthrough && !isolated) applicationOnly = false;
    if (serverFeature.test(path) && !portableServer.test(path)) portable = false;
    if (
      !ordinaryPath(path) ||
      !/^(apps\/(desktop|web)|packages\/(agents|contracts|git|server|shell|themes))\/src\//.test(
        path,
      ) ||
      /^packages\/git\/src\/(ci-|merge-ci)/.test(path)
    ) {
      focused = false;
    }
    for (const lane of selected) lanes.add(lane);
    return true;
  };
  for (let i = 0; i < fields.length;) {
    const match = /^:(\d{6}) (\d{6}) [a-f0-9]{40} [a-f0-9]{40} (A|D|M|R\d{1,3})$/.exec(
      fields[i++] ?? "",
    );
    if (match === null) return all;
    const [, before, after, status] = match;
    if (
      (before !== "100644" && before !== "000000") ||
      (after !== "100644" && after !== "000000") ||
      (status === "A"
        ? before !== "000000" || after !== "100644"
        : status === "D"
          ? before !== "100644" || after !== "000000"
          : before !== "100644" || after !== "100644")
    )
      return all;
    if (status !== "M" && status !== "A") targeted = false;
    if (!add(fields[i++])) return all;
    if (status?.startsWith("R")) {
      if (Number(status.slice(1)) > 100 || !add(fields[i++])) return all;
    }
  }
  if (targeted && applicationOnly) {
    lanes.delete("package");
    if (portable) lanes.delete("macos");
    if (portable && specs.size > 0 && specs.size <= 6)
      return { lanes, focused: true, specs: [...specs].toSorted() };
  }
  return { lanes: docs ? "docs" : lanes, focused: focused && lanes.has("e2e") };
}

export function focusedBrowser(
  headRef: string | undefined,
  workflow: {
    path: string;
    event: string;
    jobs: ReadonlyArray<string>;
    focusedBrowser?: boolean;
    laneJobs?: { e2e?: ReadonlyArray<string> };
  },
) {
  const slots = workflow.laneJobs?.e2e;
  return (
    !!headRef &&
    !headRef.startsWith("release-please--") &&
    workflow.focusedBrowser === true &&
    workflow.path === ".github/workflows/check.yml" &&
    workflow.event === "pull_request" &&
    Array.isArray(workflow.jobs) &&
    Array.isArray(slots) &&
    slots.length === 8 &&
    slots.every(
      (name, index) =>
        typeof name === "string" && name === `e2e ${index + 1}/8` && workflow.jobs.includes(name),
    )
  );
}

export function ciLanes(raw: string): "docs" | ReadonlySet<CiLane> {
  return ciPlan(raw).lanes;
}

/** `docs` when every changed path is prose; anything else, including malformed input, is full. */
export const classifyCiDiff = (raw: string): CiKind => (ciLanes(raw) === "docs" ? "docs" : "full");

/** No relative pathspec, external diff, text conversion, submodule suppression or replace refs. */
export const ciDiffArgs = (base: string, head: string) => [
  "--no-replace-objects",
  "diff",
  "--raw",
  "-z",
  "--no-abbrev",
  "--no-ext-diff",
  "--no-textconv",
  "--no-relative",
  "--ignore-submodules=none",
  "--find-renames",
  base,
  head,
  "--",
];

/**
 * `classify` outputs `kind` (`docs`, or `code` with the `lanes` it selected) and every other job's
 * result, keyed by its lane (`docs` for the docs job). Each job must have succeeded when its lane
 * is selected and been skipped when it isn't: a skip passes only when classification asked for it.
 */
export function qualifiedCiResults(
  kind: string,
  lanes: ReadonlyArray<string>,
  classify: string | undefined,
  jobs: ReadonlyArray<{ readonly lane: string; readonly result: string | undefined }>,
) {
  if (classify !== "success") return false;
  if (kind === "docs" ? lanes.length !== 0 : kind !== "code" || lanes.length === 0) return false;
  if (lanes.some((lane) => !(CI_LANES as ReadonlyArray<string>).includes(lane))) return false;
  if (new Set(lanes).size !== lanes.length) return false;
  const selected = new Set(kind === "docs" ? ["docs"] : lanes);
  const known = new Set(["docs", ...CI_LANES]);
  if ([...selected].some((lane) => !jobs.some((job) => job.lane === lane))) return false;
  return jobs.every(
    (job) => known.has(job.lane) && job.result === (selected.has(job.lane) ? "success" : "skipped"),
  );
}
