import { Conversations } from "../embedding/conversations.ts";
import { EventSink, type EventSinkShape } from "../embedding/event-sink.ts";
import {
  DEFAULT_CHARTER,
  repoFromPrUrl,
  type Autonomy,
  type GitState,
  type HostId,
  HostUnavailable,
  type OrchestratorCharter,
  type PrStatus,
  type ServerEvent,
  type Thread,
  type ThreadId,
  type VersionTarget,
  type WorkspaceId,
  type WorkspaceState,
  type WorkerReportVerify,
} from "@gram/contracts";
import type { HostRepoIdentity } from "@gram/contracts/host";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ServerWork } from "../host/ownership.ts";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { copyFileSync } from "node:fs";
import * as nodePath from "node:path";
import { Pr, ProcLive, ProcSpawnError, samePath } from "@gram/git";
import { OrchestrationAppToolsLive } from "../app-tools/orchestration-tools.ts";
import { PrAppToolsLive } from "../app-tools/pr-tools.ts";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ServerConfig, type ServerConfigShape } from "../config.ts";
import { EventHub, type OwnEvent } from "../events/event-hub.ts";
import { GitCheckoutLive } from "../git/checkout.ts";
import {
  LocalCheckRunner,
  LocalChecksLive,
  type LocalCheckRunnerShape,
} from "../git/local-checks.ts";
import { MergeWhenReadyLive } from "../git/merge-when-ready.ts";
import { gitPlatformTest } from "../git/platform.ts";
import {
  GitStatePublisher,
  GitStatePublisherLive,
  type GitStateObserver,
  type PrWatch,
} from "../git/publisher.ts";
import { makeRepo, removeDir, run, tempDir } from "../git/test-repo.ts";
import { seedWorldDatabase } from "../persistence/test-database.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import type { SqlClient } from "../platform/unstable.ts";
import { FakeAgentAdapter, FakeAgentControl, type FakeSession } from "../runtime/fake-agent.ts";
import { TurnHooks } from "../runtime/hooks.ts";
import { makeRuntimeTestLayer, TEST_CONFIG } from "../runtime/test-harness.ts";
import { UsageLimitReadings } from "../usage/limit-readings.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import type { AgentHosts } from "../runtime/agent-hosts.ts";
import { NO_SENT_WORK, SentWorkPort, type SentWorkPortShape } from "../embedding/sent-work-port.ts";
import { OrchestrationMemory } from "./memory.ts";
import { SentWorkersLive } from "./sent-workers.ts";
import { decodeOutbox } from "./outbox.ts";
import { wrapUpText } from "./early-stop.ts";
import { Orchestration, OrchestrationLive } from "./service.ts";
import type { EventLook, EventLookContext } from "../routines/events.ts";
import { RoutinesLive } from "../routines/routines.ts";
import { RoutineAppToolsLive } from "../routines/tools.ts";
import { ComposerPresence } from "../runtime/composer-presence.ts";
import { cloneIdentityOf } from "../host/repos.ts";
import { MachineOwnersForTests, type WorkerHost, WorkerHosts } from "../host/worker-host.ts";
import { OrchestratorAppToolsLive } from "./tools.ts";
import { TranscriptSearchAppToolsLive } from "./transcript-search-tool.ts";
import { PlaybookAppToolsLive } from "../playbooks/tools.ts";
import { PrDependenciesLive } from "../wakes/pr-dependencies.ts";
import { WaitPrsLive } from "../wakes/wait-prs.ts";
import { ThreadWakesLive } from "../wakes/thread-wakes.ts";
import { CutAtBootRecord } from "../runtime/cut-at-boot.ts";
import { OutwardTurns } from "../runtime/outward-turns.ts";
import { ContinuationBudget } from "../runtime/continuation-budget.ts";
import type { CiState } from "../wakes/ci-stuck.ts";
import type { DiskSpace } from "../wakes/machine.ts";
import { wakeConditionsLayer } from "../wakes/condition-sources.ts";
import type { UpstreamRelease } from "../wakes/upstream-releases.ts";
import { setImmediate as nextTurn, setTimeout as sleep } from "node:timers/promises";
import { recordingPreWake } from "./test-pre-wake.ts";
import { fakeGh } from "./test-gh.ts";
import { worldRepo } from "../git/test-template.ts";
import { type RuntimeHooks, runtimesOf } from "./test-runtimes.ts";
import { countedProc, ghOf, gitActivity, relayedGit } from "./test-git.ts";
import {
  fakeAutoMerges,
  fakeBranchHeads,
  fakeCiJobs,
  fakeInstalled,
  fakeMachine,
  fakeReleases,
  fakeRoutineEvents,
  fakeVerifyStatus,
} from "./world-fakes.ts";

export { autoMergeHead } from "./world-fakes.ts";

/** What outlives a layer: the temp dir with the repo, the database and the memory, and the fake git states. */
export interface World extends RuntimeHooks {
  checkouts?: typeof GitCheckoutLive;
  /** `gh` is the real one and nothing about GitHub is faked: the test runs a relay for it. */
  relayed?: boolean;
  readonly dir: string;
  readonly repo: string;
  readonly states: Map<string, GitState>;
  /** Each checkout path the service asked the publisher to look up again, in order. */
  readonly refreshed: Array<string>;
  /** A checkout on a different branch from its bound PR, while the bound badge remains available. */
  readonly branchPrs: Map<string, PrStatus>;
  observers: Array<GitStateObserver>;
  /** Every `gh` call the PR tools made, which here reach no GitHub. */
  readonly ghCalls: Array<ReadonlyArray<string>>;
  /** The folder each of `ghCalls` ran in. */
  readonly ghDirs: Array<string>;
  /** The `GH_TOKEN` each of `ghCalls` carried: a thread's handle behind a relay (`ghThreadEnv`). */
  readonly ghTokens: Array<string | undefined>;
  /** What `gh pr list --head` finds open, by head branch, in whichever repo it is asked about. */
  readonly openPrs: Map<string, number>;
  /** The desktop app work is sent to a server through (`send_worker`); none when unset. */
  sentWork?: SentWorkPortShape | undefined;
  /** The origin URL every checkout's git reports to the PR tools; acme/app on GitHub when unset. */
  origin?: string | undefined;
  /** The host `gh pr view` puts in a PR's URL; `github.com` when unset. */
  createdPrAt?: string;
  prHost?: string | undefined;
  /** The login `gh api user` answers; `TEST_GH_LOGIN` when unset, and none when `null`. */
  ghLogin?: string | null | undefined;
  /** What `gh pr view` says of a PR by number, in whichever repo it is asked about; unknown fails. */
  readonly prHeads: Map<
    number,
    {
      readonly headRefName: string;
      readonly fork?: boolean;
      /** Who opened it, a `User` unless `type` says: the workspace's own login when unset. */
      readonly author?: { readonly login: string; readonly type?: "User" | "Bot" | "Mannequin" };
      readonly state?: string;
      readonly headRefOid?: string;
      readonly baseRef?: string;
    }
  >;
  /**
   * While set, every `stateFor` waits on it: a git state the service handles then holds its signal
   * fiber, so what is offered meanwhile queues behind it.
   */
  stall: Effect.Effect<void> | undefined;
  /** What the server tells its event sink; absent, it has none. */
  eventSink?: EventSinkShape | undefined;
  /** Runs before each event the server publishes, for a test to hold one. */
  onPublish?: ((event: ServerEvent) => Effect.Effect<void>) | undefined;
  /** As `onPublish`, for what only the server's own consumers hear. */
  onPublishOwn?: ((event: OwnEvent) => Effect.Effect<void>) | undefined;
  /**
   * What GitHub says of a PR some thread waits on, by `owner/repo#N` lower-cased: `lookupPr` and
   * `watchedBadge` answer from it, and `watchedPr` publishes a new one to the observers.
   */
  readonly prBadges: Map<string, PrStatus>;
  /** Fresh provider reads at merge launch, separate from the published badge. */
  readonly freshPrReads: Array<string>;
  /** Test-only provider barriers for launch races, after the corresponding result was read. */
  prHeadRead?: Effect.Effect<void> | undefined;
  freshPrRead?: Effect.Effect<void> | undefined;
  /** A test-only barrier as `gh pr merge` starts, before it is recorded or answers. */
  mergeLaunch?: Effect.Effect<void> | undefined;
  /** A `gh pr merge` that succeeds leaves the PR open, as a merge queue does. */
  mergeQueued?: boolean | undefined;
  /** What each owner of `watchPrs` last asked the sweeps to look up. */
  readonly prWatches: Map<string, ReadonlyArray<PrWatch>>;
  /**
   * Set before the server is built to give it Gram's own local checks, run by this instead of
   * `bun run check:ci`. Absent, the server has none and solo merges wait for CI.
   */
  localCheckRunner?: LocalCheckRunnerShape["run"] | undefined;
  /** What Gram recorded of a worker's required verify drivers; none unless a test sets it. */
  verifyRequired?: WorkerReportVerify | undefined;
  /**
   * What GitHub says of branches, by `owner/repo#branch` lower-cased in the repo: a head, `null` for
   * no such branch; absent, it can't be read. `defaultBranches` by `owner/repo` lower-cased.
   */
  readonly branchHeads: Map<string, string | null>;
  readonly defaultBranches: Map<string, string>;
  /**
   * What GitHub says of CI, by `owner/repo#N` for a PR or `owner/repo@id` for a run, lower-cased in
   * the repo: `null` for no such run; absent, it can't be read.
   */
  readonly ciStates: Map<string, CiState | null>;
  /** The Actions runs GitHub lists on a head sha, for `gh api …/actions/runs`; none when absent. */
  readonly headRuns: Map<
    string,
    Array<{
      readonly id: number;
      readonly workflow_id: number;
      readonly name: string;
      status: string;
      conclusion: string | null;
      readonly head_sha?: string;
      readonly head_branch?: string | null;
      readonly event?: string;
      readonly head_repository?: { readonly full_name: string } | null;
    }>
  >;
  /**
   * This machine's load averages (absent: it keeps none) and its volumes' space by path, `*` for
   * any path not named.
   */
  machineLoad: readonly [number, number, number] | undefined;
  readonly diskSpace: Map<string, DiskSpace>;
  /** Each checkout's origin as `owner/repo`, by folder; a folder without one has none. */
  readonly originRepos: Map<string, string>;
  /** gh can neither read nor turn off a PR's auto-merge. */
  autoMergeStuck?: boolean;
  /** GitHub auto-merges armed, by `owner/repo#N` lower-cased in the repo, and the head pinned. */
  readonly autoMerges: Map<
    string,
    {
      readonly base: string;
      readonly method: "squash" | "merge" | "rebase";
      readonly head?: string;
    }
  >;
  /**
   * Those PRs' heads on GitHub, by the same key; absent: `autoMergeHead(N)`. A push during a
   * freeze sets one, and `enable` refuses an auto-merge pinned to another head, as GitHub does.
   */
  readonly autoMergePrHeads: Map<string, string>;
  /** What a freeze did to them, in order: `disable acme/app#7`, `enable acme/app#7 squash`. */
  readonly autoMergeCalls: Array<string>;
  /**
   * Runs before a PR's auto-merge is turned off, for a test to hold the freeze there, or to fail
   * the call with what GitHub answered (a string).
   */
  autoMergeDisableGate?: ((number: number) => Effect.Effect<void | string>) | undefined;
  /** Runs once a PR's head has been read for an auto-merge, for a test to hold the read there. */
  autoMergeHeadGate?: ((number: number) => Effect.Effect<void>) | undefined;
  /**
   * What npm or GitHub lists of a package's releases, by `npm:name` or `github:owner/repo`: the
   * releases, `null` for no such package; absent, it can't be read. Each read is in `releaseReads`.
   */
  readonly releases: Map<string, ReadonlyArray<UpstreamRelease> | null>;
  readonly releaseReads: Array<string>;
  /** The installed versions `versionChanged` reads, by target; `installedChanged` asks for a look. */
  readonly installed: Map<VersionTarget, string>;
  readonly installedChanged: PubSub.PubSub<void>;
  /**
   * What an event routine's look finds, by its event kind; absent, it can't tell. A function sees
   * the look's context. Each look is in `eventLooks`, as `<kind> <baseline>`.
   */
  readonly routineEvents: Map<
    string,
    EventLook | ((context: EventLookContext) => Effect.Effect<EventLook>)
  >;
  readonly eventLooks: Array<string>;
  /**
   * Set before the server is built: a joined machine that the PR tools and merges reach by its
   * id while `online`. Its host says what each worktree is by path (`identify`): the clone it
   * shares a repository with, its `origin` URL and its branch; one it doesn't list has none of
   * them. `identifies: false` is a host from before it could say.
   */
  /**
   * Who each machine was started for, by its id, read at each call (`host/ownership.ts`): set it
   * to place a thread on a machine someone owns.
   */
  owners?: Map<string, string> | undefined;
  machinePeople?: Map<string, string>;
  joinedMachine?:
    | {
        readonly id: HostId;
        online: boolean;
        readonly identifies?: boolean;
        readonly worktrees: Map<
          string,
          {
            readonly clone: string;
            readonly origin: string;
            readonly branch?: string;
          }
        >;
      }
    | undefined;
}

const prKey = (pr: { readonly repo: string; readonly number: number }) =>
  `${pr.repo.toLowerCase()}#${pr.number}`;

/** `badge` as GitHub's new answer about `pr`, handed to every observer as a watch's lookup would. */
export const watchedPr = (
  world: World,
  pr: { readonly repo: string; readonly number: number },
  badge: PrStatus,
) =>
  Effect.gen(function* () {
    world.prBadges.set(prKey(pr), badge);
    for (const observer of world.observers) {
      if (observer.onWatchedPr !== undefined) yield* observer.onWatchedPr(badge);
    }
  });

/** A fresh database and GitHub state. A checkpoint can reference an existing read-only checkout. */
export const worldFrom = Effect.fnUntraced(function* (checkpoint?: {
  readonly repo: string;
  readonly path: string;
}) {
  const dir = tempDir();
  yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(dir)));
  const file = nodePath.join(dir, "gram.db");
  if (checkpoint) copyFileSync(checkpoint.path, file);
  else yield* seedWorldDatabase(file);
  const world: World = {
    dir,
    repo: checkpoint?.repo ?? worldRepo(dir),
    states: new Map(),
    refreshed: [],
    branchPrs: new Map(),
    observers: [],
    ghCalls: [],
    ghDirs: [],
    ghTokens: [],
    prHeads: new Map(),
    openPrs: new Map(),
    stall: undefined,
    prBadges: new Map(),
    freshPrReads: [],
    prWatches: new Map(),
    branchHeads: new Map(),
    defaultBranches: new Map(),
    ciStates: new Map(),
    headRuns: new Map(),
    machineLoad: [1, 1, 1],
    diskSpace: new Map(),
    originRepos: new Map(),
    autoMerges: new Map(),
    autoMergePrHeads: new Map(),
    autoMergeCalls: [],
    releases: new Map(),
    releaseReads: [],
    installed: new Map(),
    installedChanged: yield* PubSub.unbounded<void>(),
    routineEvents: new Map(),
    eventLooks: [],
  };
  return world;
});

/** A temp dir holding a git repo on `main`, removed when the scope closes. */
export const makeWorld = worldFrom();

let publishedEvents = 0;
const countPublication = Effect.sync(() => void publishedEvents++);

const hubOf = (world: World) =>
  Layer.effect(
    EventHub,
    Effect.gen(function* () {
      const hub = yield* EventHub;
      return EventHub.of({
        ...hub,
        publish: (event) =>
          Effect.suspend(() => world.onPublish?.(event) ?? Effect.void).pipe(
            Effect.andThen(hub.publish(event)),
            Effect.tap(() => countPublication),
          ),
        publishOwn: (event) =>
          Effect.suspend(() => world.onPublishOwn?.(event) ?? Effect.void).pipe(
            Effect.andThen(hub.publishOwn(event)),
            Effect.tap(() => countPublication),
          ),
      });
    }),
  ).pipe(Layer.provide(EventHub.layer));

const fakePublisher = (world: World) =>
  Layer.sync(GitStatePublisher, () => {
    world.observers = [];
    return {
      stateFor: (path) =>
        Effect.suspend(() => world.stall ?? Effect.void).pipe(
          Effect.andThen(
            Effect.sync(() => {
              const state = world.states.get(path);
              const pr = world.branchPrs.get(path);
              return state === undefined || pr === undefined ? state : { ...state, pr };
            }),
          ),
        ),
      badgeFor: (thread) => Effect.sync(() => world.states.get(thread.checkout.path)?.pr),
      extraBadgesFor: (thread) =>
        Effect.sync(() => world.states.get(thread.checkout.path)?.extraPrs ?? []),
      stateForThread: (thread) => Effect.sync(() => world.states.get(thread.checkout.path)),
      reconcile: () => Effect.void,
      checksRead: () => Effect.void,
      refresh: (path) => Effect.sync(() => void world.refreshed.push(path)),
      sweep: Effect.void,
      sync: Effect.void,
      hold: () => Effect.succeed(Effect.void),
      observe: (observer) => Effect.sync(() => void world.observers.push(observer)),
      watchPrs: (owner, watches) => Effect.sync(() => void world.prWatches.set(owner, watches)),
      watchedBadge: (pr) => Effect.sync(() => world.prBadges.get(prKey(pr))),
      lookupPr: (_thread, pr) => Effect.sync(() => Option.some(world.prBadges.get(prKey(pr)))),
    };
  });

const localChecksOf = (world: World) =>
  (world.localCheckRunner === undefined
    ? Layer.empty
    : LocalChecksLive.pipe(
        Layer.provide(Layer.succeed(LocalCheckRunner, { run: world.localCheckRunner })),
        Layer.provide(ProcLive),
      )) as Layer.Layer<never, never, SqlClient.SqlClient | ServerConfig | ThreadStore>;

const conditionsOf = (world: World) =>
  wakeConditionsLayer(
    Layer.mergeAll(
      fakeBranchHeads(world),
      fakeCiJobs(world),
      fakeMachine(world),
      fakeAutoMerges(world),
      fakeGh(world),
      fakeReleases(world),
      fakeInstalled(world),
    ),
  );

const machinesOf = (world: World) =>
  Layer.effect(
    WorkerHosts,
    Effect.gen(function* () {
      const hosts = yield* WorkerHosts;
      const joined = world.joinedMachine;
      if (joined === undefined) return hosts;
      const host: WorkerHost = {
        ...hosts.local,
        id: joined.id,
        name: "testbox",
        git: {
          ...hosts.local.git,
          local: (cwd) =>
            Effect.suspend(() => {
              const there = joined.worktrees.get(cwd);
              return there === undefined
                ? Effect.fail(
                    new ProcSpawnError({ bin: "gram-host", message: `${cwd} isn't there` }),
                  )
                : Effect.succeed({
                    repo: true,
                    ...(there.branch === undefined ? {} : { branch: there.branch }),
                    worktree: true,
                    head: "h1",
                    changesToken: "",
                    changedFiles: 0,
                    behindBase: 0,
                    aheadBase: 0,
                    conflicts: false,
                  });
            }),
        },
        ...(joined.identifies === false
          ? {}
          : {
              identify: (repoRoot: string, path: string) =>
                Effect.sync((): HostRepoIdentity => {
                  const there = joined.worktrees.get(path);
                  if (there === undefined) return { ofClone: false };
                  const identity = cloneIdentityOf(there.origin);
                  return {
                    ofClone: samePath(there.clone, repoRoot),
                    ...(identity === undefined ? {} : { identity }),
                    ...(there.branch === undefined ? {} : { branch: there.branch }),
                  };
                }),
            }),
      };
      return WorkerHosts.fromHosts(hosts.local, [], (id) =>
        id === joined.id && joined.online
          ? Effect.succeed(host)
          : Effect.fail(new HostUnavailable({ hostId: id, message: "That machine is offline." })),
      );
    }),
  );

/** The server over `world`'s database file and memory root. */
export const serverLayer = (
  world: World,
  config: Partial<ServerConfigShape> = {},
  agents: Layer.Layer<AgentHosts | FakeAgentControl> = FakeAgentAdapter,
  store: Parameters<typeof ThreadStore.layerSqlite>[1] = {},
) =>
  Layer.mergeAll(
    Layer.mergeAll(OrchestrationAppToolsLive, SentWorkersLive).pipe(
      Layer.provideMerge(Layer.succeed(SentWorkPort)(world.sentWork ?? NO_SENT_WORK)),
    ),
    OrchestratorAppToolsLive.pipe(
      Layer.provideMerge(PrDependenciesLive),
      Layer.provide(fakeVerifyStatus(world)),
    ),
    TranscriptSearchAppToolsLive,
    PlaybookAppToolsLive,
    RoutineAppToolsLive,
    PrAppToolsLive.pipe(Layer.provide(ghOf(world))),
    WaitPrsLive,
  )
    .pipe(Layer.provideMerge(MergeWhenReadyLive.pipe(Layer.provide(ghOf(world)))))
    .pipe(
      Layer.provideMerge(machinesOf(world)),
      Layer.provideMerge(RoutinesLive.pipe(Layer.provide(fakeRoutineEvents(world)))),
      Layer.provideMerge(OrchestrationLive),
      Layer.provideMerge(ComposerPresence.layer),
      Layer.provideMerge(localChecksOf(world)),
      Layer.provideMerge(ThreadWakesLive),
      Layer.provideMerge(Layer.mergeAll(conditionsOf(world), recordingPreWake(world))),
      Layer.provideMerge(OrchestrationMemory.layerAt(nodePath.join(world.dir, "memory"))),
      Layer.provideMerge(world.relayed === true ? GitStatePublisherLive : fakePublisher(world)),
      Layer.provideMerge(
        Layer.mergeAll(
          AppToolRegistry.layer,
          Conversations.layer.pipe(Layer.provide(Layer.succeed(EventSink)(EventSink.off))),
        ),
      ),
      Layer.provideMerge(runtimesOf(world)),
      Layer.provideMerge(
        ThreadRuntimes.layerOnLocalHost.pipe(Layer.provideMerge(UsageLimitReadings.layer)),
      ),
      Layer.provideMerge(world.checkouts ?? GitCheckoutLive),
      Layer.provideMerge(
        Layer.merge(hubOf(world), Layer.succeed(EventSink)(world.eventSink ?? EventSink.off)),
      ),
      Layer.provideMerge(ThreadStore.layerSqlite(nodePath.join(world.dir, "gram.db"), store)),
      Layer.provideMerge(agents),
      Layer.provideMerge(
        Layer.mergeAll(
          TurnHooks.layerNoop,
          Layer.succeed(MachineOwnersForTests)({
            ownerOf: Object.assign((id: HostId) => world.owners?.get(id), {
              personOf: (id: HostId) => world.machinePeople?.get(id),
            }),
          }),
        ),
      ),
      Layer.provideMerge(
        world.relayed === true
          ? relayedGit(world)
          : gitPlatformTest({
              proc: countedProc(world),
              pr: Layer.succeed(Pr, {
                status: (cwd, bound, _checkout, options) =>
                  Effect.sync(() => {
                    if (options?.fresh === true && bound !== undefined)
                      world.freshPrReads.push(prKey(bound));
                    return (
                      (bound === undefined ? undefined : world.prBadges.get(prKey(bound))) ??
                      world.states.get(cwd)?.pr ??
                      (bound === undefined
                        ? undefined
                        : [...world.states.values()]
                            .map((state) => state.pr)
                            .find(
                              (badge) =>
                                badge?.number === bound.number &&
                                repoFromPrUrl(badge.url)?.toLowerCase() ===
                                  bound.repo.toLowerCase(),
                            ))
                    );
                  }).pipe(
                    Effect.tap(() =>
                      options?.fresh === true ? (world.freshPrRead ?? Effect.void) : Effect.void,
                    ),
                  ),
                checks: () => Effect.succeed([]),
                prime: () => Effect.void,
                seenChecks: () => Effect.succeed(undefined),
                detail: () => Effect.succeed({ available: false }),
              }),
            }),
      ),
      Layer.provideMerge(
        Layer.mergeAll(
          ServerConfig.layer({ ...TEST_CONFIG, ...config, dataDir: world.dir }),
          CutAtBootRecord.layer(world.dir),
          ContinuationBudget.layer(world.dir),
          OutwardTurns.layer(world.dir),
        ),
      ),
      Layer.orDie,
    )
    .pipe(Layer.provide(Layer.succeed(ServerWork)(true)));

export type Server = Layer.Success<ReturnType<typeof serverLayer>>;

/**
 * Boots only the thread runtimes over `world`'s database and data folder, with no orchestration
 * boot, and runs `body` there: the brief relaunch an update whose first stop was refused makes,
 * which closes the open turns and is stopped before it tells anyone of them.
 */
export const withRuntimesOnly = <A, E>(
  world: World,
  body: Effect.Effect<A, E, ThreadRuntimes | ThreadStore | Scope.Scope>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(
        makeRuntimeTestLayer(
          undefined,
          undefined,
          { ...TEST_CONFIG, dataDir: world.dir },
          FakeAgentAdapter,
          ThreadStore.layerSqlite(nodePath.join(world.dir, "gram.db")),
        ).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              CutAtBootRecord.layer(world.dir),
              ContinuationBudget.layer(world.dir),
              OutwardTurns.layer(world.dir),
            ),
          ),
        ),
      );
      return yield* body.pipe(Effect.provide(context));
    }),
  );

/**
 * Runs `body` against a server built for it and torn down after: calling it twice over one world
 * is a restart. The fake agent's sessions belong to the layer, so the second run starts with none.
 */
export const withServer = <A, E>(
  world: World,
  body: Effect.Effect<A, E, Server | Scope.Scope>,
  config: Partial<ServerConfigShape> = {},
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(serverLayer(world, config));
      return yield* body.pipe(Effect.provide(context), Effect.provideService(ServerWork, true));
    }),
  );

const realPause = (ms: number) => Effect.promise(() => sleep(ms));

/**
 * For a test that makes worktrees in more than one repo: some forty git processes, which a Windows
 * runner takes several times as long over, and the suite's thirty seconds leave too little room.
 */
export const GIT_HEAVY = { timeout: 90_000 } as const;

const REAL_WAIT_MS = 20_000;

/**
 * Lets every fiber that can run do so, so "nothing more happened" means something. The service
 * works through its signals on one fiber, which at an orchestrator's turn start and end waits on
 * real git processes, so yielding alone would look before it got there. Nor would a fixed pause
 * do: a Windows runner takes several times as long over a git process, and a test that moves the
 * clock on while the service is still in one moves it past a timer that isn't armed yet, which
 * then never fires. Wait for two rounds without git or newly published events, never fewer
 * than three rounds in total. Each round gives I/O an event loop turn. Back off only while git is
 * actually running, so idle servers never pay three fixed sleeps.
 */
export const settle = Effect.gen(function* () {
  const deadline = Date.now() + REAL_WAIT_MS;
  let quiet = 0;
  for (let round = 0; round < 3 || quiet < 2; round++) {
    if (Date.now() >= deadline) return yield* Effect.die(new Error("orchestration did not settle"));
    const started = gitActivity.started;
    const events = publishedEvents;
    for (let i = 0; i < 50; i++) yield* Effect.yieldNow;
    yield* gitActivity.running === 0 ? Effect.promise(() => nextTurn()) : realPause(15);
    quiet =
      gitActivity.running === 0 && gitActivity.started === started && publishedEvents === events
        ? quiet + 1
        : 0;
  }
});

/**
 * Polls on real time, since the service may be waiting on a git process; the test clock doesn't
 * move meanwhile. Bounded by the time it has taken rather than by how often it has looked, which
 * on a slow machine comes to the same number of looks in far less of the work done.
 */
export const waitReal = <A, E, R>(
  label: string,
  check: Effect.Effect<A | undefined | false, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const deadline = Date.now() + REAL_WAIT_MS;
    for (let i = 0; Date.now() < deadline; i++) {
      const value = yield* check;
      if (value !== undefined && value !== false) return value;
      for (let spin = 0; spin < 20; spin++) yield* Effect.yieldNow;
      yield* realPause(i < 100 ? 2 : 10);
    }
    return yield* Effect.die(new Error(`timed out waiting for ${label}`));
  });

/** `settle` once the server's start is over, so "the start sent nothing" means something. */
export const settleBoot = (world: World) =>
  waitReal(
    "the server's start",
    Effect.sync(() => world.booted),
  ).pipe(Effect.andThen(settle));

export const waitStatus = (threadId: ThreadId, status: string) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    return yield* waitReal(
      `status ${status}`,
      runtimes.status(threadId).pipe(Effect.map((s) => s === status)),
    );
  });

export const waitSent = (threadId: ThreadId, count: number) =>
  Effect.gen(function* () {
    const fake = yield* FakeAgentControl;
    return yield* waitReal(
      `send ${count} to ${threadId}`,
      Effect.sync(() => {
        const session = fake.sessions.findLast((s) => s.options.threadId === threadId);
        return session !== undefined && session.sent.length >= count ? session : undefined;
      }),
    );
  });

const countedTurnEnds = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const thread = yield* store.getThread(threadId).pipe(Effect.orElseSucceed(() => undefined));
    if (thread?.spawnedBy === undefined || thread.workspaceId === undefined) return undefined;
    const state = yield* store
      .getWorkspace(thread.workspaceId)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (state?.workspace.orchestratorThreadId !== thread.spawnedBy.threadId) return undefined;
    const outbox = decodeOutbox(yield* store.getOutbox(thread.workspaceId));
    return outbox.workers[threadId]?.turnEnds ?? 0;
  });

/**
 * Ends the running turn as the adapter would, and waits for the thread to be idle again. For a
 * worker it waits instead until the service has heard of it, which it does only once the turn has
 * ended, so a test that moves the clock next moves it over a window that is already open. A
 * worker's own status isn't waited on: the service may give it its next turn (a wrap-up) as soon
 * as it hears, before any look sees it idle.
 */
export const completeTurn = (session: FakeSession, text?: string) =>
  Effect.gen(function* () {
    const { threadId } = session.options;
    const before = yield* countedTurnEnds(threadId);
    yield* session.completeTurn(text);
    if (before === undefined) {
      yield* waitStatus(threadId, "idle");
    } else {
      yield* waitReal(
        "the service to hear of the turn end",
        countedTurnEnds(threadId).pipe(
          Effect.map((count) => count === undefined || count > before),
        ),
      );
    }
    yield* settle;
  });

/**
 * A worker's silent stop as the orchestrator comes to hear of it: its turn ends with no report,
 * the service sends it its one wrap-up turn (`wrapUpDue`), which must arrive, and that turn ends
 * with no report either. Returns the wrap-up's text.
 */
export const stopSilently = (session: FakeSession, text?: string) =>
  Effect.gen(function* () {
    const { threadId } = session.options;
    const before = session.sent.length;
    yield* completeTurn(session, text);
    const worker = yield* waitSent(threadId, before + 1);
    const sent = worker.sent[before]?.text;
    if (sent !== wrapUpText("ended")) {
      return yield* Effect.die(new Error(`expected a wrap-up turn, got ${JSON.stringify(sent)}`));
    }
    yield* completeTurn(worker);
    return sent;
  });

/** The project of `world.repo`. */
export const openProject = (world: World) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return yield* store.ensureProject({ root: world.repo, name: "shop" });
  });

const atPublish = (state: WorkspaceState) =>
  Effect.gen(function* () {
    const orchestration = yield* Orchestration;
    yield* orchestration.setCharter(state.workspace.id, {
      ...DEFAULT_CHARTER,
      autonomy: "publish",
    });
  });

/** An orchestrator whose boot digest the agent has taken, idle, in a workspace at `publish`. */
export const openOrchestrator = (world: World) =>
  Effect.gen(function* () {
    const project = yield* openProject(world);
    const orchestration = yield* Orchestration;
    yield* atPublish(
      yield* orchestration.saveWorkspace({
        name: project.name,
        projectIds: [project.id],
        homeProjectId: project.id,
      }),
    );
    const thread = yield* orchestration.open({ projectId: project.id });
    const session = yield* waitSent(thread.id, 1);
    yield* completeTurn(session);
    return { project, thread, session, workspaceId: thread.workspaceId as WorkspaceId };
  });

/**
 * Moves the workspace to another level of autonomy and waits for the orchestrator's session to be
 * reopened under it, idle: the one to call tools through from then on. The level has to differ
 * from the one in force, or nothing reopens.
 */
export const atAutonomy = (
  orchestrator: Thread,
  autonomy: Autonomy,
  charter: Partial<OrchestratorCharter> = {},
) =>
  Effect.gen(function* () {
    const orchestration = yield* Orchestration;
    const fake = yield* FakeAgentControl;
    const opened = () => fake.sessions.filter((s) => s.options.threadId === orchestrator.id);
    const before = opened().length;
    yield* orchestration.setCharter(orchestrator.workspaceId as WorkspaceId, {
      ...DEFAULT_CHARTER,
      ...charter,
      autonomy,
    });
    const session = yield* waitReal(
      `the orchestrator's session at ${autonomy}`,
      Effect.sync(() => (opened().length > before ? opened().at(-1) : undefined)),
    );
    yield* waitStatus(orchestrator.id, "idle");
    yield* settle;
    return session;
  });

/**
 * An orchestrator over two repos, booted and idle: `shop` (its home, `world.repo`) and a second
 * repo, `warehouse`, whose `origin` names `acme/warehouse` so a PR there can be matched to it.
 */
export const openOrchestratorAcross = (world: World) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const orchestration = yield* Orchestration;
    const project = yield* openProject(world);
    const root = makeRepo(nodePath.join(world.dir, "other"));
    run(root, "remote", "add", "origin", "https://github.com/acme/warehouse.git");
    const nowhere = `${nodePath.join(world.dir, "no-remote").replaceAll("\\", "/")}/`;
    run(root, "config", `url.${nowhere}.insteadOf`, "https://github.com/");
    const other = yield* store.ensureProject({ root, name: "warehouse" });
    const state = yield* orchestration.saveWorkspace({
      name: "platform",
      projectIds: [project.id, other.id],
      homeProjectId: project.id,
    });
    yield* atPublish(state);
    const thread = yield* orchestration.open({ workspaceId: state.workspace.id });
    const session = yield* waitSent(thread.id, 1);
    yield* completeTurn(session);
    return { project, other, thread, session, workspaceId: state.workspace.id };
  });

/** Spawns a worker through the orchestrator's own tool and waits for its brief to be sent. */
export const spawn = (
  orchestrator: FakeSession,
  input: { readonly feature: string; readonly title?: string } & Record<string, unknown>,
) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const result = (yield* orchestrator.callTool("spawn_worker", {
      project: "shop",
      title: input.title ?? `Build ${input.feature}`,
      brief: `Do the ${input.feature} work.`,
      ...input,
    })) as { readonly threadId: ThreadId; readonly warning?: string };
    const session = yield* waitSent(result.threadId, 1);
    return { result, session, thread: yield* store.getThread(result.threadId) };
  });

/** `publishGit` without waiting for the service to handle it. */
export const offerGit = (world: World, thread: Thread, state: Partial<GitState>) =>
  Effect.gen(function* () {
    const full: GitState = {
      repo: true,
      worktree: thread.checkout.kind === "worktree",
      head: "a".repeat(40),
      changesToken: "t0",
      changedFiles: 0,
      behindBase: 0,
      aheadBase: 0,
      conflicts: false,
      ...state,
    };
    world.states.set(thread.checkout.path, full);
    for (const observer of world.observers) yield* observer.onState(thread, full);
  });

/** Publishes a git state for a thread's checkout the way the real publisher would. */
export const publishGit = (world: World, thread: Thread, state: Partial<GitState>) =>
  offerGit(world, thread, state).pipe(Effect.andThen(settle));

/**
 * Holds the service's signal fiber in its handling of a git state for `worker`, until the effect it
 * returns is run, so whatever is offered meanwhile queues behind it the way it does under load.
 */
export const stallGit = (world: World, worker: Thread) =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    let stalled = 0;
    world.stall = Effect.sync(() => void stalled++).pipe(Effect.andThen(Deferred.await(gate)));
    yield* offerGit(world, worker, {});
    yield* waitReal(
      "the signal fiber to stall",
      Effect.sync(() => stalled > 0),
    );
    return Effect.suspend(() => {
      world.stall = undefined;
      return Deferred.succeed(gate, undefined);
    }).pipe(Effect.asVoid);
  });

export { prBadge } from "./test-badges.ts";

export const outboxOf = (workspaceId: WorkspaceId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return decodeOutbox(yield* store.getOutbox(workspaceId));
  });

/** Collects server events of the types named until the scope closes. */
export const collectEvents = (types: ReadonlyArray<ServerEvent["type"]>) =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    const seen: Array<ServerEvent> = [];
    yield* hub.serverEvents(Effect.succeed({ type: "threads.snapshot", threads: [] })).pipe(
      Stream.filter((event) => types.includes(event.type)),
      Stream.runForEach((event) => Effect.sync(() => void seen.push(event))),
      Effect.forkScoped,
    );
    yield* settle;
    return seen;
  });
