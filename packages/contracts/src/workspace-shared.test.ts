import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { AgentKind } from "./agent-kind.ts";
import cases from "./workspace-shared.cases.json" with { type: "json" };
import {
  newWorkspaceCharter,
  OrchestratorCharter,
  SharedDefaults,
  SharedLimits,
  type WorkerModel,
} from "./workspaces.ts";
import {
  DEFAULT_OVERLAP_IGNORE_PATHS,
  narrowedCharter,
  pastSharedLimits,
  sharedLimitsProblem,
  withSharedDefaults,
} from "./workspace-shared.ts";

const base: OrchestratorCharter = { maxConcurrentWorkers: 4 };

/** What `limits` makes of `own`, and whether it is the same charter, untouched. */
const held = (own: Partial<OrchestratorCharter>, limits: SharedLimits) => {
  const { charter, narrowed } = narrowedCharter({ ...base, ...own }, limits);
  // What a limit leaves is always within it.
  expect(narrowedCharter(charter, limits).narrowed).toEqual([]);
  const { maxConcurrentWorkers: _workers, ...rest } = charter;
  return { ...rest, narrowed };
};

describe("narrowedCharter", () => {
  it.each<[string, Partial<OrchestratorCharter>, SharedLimits, Partial<OrchestratorCharter>]>([
    ["autonomy", { autonomy: "full" }, { autonomy: "publish" }, { autonomy: "publish" }],
    ["an autonomy never written down", {}, { autonomy: "supervised" }, { autonomy: "supervised" }],
    ["worker mode", { workerMode: "auto" }, { workerMode: "default" }, { workerMode: "default" }],
    [
      "a mode nothing asks in",
      { workerMode: "dontAsk" },
      { workerMode: "auto" },
      { workerMode: "auto" },
    ],
    ["a worker mode left to settings", {}, { workerMode: "auto" }, { workerMode: "auto" }],
    ["sending work", { sendWork: true }, { sendWork: false }, { sendWork: false }],
    [
      "every connector",
      {},
      { connectors: { allow: ["linear"] } },
      { connectors: { allow: ["linear"] } },
    ],
    [
      "connectors to what both let through",
      { connectors: { allow: ["linear", "slack"] } },
      { connectors: { allow: ["linear", "github"] } },
      { connectors: { allow: ["linear"] } },
    ],
    [
      "a denied connector stays denied",
      { connectors: { deny: ["linear", "https://a.example.com/mcp"] } },
      { connectors: { allow: ["linear", "slack", "https://*.example.com/mcp"] } },
      { connectors: { allow: ["slack"] } },
    ],
    [
      "merge review",
      { mergeReviewPolicy: "solo" },
      { mergeReviewPolicy: "automatic" },
      { mergeReviewPolicy: "automatic" },
    ],
    [
      "a repository's own looser review",
      { repoMergeReviewPolicies: [{ repo: "Acme/api", policy: "solo" }] },
      { mergeReviewPolicy: "automatic", repoMergeReviewPolicies: { "acme/API": "bot" } },
      { repoMergeReviewPolicies: [{ repo: "Acme/api", policy: "bot" }] },
    ],
    [
      "a repository the charter doesn't name",
      { mergeReviewPolicy: "solo" },
      { repoMergeReviewPolicies: { "acme/api": "automatic" } },
      {
        mergeReviewPolicy: "solo",
        repoMergeReviewPolicies: [{ repo: "acme/api", policy: "automatic" }],
      },
    ],
    [
      "sites in common",
      { browserSites: ["GitHub.com", "evil.example"] },
      { browserSites: ["github.com", "docs.example"] },
      { browserSites: ["github.com"] },
    ],
    [
      "sites with none in common to none at all, never to one its owner didn't allow",
      { browserSites: ["evil.example"] },
      { browserSites: ["github.com"] },
      { browserSites: ["none.invalid"] },
    ],
    [
      "an empty app list",
      { browserApps: [] },
      { browserApps: ["com.apple.Safari"] },
      { browserApps: ["com.apple.Safari"] },
    ],
    [
      "ignored paths",
      { overlapIgnorePaths: ["bun.lock", "docs/index.md"] },
      { overlapIgnorePaths: ["bun.lock"] },
      { overlapIgnorePaths: ["bun.lock"] },
    ],
    [
      "the lockfiles ignored by default",
      {},
      { overlapIgnorePaths: ["bun.lock"] },
      { overlapIgnorePaths: ["bun.lock"] },
    ],
  ])("narrows %s", (_what, own, limits, expected) => {
    const { narrowed, ...charter } = held(own, limits);
    expect(charter).toEqual(expected);
    expect(narrowed).toHaveLength(1);
  });

  it("leaves a charter already within its limits as it is", () => {
    const own: OrchestratorCharter = {
      ...base,
      autonomy: "supervised",
      workerMode: "plan",
      connectors: { allow: ["https://a.example.com/mcp"] },
      browserSites: ["GitHub.com"],
      overlapIgnorePaths: [],
      repoMergeReviewPolicies: [{ repo: "acme/api", policy: "bot" }],
    };
    const limits: SharedLimits = {
      autonomy: "publish",
      workerMode: "auto",
      sendWork: false,
      connectors: { allow: ["https://*.example.com/mcp"] },
      mergeReviewPolicy: "automatic",
      browserSites: ["github.com", "docs.example"],
      overlapIgnorePaths: ["bun.lock"],
    };
    const { charter, narrowed } = narrowedCharter(own, limits);
    expect(charter).toBe(own);
    expect(narrowed).toEqual([]);
    expect(pastSharedLimits(own, { name: "Payments", limits })).toBeUndefined();
    expect(pastSharedLimits({ ...own, autonomy: "full" }, { name: "Payments", limits })).toContain(
      "“Payments” limits this workspace, and the change goes past it (autonomy)",
    );
  });

  it("limits nothing it doesn't name", () => {
    expect(held({ autonomy: "full", mergeReviewPolicy: "solo" }, {})).toEqual({
      autonomy: "full",
      mergeReviewPolicy: "solo",
      narrowed: [],
    });
  });
});

const roster = (model: string): ReadonlyArray<WorkerModel> => [{ agent: "claude", model }];

describe("withSharedDefaults", () => {
  const fresh = newWorkspaceCharter({ workerModels: roster("sonnet") });

  it("applies at first where a field is as a new workspace has it, and keeps a choice", () => {
    const own = { ...fresh, watchDefaultBranch: false };
    const next = withSharedDefaults(
      own,
      undefined,
      { workerModels: roster("opus"), watchDefaultBranch: true, idleAutoCompact: false },
      fresh,
    );
    expect(next).toEqual({ ...own, workerModels: roster("opus"), idleAutoCompact: false });
  });

  it("moves a field still at the old default, and leaves one its owner changed", () => {
    const previous = { workerModels: roster("opus"), routeAtLimit: true };
    const defaults = { workerModels: roster("haiku"), routeAtLimit: false };
    const follows = { ...fresh, ...previous };
    expect(withSharedDefaults(follows, previous, defaults, fresh)).toEqual({
      ...follows,
      ...defaults,
    });
    const chosen = { ...follows, workerModels: fresh.workerModels! };
    expect(withSharedDefaults(chosen, previous, defaults, fresh).workerModels).toEqual(
      fresh.workerModels,
    );
  });
});

/** What an embedding app that says beforehand what would narrow is held to as well. */
describe("the cases an embedding app shares", () => {
  const limitsOf = Schema.decodeUnknownSync(SharedLimits);
  const charterOf = Schema.decodeUnknownSync(OrchestratorCharter);

  it.each(cases.narrowed)("narrows as they say: $what", ({ charter, limits, narrowed }) => {
    const own = charterOf({ ...base, ...charter });
    expect(narrowedCharter(own, limitsOf(limits)).narrowed).toEqual(narrowed);
  });

  it("takes the worker models they do, and ignores the same files by default", () => {
    const decode = Schema.decodeUnknownOption(SharedDefaults, { onExcessProperty: "error" });
    for (const { model, taken } of cases.workerModels)
      expect([model, decode({ workerModels: [model] })._tag]).toEqual([
        model,
        taken ? "Some" : "None",
      ]);
    expect(AgentKind.literals).toEqual(cases.agents);
    expect(DEFAULT_OVERLAP_IGNORE_PATHS).toEqual(cases.ignoredByDefault);
  });
});

describe("sharedLimitsProblem", () => {
  it("refuses an entry the charter wouldn't keep", () => {
    expect(sharedLimitsProblem({ connectors: { allow: ["linear"] } })).toBeUndefined();
    expect(
      sharedLimitsProblem({ connectors: { allow: ["https://user:pw@example.com"] } }),
    ).toContain("`connectors`");
    expect(sharedLimitsProblem({ browserSites: ["https://github.com/x"] })).toContain(
      "`browserSites`",
    );
    expect(sharedLimitsProblem({ repoMergeReviewPolicies: { nowhere: "bot" } })).toContain(
      "isn't a repository",
    );
    expect(
      sharedLimitsProblem({ repoMergeReviewPolicies: { "acme/api": "bot", "Acme/api": "solo" } }),
    ).toContain("twice");
  });
});
