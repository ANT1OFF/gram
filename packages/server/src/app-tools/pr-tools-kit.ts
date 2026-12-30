import { afterAll, expect } from "@effect/vitest";
import {
  MAX_RUN_WATCHES,
  mergeFreezeHolds,
  type MergeFreeze,
  type PrStatus,
  type ProjectId,
} from "@gram/contracts";
import { Pr, Proc } from "@gram/git";
import { captureLogs } from "@gram/agents/testing/logs";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { gitPlatformTest } from "../git/platform.ts";
import { MergeFreezes, MergeFreezesNone } from "../git/merge-freezes.ts";
import { MergeWhenReadyLive } from "../git/merge-when-ready.ts";
import { GitStatePublisherLive } from "../git/publisher.ts";
import { RunMonitorLive } from "../git/run-monitor.ts";
import { removeDir, run, tempDir } from "../git/test-repo.ts";
import { worldRepo } from "../git/test-template.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import type { FakeAgentControlShape } from "../runtime/fake-agent.ts";
import { makeRuntimeTestLayer, RuntimeTestLayer, TEST_CONFIG } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import {
  atAutonomy,
  completeTurn,
  openOrchestrator,
  publishGit,
  spawn,
  waitReal,
  type World,
} from "../orchestration/test-harness.ts";
import { Orchestration } from "../orchestration/service.ts";
import { PrAppToolsLive } from "./pr-tools.ts";
import { AppToolRegistry } from "./registry.ts";

export const current: {
  badge: PrStatus | undefined;
  fresh?: (() => PrStatus | undefined) | undefined;
} = {
  badge: undefined,
};
export const ghCalls: Array<ReadonlyArray<string>> = [];
/** The directory each of `ghCalls` ran in. */
export const ghDirs: Array<string> = [];
/** The `GH_TOKEN` each of `ghCalls` carried. */
export const ghTokens: Array<string | undefined> = [];
export type GhReply = {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
};
export const ok: GhReply = { status: 0, stdout: "", stderr: "" };
/** What the fake `gh` answers a call with; every call succeeds with no output unless a test says. */
export const gh: { answer: (args: ReadonlyArray<string>) => GhReply } = { answer: () => ok };

export const badge = (overrides: Partial<PrStatus> = {}): PrStatus => ({
  number: 7,
  state: "OPEN",
  url: "https://github.com/acme/web/pull/7",
  title: "t",
  isDraft: false,
  checks: "pending",
  headMatches: true,
  aheadOfPr: false,
  baseRef: "main",
  ...overrides,
});

const MockPr = Layer.succeed(Pr, {
  status: (_cwd, _bound, _checkout, options?: { fresh?: boolean | undefined }) =>
    Effect.sync(() =>
      options?.fresh === true && current.fresh !== undefined ? current.fresh() : current.badge,
    ),
  checks: () => Effect.succeed([]),
  prime: () => Effect.void,
  seenChecks: () => Effect.succeed(undefined),
  detail: () => Effect.succeed({ available: true }),
});

const FakeGh = Layer.succeed(Proc, {
  run: (bin, args, { cwd, env }) =>
    Effect.sync(() => {
      if (bin === "git") {
        const out = spawnSync(bin, args, { cwd, encoding: "utf8" });
        return {
          status: out.status ?? 1,
          stdout: out.stdout,
          stderr: out.stderr,
          truncated: false,
        };
      }
      ghCalls.push([bin, ...args]);
      ghDirs.push(cwd);
      ghTokens.push(env?.["GH_TOKEN"]);
      const answer = gh.answer(args);
      if (answer === ok && args[0] === "api" && args[1] === "graphql") {
        const owner = args.find((arg) => arg.startsWith("owner="))?.slice(6);
        const name = args.find((arg) => arg.startsWith("name="))?.slice(5);
        const pullRequest = {
          isCrossRepository: false,
          headRepository: { nameWithOwner: `${owner}/${name}` },
          author: { __typename: "User", login: "gram-test" },
        };
        const data = { viewer: { login: "gram-test" }, repository: { pullRequest } };
        return { status: 0, stdout: JSON.stringify({ data }), stderr: "", truncated: false };
      }
      if (
        answer === ok &&
        args[0] === "pr" &&
        args[1] === "view" &&
        args.some((arg) => arg.includes("baseRefName,headRepository"))
      ) {
        const shown = current.badge;
        const repo = args[args.indexOf("--repo") + 1] ?? "acme/web";
        return {
          status: 0,
          stdout: JSON.stringify({
            number: Number(args[2]),
            url: `https://github.com/${repo}/pull/${args[2]}`,
            title: shown?.title ?? "t",
            headRefName: shown?.headRef ?? "feature",
            isCrossRepository: false,
            state: shown?.state ?? "OPEN",
            headRefOid: shown?.headRefOid ?? "h1",
            baseRefName: shown?.baseRef ?? "main",
          }),
          stderr: "",
          truncated: false,
        };
      }
      return { ...answer, truncated: false };
    }),
});

const quietLogs = captureLogs({ printWarnings: true }).layer;

/** A merge freeze the PR tools see, when a test sets one; none otherwise. */
export const standingFreeze: { current: MergeFreeze | undefined } = { current: undefined };

const StubFreezes = Layer.succeed(MergeFreezes, {
  freeze: () => Effect.die("not in these tests"),
  lift: () => Effect.die("not in these tests"),
  active: (repo, branch) =>
    Effect.sync(() => {
      const freeze = standingFreeze.current;
      return freeze !== undefined &&
        freeze.repo === repo &&
        (branch === undefined || freeze.branch === branch)
        ? freeze
        : undefined;
    }),
  holding: (repo, branch, number, workspaceId) =>
    Effect.sync(() => {
      const freeze = standingFreeze.current;
      return freeze !== undefined &&
        freeze.repo === repo &&
        (branch === undefined || freeze.branch === branch) &&
        mergeFreezeHolds(freeze, number, workspaceId)
        ? freeze
        : undefined;
    }),
  list: Effect.sync(() => (standingFreeze.current === undefined ? [] : [standingFreeze.current])),
  forget: () => Effect.void,
  fence: (_repo, effect) => effect,
  changes: Stream.empty,
});

export const TestLayer = PrAppToolsLive.pipe(
  Layer.provide(StubFreezes),
  Layer.provide(FakeGh),
  Layer.provideMerge(GitStatePublisherLive),
  Layer.provideMerge(RuntimeTestLayer),
  Layer.provideMerge(gitPlatformTest({ pr: MockPr })),
  Layer.provideMerge(quietLogs),
);

/** As `TestLayer`, on a deployment that can't merge (`GRAM_MERGE_UNAVAILABLE`). */
export const NoMergeTestLayer = PrAppToolsLive.pipe(
  Layer.provide(StubFreezes),
  Layer.provide(FakeGh),
  Layer.provideMerge(GitStatePublisherLive),
  Layer.provideMerge(
    makeRuntimeTestLayer(undefined, undefined, {
      ...TEST_CONFIG,
      mergeUnavailable: "its GitHub route refuses merges",
    }),
  ),
  Layer.provideMerge(gitPlatformTest({ pr: MockPr })),
  Layer.provideMerge(quietLogs),
);

/** A `gh pr merge` call on acme/web. */
export const mergeCall = (number: string, ...rest: Array<string>) => [
  "gh",
  "pr",
  "merge",
  number,
  ...rest,
  "--repo",
  "acme/web",
];
/** A `gh pr view` of one field of acme/web#7. */
export const viewCall = (field: string) => [
  "gh",
  "pr",
  "view",
  "7",
  "--json",
  field,
  "--jq",
  `.${field}`,
  "--repo",
  "acme/web",
];
/** A gh call's command, `pr merge` or `pr view`. */
export const command = (args: ReadonlyArray<string>) => args.slice(0, 2).join(" ");

const dirs: Array<string> = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

/** A thread in a temp repo, with its tools as the in-process host and the HTTP transport see them. */
export const liveThread = Effect.gen(function* () {
  const dir = tempDir();
  dirs.push(dir);
  const repo = worldRepo(dir);
  const runtimes = yield* ThreadRuntimes;
  const registry = yield* AppToolRegistry;
  const store = yield* ThreadStore;
  yield* store.updateSettings((settings) => ({
    ...settings,
    reviewBots: [
      {
        loginPattern: "example-code-review[bot]",
        rereviewCommand: "/agent review",
        canApprove: true,
      },
    ],
  }));
  const thread = yield* runtimes.create({
    projectRoot: repo,
    checkout: { kind: "main", path: repo },
  });
  yield* Effect.addFinalizer(() => runtimes.close(thread.id).pipe(Effect.ignore));
  const pick = (gated: boolean, name: string) => {
    const tools = gated ? registry.forTransport(thread.id) : registry.forThread(thread.id);
    const tool = tools.find((t) => t.descriptor.name === name);
    if (tool === undefined) throw new Error(`no app tool ${name}`);
    return tool;
  };
  return {
    thread,
    hosted: (name: string) => pick(false, name),
    transport: (name: string) => pick(true, name),
  };
});

export const RunTestLayer = PrAppToolsLive.pipe(
  Layer.provide(MergeFreezesNone),
  Layer.provideMerge(RunMonitorLive),
  Layer.provide(FakeGh),
  Layer.provideMerge(GitStatePublisherLive),
  Layer.provideMerge(RuntimeTestLayer),
  Layer.provideMerge(
    gitPlatformTest({ pr: MockPr, config: { runPollInterval: Duration.hours(1) } }),
  ),
  Layer.provideMerge(quietLogs),
);

/** The monitor's own reads of the thread store, through `CountedStore`. */
export const monitorReads = { lists: 0, gets: 0 };
const CountedStore = Layer.effect(
  ThreadStore,
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return ThreadStore.of({
      ...store,
      listThreads: Effect.suspend(() => {
        monitorReads.lists++;
        return store.listThreads;
      }),
      getThread: (id) =>
        Effect.suspend(() => {
          monitorReads.gets++;
          return store.getThread(id);
        }),
    });
  }),
);

/** The monitor with its own loop running every 20 ms, and its store reads counted. */
export const RunLoopTestLayer = PrAppToolsLive.pipe(
  Layer.provide(MergeFreezesNone),
  Layer.provideMerge(RunMonitorLive.pipe(Layer.provide(CountedStore))),
  Layer.provide(FakeGh),
  Layer.provideMerge(GitStatePublisherLive),
  Layer.provideMerge(RuntimeTestLayer),
  Layer.provideMerge(
    gitPlatformTest({ pr: MockPr, config: { runPollInterval: Duration.millis(20) } }),
  ),
  Layer.provideMerge(quietLogs),
);

/** The `gh api` lookups of run `id` itself, not its jobs. */
export const viewsOf = (id: number) =>
  ghCalls.filter((call) => call[1] === "api" && call[2]?.endsWith(`/actions/runs/${id}`)).length;

/** The texts the fake agent was sent on `threadId`'s sessions. */
export const sentTo = (fake: FakeAgentControlShape, threadId: string) =>
  fake.sessions
    .filter((session) => session.options.threadId === threadId)
    .flatMap((session) => session.sent.map((input) => input.text));

/** The REST API's JSON for run `id`. */
export const runJson = (id: number, status: string, conclusion: string | null = null) => ({
  id,
  status,
  conclusion,
  name: "release",
  display_title: "v0.8.0-rc.1",
  html_url: `https://github.com/acme/web/actions/runs/${id}`,
  head_branch: "main",
});

/** A full set of watches on acme/web, numbered from `from`. */
export const watches = (from: number) =>
  Array.from({ length: MAX_RUN_WATCHES }, (_, i) => ({
    repo: "acme/web",
    runId: from + i,
    since: 1,
  }));

export const MergeTestLayer = PrAppToolsLive.pipe(
  Layer.provideMerge(MergeWhenReadyLive),
  Layer.provideMerge(MergeFreezesNone),
  Layer.provide(FakeGh),
  Layer.provideMerge(GitStatePublisherLive),
  Layer.provideMerge(RuntimeTestLayer),
  Layer.provideMerge(gitPlatformTest({ pr: MockPr })),
  Layer.provideMerge(quietLogs),
);

/** A badge the bot approved on its head, green and clean: ready to merge. */
export const ready = (overrides: Partial<PrStatus> = {}) =>
  badge({
    checks: "passing",
    mergeState: "CLEAN",
    headRefOid: "h1",
    review: {
      bots: ["example-code-review"],
      reviewedHead: true,
      roundInFlight: false,
      verdictOnHead: "approved",
      verdictOnHeadBy: "example-code-review",
      threads: { unresolved: 0, blockers: 0, suggestions: 0, outdatedUnresolved: 0 },
    },
    ...overrides,
  });

/** The armed worker's PR while waiting for checks, or approved and ready. */
export const armedWorkerBadge = (approved: boolean) =>
  ready({
    number: 12,
    url: "https://github.com/acme/app/pull/12",
    ...(approved ? {} : { checks: "pending" }),
  });

/**
 * A per-call card at Publish approves a recovery PR whose historical branch the worker never
 * held. Full can then reuse that exact approval; it no longer raises ownership cards itself.
 */
export const approvedRecovery = (world: World, method: "squash" | "rebase" = "squash") =>
  Effect.gen(function* () {
    const historical = join(world.dir, "historical");
    const added = spawnSync(
      "git",
      ["-C", world.repo, "worktree", "add", "-q", "-b", "codex/historical-user-branch", historical],
      { encoding: "utf8" },
    );
    expect(added.status, added.stderr).toBe(0);
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const registry = yield* AppToolRegistry;
    const root = yield* openOrchestrator(world);
    const worker = yield* spawn(root.session, { feature: "recovery-integration" });
    yield* completeTurn(worker.session);
    yield* store.updateWorkspace(root.workspaceId, (state) => ({
      ...state,
      charter: { ...state.charter, mergeReviewPolicy: "bot" },
    }));
    yield* store.updateSettings((settings) => ({
      ...settings,
      reviewBots: [
        {
          loginPattern: "example-code-review[bot]",
          rereviewCommand: "/agent review",
          canApprove: true,
        },
      ],
    }));
    world.prHeads.set(12, {
      headRefName: "codex/historical-user-branch",
      author: { login: "collaborator" },
    });
    yield* registry
      .forThread(worker.thread.id, "worker")
      .find((t) => t.descriptor.name === "pr_bind")!
      .run({ repo: "acme/app", number: 12 });
    yield* publishGit(world, worker.thread, { pr: armedWorkerBadge(false) });
    const merge = registry
      .forTransport(root.thread.id, "orchestrator")
      .find((t) => t.descriptor.name === "merge_when_ready")!;
    const input = { threadId: worker.thread.id, method, hold: "independent review" };
    expect(yield* merge.delegatedAtFullAutonomy!(input)).toBe(false);
    const call = yield* Effect.forkScoped(merge.run(input));
    const card = yield* waitReal(
      "recovery merge approval",
      store.listRequests(root.thread.id).pipe(Effect.map((all) => all[0])),
    );
    expect(card).toMatchObject({ displayName: "merge_when_ready", scopes: ["once"] });
    yield* runtimes.respond(root.thread.id, card.id, {
      kind: "approval",
      decision: "allow",
      scope: "once",
    });
    yield* Fiber.join(call);
    yield* atAutonomy(root.thread, "full", { mergeReviewPolicy: "bot" });
    return {
      root,
      worker,
      merge,
      input: { threadId: worker.thread.id, release: true },
    };
  });

/** A workspace project for another repository (acme/other), in a folder of its own. */
export const otherRepoProject = (world: World) =>
  Effect.gen(function* () {
    const root = `${world.dir}/other-repo`;
    run(world.dir, "init", "-q", "-b", "main", root);
    run(root, "remote", "add", "origin", "https://github.com/acme/other.git");
    return yield* (yield* ThreadStore).ensureProject({ root, name: "other" });
  });

export const otherRecoveryRoot = (projectId: ProjectId) =>
  Effect.gen(function* () {
    const orchestration = yield* Orchestration;
    const state = yield* orchestration.saveWorkspace({
      name: "Other recovery workspace",
      projectIds: [projectId],
      homeProjectId: projectId,
    });
    const thread = yield* orchestration.open({ workspaceId: state.workspace.id });
    return { thread, workspaceId: state.workspace.id };
  });
