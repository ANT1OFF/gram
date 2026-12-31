import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import type { PermissionMode } from "./domain.ts";
import { MergePolicyRepo, type MergeReviewPolicy } from "./merge-policy.ts";
import { browserAppProblem, browserSiteProblem } from "./settings.ts";
import { sameValue } from "./settings-writes.ts";
import {
  type Autonomy,
  autonomyOf,
  type ConnectorSet,
  connectorEntryProblem,
  connectorSetOf,
  coveredBy,
  narrowAllowlist,
  type OrchestratorCharter,
  SharedDefaults,
  type SharedLimits,
  type WorkspaceShared,
} from "./workspaces.ts";

/** What overlap advice ignores in a workspace that lists nothing: lockfiles. */
export const DEFAULT_OVERLAP_IGNORE_PATHS: ReadonlyArray<string> = [
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "Cargo.lock",
  "Gemfile.lock",
  "poetry.lock",
  "uv.lock",
  "Pipfile.lock",
  "composer.lock",
  "mix.lock",
  "Package.resolved",
];

const AUTONOMY_ORDER: ReadonlyArray<Autonomy> = ["supervised", "publish", "full"];

const LEAST_ASKING_LAST: ReadonlyArray<PermissionMode> = [
  "plan",
  "default",
  "acceptEdits",
  "auto",
  "dontAsk",
  "bypassPermissions",
];

const MOST_REVIEW_FIRST: ReadonlyArray<MergeReviewPolicy> = ["bot", "automatic", "solo"];

const atMost = <A>(order: ReadonlyArray<A>, value: A, limit: A): A =>
  order.indexOf(value) <= order.indexOf(limit) ? value : limit;

/** `mode`, or the most a workspace's limits let its workers run in (`SharedLimits.workerMode`). */
export const workerModeWithin = (mode: PermissionMode, limit: PermissionMode | undefined) =>
  limit === undefined ? mode : atMost(LEAST_ASKING_LAST, mode, limit);

const patterned = (entry: string) => entry.includes("*");
const mayLetIn = (entry: string, denied: string) =>
  coveredBy([entry], denied) || (patterned(entry) && patterned(denied));

const withinConnectors = (
  own: ConnectorSet | undefined,
  allow: ReadonlyArray<string>,
): ConnectorSet => {
  if (own === undefined) return { allow };
  if ("allow" in own)
    return own.allow.every((entry) => coveredBy(allow, entry))
      ? own
      : { allow: narrowAllowlist(own.allow, allow) };
  return {
    allow: allow.filter(
      (entry) => !coveredBy(own.deny, entry) && !own.deny.some((denied) => mayLetIn(entry, denied)),
    ),
  };
};

const usable = (
  entries: ReadonlyArray<string> | undefined,
  problemOf: (entry: string) => string | undefined,
  keyOf: (entry: string) => string,
) => (entries ?? []).filter((entry) => problemOf(entry) === undefined).map(keyOf);

const NO_SITE_OR_APP = "none.invalid";

const withinBrowserList = (
  own: ReadonlyArray<string> | undefined,
  limit: ReadonlyArray<string>,
  problemOf: (entry: string) => string | undefined,
  keyOf: (entry: string) => string,
): ReadonlyArray<string> => {
  const kept = usable(own, problemOf, keyOf);
  if (kept.length === 0) return limit;
  const allowed = new Set([...limit.map(keyOf), NO_SITE_OR_APP]);
  const common = kept.filter((entry) => allowed.has(entry));
  if (own !== undefined && common.length === kept.length) return own;
  return common.length === 0 ? [NO_SITE_OR_APP] : common;
};

const ownList = (entries: ReadonlyArray<string> | undefined) =>
  entries?.length === 0 ? undefined : entries;
const lowered = (entry: string) => entry.trim().toLowerCase();
const trimmed = (entry: string) => entry.trim();

const ignoredBy = (limit: ReadonlyArray<string>, path: string): boolean =>
  limit.includes(path) || limit.includes(path.slice(path.lastIndexOf("/") + 1));

const withinReviews = (
  charter: OrchestratorCharter,
  limits: SharedLimits,
): Pick<OrchestratorCharter, "mergeReviewPolicy" | "repoMergeReviewPolicies"> => {
  const { mergeReviewPolicy: own, repoMergeReviewPolicies: overrides } = charter;
  const most = limits.mergeReviewPolicy;
  const general =
    own === undefined || most === undefined ? own : atMost(MOST_REVIEW_FIRST, own, most);
  const named = Object.entries(limits.repoMergeReviewPolicies ?? {});
  const limitOf = (repo: string) =>
    named.find(([each]) => lowered(each) === lowered(repo))?.[1] ?? most;
  const held = (overrides ?? []).map((entry) => {
    const limit = limitOf(entry.repo);
    return limit === undefined
      ? entry
      : { ...entry, policy: atMost(MOST_REVIEW_FIRST, entry.policy, limit) };
  });
  const missing = named.flatMap(([repo, limit]) =>
    held.some((entry) => lowered(entry.repo) === lowered(repo)) ||
    atMost(MOST_REVIEW_FIRST, general ?? "bot", limit) === (general ?? "bot")
      ? []
      : [{ repo, policy: limit }],
  );
  const repos = [...held, ...missing];
  return {
    ...(general === undefined ? {} : { mergeReviewPolicy: general }),
    ...(repos.length === 0 && overrides === undefined ? {} : { repoMergeReviewPolicies: repos }),
  };
};

/**
 * `charter` within `limits`, and the fields that had to narrow. Each field is held to its limit by
 * what it means, so a charter already narrower than a limit is left exactly as it is, and an absent
 * field is read as what it stands for: every connector, the bot approval gate, lockfiles, and for
 * `workerMode` auto or bypass by the user's own settings, so a limit below bypass writes it down.
 * A browser list absent or empty is read as the user-wide one in `agents`, and one with nothing in
 * common with its limit becomes `none.invalid`, since an empty one would mean the user-wide list.
 */
export const narrowedCharter = (
  charter: OrchestratorCharter,
  limits: SharedLimits,
  agents: Pick<OrchestratorCharter, "browserSites" | "browserApps"> = {},
): { readonly charter: OrchestratorCharter; readonly narrowed: ReadonlyArray<string> } => {
  const within: Partial<OrchestratorCharter> = {
    ...(limits.autonomy === undefined ||
    atMost(AUTONOMY_ORDER, autonomyOf(charter), limits.autonomy) === autonomyOf(charter)
      ? {}
      : { autonomy: limits.autonomy }),
    ...(limits.workerMode === undefined ||
    (limits.workerMode === "bypassPermissions" && charter.workerMode === undefined)
      ? {}
      : {
          workerMode: atMost(LEAST_ASKING_LAST, charter.workerMode ?? "auto", limits.workerMode),
        }),
    ...(limits.sendWork === false && charter.sendWork === true ? { sendWork: false } : {}),
    ...(limits.connectors === undefined
      ? {}
      : { connectors: withinConnectors(connectorSetOf(charter), limits.connectors.allow) }),
    ...withinReviews(charter, limits),
    ...(limits.browserSites === undefined
      ? {}
      : {
          browserSites: withinBrowserList(
            ownList(charter.browserSites) ?? agents.browserSites,
            limits.browserSites,
            browserSiteProblem,
            lowered,
          ),
        }),
    ...(limits.browserApps === undefined
      ? {}
      : {
          browserApps: withinBrowserList(
            ownList(charter.browserApps) ?? agents.browserApps,
            limits.browserApps,
            browserAppProblem,
            trimmed,
          ),
        }),
  };
  const { overlapIgnorePaths: ignorable } = limits;
  const ignored = charter.overlapIgnorePaths ?? DEFAULT_OVERLAP_IGNORE_PATHS;
  const next: OrchestratorCharter = {
    ...charter,
    ...within,
    ...(ignorable === undefined || ignored.every((path) => ignoredBy(ignorable, path))
      ? {}
      : { overlapIgnorePaths: ignored.filter((path) => ignoredBy(ignorable, path)) }),
  };
  const narrowed = Struct.keys(next).filter((field) => !sameValue(next[field], charter[field]));
  return narrowed.length === 0 ? { charter, narrowed } : { charter: next, narrowed };
};

/**
 * `charter` with a shared project's defaults: a field still as the shared default before it was
 * (`previous`) moves to the new one, and one its owner changed stays. A default that wasn't there
 * before applies where the field is unset, or is what a new workspace starts with (`fresh`).
 */
export const withSharedDefaults = (
  charter: OrchestratorCharter,
  previous: SharedDefaults | undefined,
  defaults: SharedDefaults,
  fresh: OrchestratorCharter,
): OrchestratorCharter => {
  const moved = Struct.keys(SharedDefaults.fields).filter((field) => {
    if (defaults[field] === undefined) return false;
    const own = charter[field];
    const was = previous?.[field];
    return was === undefined
      ? own === undefined || sameValue(own, fresh[field])
      : sameValue(own, was);
  });
  return moved.length === 0
    ? charter
    : { ...charter, ...Object.fromEntries(moved.map((field) => [field, defaults[field]])) };
};

/** The keepers' standing instructions and their shared project's name, when it has any. */
export const sharedFooterOf = (
  shared: Pick<WorkspaceShared, "name" | "footer"> | undefined,
): { readonly name: string; readonly footer: string } | undefined => {
  const footer = shared?.footer?.trim() ?? "";
  return shared === undefined || footer === "" ? undefined : { name: shared.name, footer };
};

const isPolicyRepo = Schema.is(MergePolicyRepo);

/** Why `limits` can't be held as they are written, or `undefined`. */
export const sharedLimitsProblem = (limits: SharedLimits): string | undefined => {
  const listed = [
    ["connectors", limits.connectors?.allow, connectorEntryProblem],
    ["browserSites", limits.browserSites, browserSiteProblem],
    ["browserApps", limits.browserApps, browserAppProblem],
  ] as const;
  for (const [field, entries, problemOf] of listed)
    for (const entry of entries ?? []) {
      const problem = problemOf(entry);
      if (problem !== undefined) return `\`${field}\`: “${entry.trim()}”: ${problem}`;
    }
  const repos = Object.keys(limits.repoMergeReviewPolicies ?? {});
  const wrong = repos.find((repo) => !isPolicyRepo(repo));
  if (wrong !== undefined)
    return `\`repoMergeReviewPolicies\`: “${wrong}” isn't a repository's owner/repo.`;
  return new Set(repos.map(lowered)).size === repos.length
    ? undefined
    : "`repoMergeReviewPolicies` names one repository twice.";
};

const FIELDS_AS_SAID: Readonly<Record<string, string>> = {
  autonomy: "autonomy",
  workerMode: "worker mode",
  sendWork: "sending work to another server",
  connectors: "connectors",
  mergeReviewPolicy: "merge review",
  repoMergeReviewPolicies: "merge review by repository",
  browserSites: "browser sites",
  browserApps: "browser apps",
  overlapIgnorePaths: "paths ignored for overlap",
};

/** Why `charter` can't be saved in a workspace of `shared`, or `undefined` when it is within it. */
export const pastSharedLimits = (
  charter: OrchestratorCharter,
  shared: Pick<WorkspaceShared, "name" | "limits">,
): string | undefined => {
  const { narrowed } = narrowedCharter(charter, shared.limits);
  if (narrowed.length === 0) return undefined;
  const fields = narrowed.map((field) => FIELDS_AS_SAID[field] ?? field).join(", ");
  return `The shared project “${shared.name}” limits this workspace, and the change goes past it (${fields}). Choose something within the limit, or ask whoever keeps the shared project to change it.`;
};
