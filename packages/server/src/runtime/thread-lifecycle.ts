import type { EventSinkShape } from "../embedding/event-sink.ts";
import { ActingPerson } from "../embedding/person.ts";
import {
  privacyOfThread,
  privacyOfWorkspace,
  readableByOf,
  readersOf,
  spawnScope,
  spawnThread,
} from "../embedding/readable-by.ts";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Clock from "effect/Clock";
import type * as Semaphore from "effect/Semaphore";
import {
  derivedTitle,
  embeddingOn,
  hostOf,
  type ThreadId,
  InvalidState,
  type AgentUnavailable,
  type Thread,
  type ThreadNotFound,
  type GitError,
  type WorktreeDirty,
  defaultSlotOf,
} from "@gram/contracts";
import type {
  CloseThreadOptions,
  ThreadRuntimesShape,
  ClaimGuard,
} from "./thread-runtimes-shape.ts";
import {
  coversRelease,
  locked,
  makeQueueItemId,
  makeThreadId,
  type Runtime,
  atRest,
  type GetRuntime,
} from "./runtime-state.ts";
import { discoverDefaultModel } from "./default-model.ts";
import { resolveSessionModelForHost, slotHereNow } from "./model-slots.ts";
import { basename } from "node:path";
import { samePath } from "@gram/git";
import type { RemoteHostsShape } from "../host/remote-hosts.ts";
import type { AgentHosts } from "./agent-hosts.ts";
import type { McpTokens } from "../app-tools/mcp-tokens.ts";
import type { SharedProxyTokens } from "../connectors/shared-proxy-tokens.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { EventHubShape } from "../events/event-hub.ts";
import type { CheckoutServiceShape } from "./hooks.ts";
import type { ThreadPlansShape } from "../plans/service.ts";
import type { TurnLifecycle } from "./turn-lifecycle.ts";
import type { MessageQueue } from "./message-queue.ts";
import { authored, typedInput } from "./user-input.ts";
import { storedActor } from "../host/ownership.ts";
import { openInNewFolders } from "../host/restored-folder.ts";
import * as FiberSet from "effect/FiberSet";

type Seen = { readonly readableBy: string; readonly readers: ReadonlyArray<string> };

const seenOf = (
  readableBy: string | undefined,
  readers: Iterable<string> | undefined,
): Seen | undefined =>
  readableBy === undefined ? undefined : { readableBy, readers: [...(readers ?? [])] };

/** What creating and closing a thread read and change beside its `Runtime`. */
export interface ThreadLifecycleDeps {
  /** The event sink, where one is configured, told who started a thread. */
  readonly eventSink: EventSinkShape | undefined;
  readonly store: ThreadStoreShape;
  readonly hub: EventHubShape;
  readonly checkouts: CheckoutServiceShape;
  readonly hosts: AgentHosts["Service"];
  readonly remoteHosts?:
    | (Pick<RemoteHostsShape, "list"> & Partial<Pick<RemoteHostsShape, "stops">>)
    | undefined;
  readonly plans: ThreadPlansShape;
  readonly mcpTokens: Option.Option<McpTokens["Service"]>;
  readonly proxyTokens: Option.Option<SharedProxyTokens["Service"]>;
  readonly runtimes: Map<ThreadId, Runtime>;
  readonly getRuntime: GetRuntime;
  readonly sessions: FiberMap.FiberMap<ThreadId>;
  readonly recoveries: FiberMap.FiberMap<ThreadId, void, never>;
  readonly closes: FiberMap.FiberMap<
    ThreadId,
    void,
    ThreadNotFound | GitError | WorktreeDirty | InvalidState
  >;
  readonly runningCloses: Map<
    ThreadId,
    {
      readonly fiber: Fiber.Fiber<void, ThreadNotFound | GitError | WorktreeDirty | InvalidState>;
      readonly options: CloseThreadOptions;
    }
  >;
  readonly closeLock: Semaphore.Semaphore;
  readonly setStatus: TurnLifecycle["setStatus"];
  readonly publishUpsert: TurnLifecycle["publishUpsert"];
  readonly cancelIdleTimer: TurnLifecycle["cancelIdleTimer"];
  readonly cancelWorktreeWake: (threadId: ThreadId) => Effect.Effect<void>;
  readonly stopSession: TurnLifecycle["stopSession"];
  readonly failPendingDeliveries: TurnLifecycle["failPendingDeliveries"];
  readonly send: MessageQueue["send"];
  readonly drainQueue: MessageQueue["drainQueue"];
  readonly userTyped: MessageQueue["userTyped"];
  /** Stops the save of the thread's files that still runs (`TurnsHere`). */
  readonly dropSave: (threadId: ThreadId) => Effect.Effect<void>;
  readonly openSession: (
    rt: Runtime,
    thread: Thread,
    resumeAt?: string,
    switchAttempt?: string,
  ) => Effect.Effect<void, AgentUnavailable>;
}

/** Thread creation, and the close each thread runs at most one of. */
export const makeThreadLifecycle = ({
  eventSink,
  store,
  hub,
  checkouts,
  hosts,
  remoteHosts,
  plans,
  mcpTokens,
  proxyTokens,
  runtimes,
  getRuntime,
  sessions,
  recoveries,
  closes,
  runningCloses,
  closeLock,
  setStatus,
  publishUpsert,
  cancelIdleTimer,
  cancelWorktreeWake,
  stopSession,
  failPendingDeliveries,
  send,
  drainQueue,
  userTyped,
  dropSave,
  openSession,
}: ThreadLifecycleDeps) => {
  const claimClose = (threadId: ThreadId, options: CloseThreadOptions) =>
    closeLock.withPermits(1)(
      Effect.gen(function* () {
        const running = runningCloses.get(threadId);
        if (running !== undefined) return { ...running, threadId, joined: true };
        const fiber = yield* FiberMap.run(closes, threadId, closeNow(threadId, options));
        const started = { fiber, options };
        runningCloses.set(threadId, started);
        fiber.addObserver(() => {
          if (runningCloses.get(threadId) === started) runningCloses.delete(threadId);
        });
        return { ...started, threadId, joined: false };
      }),
    );

  const settleClose = (
    claim: Effect.Success<ReturnType<typeof claimClose>>,
    options: CloseThreadOptions,
  ) =>
    Effect.gen(function* () {
      const exit = yield* Fiber.await(claim.fiber);
      if (Exit.isSuccess(exit) && claim.joined && !coversRelease(claim.options, options)) {
        return yield* new InvalidState({
          message: "another close of the thread finished first and kept its worktree",
          threadId: claim.threadId,
        });
      }
      return yield* Fiber.join(claim.fiber);
    });

  const closeNow = (threadId: ThreadId, options: CloseThreadOptions) =>
    Effect.gen(function* () {
      const thread = yield* store.getThread(threadId);
      const release = {
        ...(options.removeWorktree === undefined ? {} : { removeWorktree: options.removeWorktree }),
        ...(options.permissionRules === undefined
          ? {}
          : { permissionRules: options.permissionRules }),
      };
      yield* checkouts.checkRelease(thread, release);
      const onlyAtRest = options.onlyAtRest === true;
      const rt = yield* getRuntime(threadId);
      yield* locked(
        rt,
        Effect.gen(function* () {
          const changed = !(yield* guardHolds(threadId, options));
          if (changed || (onlyAtRest && !(yield* restsNow(rt)))) {
            return yield* new InvalidState({
              message: changed
                ? "the thread changed since it was checked, so it was left open"
                : "the thread is working, so it was left open",
              threadId,
              status: rt.status,
            });
          }
          rt.closing = true;
        }),
      );
      yield* Effect.gen(function* () {
        yield* cancelIdleTimer(rt);
        yield* cancelWorktreeWake(threadId);
        yield* FiberMap.remove(recoveries, threadId);
        yield* stopSession(rt, "close");
        yield* locked(rt, failPendingDeliveries(rt, "ended"));
        yield* dropSave(threadId);
        yield* checkouts.release(thread, release);
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            if (Option.isSome(mcpTokens)) yield* mcpTokens.value.revoke(threadId);
            if (Option.isSome(proxyTokens)) yield* proxyTokens.value.revoke(threadId);
            yield* store.closeThread(threadId, Date.now());
            runtimes.delete(threadId);
            yield* hub.publish({ type: "thread.removed", threadId });
          }),
        );
      });
    }).pipe(
      Effect.onError(() =>
        Effect.suspend(() => {
          const rt = runtimes.get(threadId);
          if (rt === undefined || !rt.closing) return Effect.void;
          return locked(
            rt,
            Effect.gen(function* () {
              if (Option.isNone(yield* store.getThread(threadId).pipe(Effect.option))) return;
              rt.closing = false;
              if (!FiberMap.hasUnsafe(sessions, threadId)) yield* setStatus(rt, "cold");
            }),
          );
        }),
      ),
    );

  const create: ThreadRuntimesShape["create"] = (input) =>
    Effect.gen(function* () {
      const settings = yield* store.getSettings;
      const selected =
        input.model ??
        (yield* slotHereNow(hosts, defaultSlotOf(settings)).pipe(
          Effect.tap((here) =>
            here.missing === undefined
              ? Effect.void
              : Effect.logInfo("new thread: its default model can't run here").pipe(
                  Effect.annotateLogs({ why: here.missing }),
                ),
          ),
          Effect.map((here) => here.model),
        )) ??
        (yield* discoverDefaultModel(hosts));
      const hostId = input.modelHostId ?? input.dreamHost ?? hostOf(input.checkout);
      const model =
        input.resumeSessionId === undefined &&
        input.awaitingMachine === undefined &&
        input.sentTo === undefined
          ? yield* resolveSessionModelForHost(hosts, remoteHosts, hostId, selected, {
              exact: embeddingOn(settings),
            })
          : selected;
      const project = yield* store.ensureProject({
        root: input.projectRoot,
        name: basename(input.projectRoot) || input.projectRoot,
      });
      const now = yield* Clock.currentTimeMillis;
      const thread: Thread = {
        id: input.id ?? makeThreadId(),
        projectId: project.id,
        title:
          input.title ??
          (input.input === undefined ? input.branched?.title : undefined) ??
          derivedTitle(input.input?.text),
        userNamed: input.title !== undefined,
        model,
        mode: input.mode ?? settings.agents.defaultMode,
        checkout: input.checkout,
        labels: [],
        pinned: false,
        parked: false,
        unread: false,
        createdAt: now,
        lastActivityAt: now,
        ...(input.resumeSessionId === undefined ? {} : { agentSessionId: input.resumeSessionId }),
        ...(input.resumeSessionId === undefined || input.codexHome === undefined
          ? {}
          : { codexHome: input.codexHome }),
        ...(input.role === undefined ? {} : { role: input.role }),
        ...(input.dreamHost === undefined ? {} : { dreamHost: input.dreamHost }),
        ...(input.startsNoMachine === undefined ? {} : { startsNoMachine: input.startsNoMachine }),
        ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
        ...(input.spawnedBy === undefined ? {} : { spawnedBy: input.spawnedBy }),
        ...(input.profile === undefined ? {} : { profile: input.profile }),
        ...(input.awaitingMachine === undefined ? {} : { awaitingMachine: input.awaitingMachine }),
        ...(input.sentTo === undefined ? {} : { sentTo: input.sentTo }),
        ...(input.additionalDirectories === undefined || input.additionalDirectories.length === 0
          ? {}
          : { additionalDirectories: [...input.additionalDirectories] }),
        ...(input.extraCheckouts === undefined || input.extraCheckouts.length === 0
          ? {}
          : { extraCheckouts: [...input.extraCheckouts] }),
        ...(input.browser === true ? { browser: true } : {}),
        ...input.kept,
        ...(input.branched === undefined
          ? {}
          : { forkedFrom: input.branched.forkedFrom, branchedAt: input.branched.branchedAt }),
      };
      const parentSeen = (id: ThreadId | undefined): Effect.Effect<Seen | undefined> =>
        id === undefined
          ? Effect.succeed(undefined)
          : store.getThread(id).pipe(
              Effect.map((parent) => {
                const privacy = privacyOfThread(parent);
                return privacy === undefined
                  ? undefined
                  : seenOf(privacy.readableBy, privacy.readers);
              }),
              Effect.orElseSucceed(() => seenOf(readableByOf(id), readersOf(id))),
            );
      const orchestratorOf =
        input.workspaceId === undefined
          ? undefined
          : yield* store.getWorkspace(input.workspaceId).pipe(
              Effect.map((state) => state.workspace.orchestratorThreadId),
              Effect.orElseSucceed(() => undefined),
            );
      const workspaceSeen =
        input.workspaceId === undefined ? undefined : privacyOfWorkspace(input.workspaceId);
      const spawner = yield* spawnThread;
      const scope = yield* spawnScope;
      const seen: Seen | undefined =
        (yield* parentSeen(input.spawnedBy?.threadId)) ??
        (orchestratorOf === thread.id ? undefined : yield* parentSeen(orchestratorOf)) ??
        (workspaceSeen === undefined
          ? undefined
          : seenOf(workspaceSeen.readableBy, workspaceSeen.readers)) ??
        seenOf(scope, spawner === undefined ? undefined : readersOf(spawner)) ??
        seenOf(input.readableBy, input.readers) ??
        seenOf(input.kept?.readableBy, input.kept?.readers);
      if (seen !== undefined) {
        (thread as { readableBy?: string }).readableBy = seen.readableBy;
        if (seen.readers.length > 0)
          (thread as { readers?: ReadonlyArray<string> }).readers = seen.readers;
      }
      const parentPerson = (id: ThreadId | undefined) =>
        id === undefined
          ? Effect.succeed(undefined)
          : store.getThread(id).pipe(
              Effect.map((parent) => parent.startedBy),
              Effect.orElseSucceed(() => undefined),
            );
      const startedBy =
        input.kept?.startedBy ??
        (input.spawnedBy === undefined
          ? ((orchestratorOf === thread.id ? undefined : yield* parentPerson(orchestratorOf)) ??
            (yield* ActingPerson))
          : yield* parentPerson(input.spawnedBy.threadId));
      if (startedBy !== undefined) (thread as { startedBy?: string }).startedBy = startedBy;
      const { branched } = input;
      const stored =
        branched === undefined
          ? yield* store.insertThread(thread)
          : yield* store.insertBranch(thread, {
              from: branched.from,
              messages: branched.messages,
              queued:
                input.input === undefined
                  ? []
                  : [
                      {
                        id: makeQueueItemId(),
                        input: authored(typedInput(input.input)),
                        actor: yield* storedActor,
                      },
                    ],
            });
      if (remoteHosts?.stops !== undefined) yield* openInNewFolders(remoteHosts.stops, stored);
      if (input.restoreClosedHistory === true) yield* store.restoreClosedHistory(thread.id);
      if (eventSink !== undefined && thread.spawnedBy === undefined) {
        const person = yield* ActingPerson;
        if (person !== undefined) yield* eventSink.noteCreator(thread.id, person);
      }
      yield* publishUpsert(stored);
      if (input.branched !== undefined)
        yield* hub.publishOwn({ type: "messages.replaced", threadId: thread.id });
      if (input.restoreClosedHistory === true) {
        yield* plans.publish(thread.id);
        yield* hub.publishOwn({ type: "messages.replaced", threadId: thread.id });
      }
      if (input.modelHostId !== undefined) {
        (yield* getRuntime(thread.id).pipe(Effect.orDie)).modelHostId = input.modelHostId;
      }
      if (branched !== undefined && input.input !== undefined) {
        const rt = yield* getRuntime(thread.id).pipe(Effect.orDie);
        yield* locked(rt, drainQueue(rt));
        yield* userTyped(thread.id, authored(typedInput(input.input)));
      } else if (input.input !== undefined) {
        yield* send(thread.id, input.input).pipe(Effect.catchTag("ThreadNotFound", Effect.die));
      } else if (
        input.resumeSessionId === undefined &&
        input.deferOpen !== true &&
        input.awaitingMachine === undefined &&
        input.sentTo === undefined
      ) {
        const rt = yield* getRuntime(thread.id).pipe(Effect.orDie);
        yield* locked(rt, openSession(rt, stored));
      }
      return stored;
    });

  const guardHolds = (threadId: ThreadId, guard: ClaimGuard) =>
    guard.expectedCheckout === undefined && guard.stillHolds === undefined
      ? Effect.succeed(true)
      : store.getThread(threadId).pipe(
          Effect.map((thread) => {
            const path = guard.expectedCheckout;
            const inCheckout =
              path === undefined ||
              (samePath(thread.checkout.path, path) &&
                (thread.currentCheckout === undefined ||
                  samePath(thread.currentCheckout.path, path)));
            return inCheckout && (guard.stillHolds?.(thread) ?? true);
          }),
          Effect.orElseSucceed(() => false),
        );

  const restsNow = (rt: Runtime) =>
    Effect.gen(function* () {
      if (rt.reserved || !atRest(rt)) return false;
      return (yield* store.listRequests(rt.threadId)).length === 0;
    });

  return { claimClose, settleClose, guardHolds, restsNow, create };
};

/** What `makeThreadLifecycle` gives the rest of `ThreadRuntimes`. */
export type ThreadLifecycle = ReturnType<typeof makeThreadLifecycle>;

/** What the close `ThreadRuntimes` methods read beside the close itself. */
export interface CloseMethodsDeps {
  readonly getRuntime: GetRuntime;
  readonly runningCloses: ReadonlyMap<
    ThreadId,
    {
      readonly fiber: Fiber.Fiber<void, ThreadNotFound | GitError | WorktreeDirty | InvalidState>;
      readonly options: CloseThreadOptions;
    }
  >;
  readonly closeReleases: FiberSet.FiberSet;
  readonly claimClose: ThreadLifecycle["claimClose"];
  readonly settleClose: ThreadLifecycle["settleClose"];
  readonly guardHolds: ThreadLifecycle["guardHolds"];
  readonly restsNow: ThreadLifecycle["restsNow"];
  readonly pumpDeliveries: MessageQueue["pumpDeliveries"];
}

/** The `ThreadRuntimes` methods that close a thread, or work on it while it is at rest. */
export const makeCloseMethods = ({
  getRuntime,
  runningCloses,
  closeReleases,
  claimClose,
  settleClose,
  guardHolds,
  restsNow,
  pumpDeliveries,
}: CloseMethodsDeps): Pick<ThreadRuntimesShape, "close" | "releaseAfterClose" | "whileAtRest"> => ({
  close: (threadId, options = {}) =>
    Effect.gen(function* () {
      const first = yield* claimClose(threadId, options);
      const exit = yield* Fiber.await(first.fiber);
      if (Exit.isSuccess(exit) || !first.joined) return yield* settleClose(first, options);
      return yield* settleClose(yield* claimClose(threadId, options), options);
    }),
  releaseAfterClose: (threadId, release) =>
    Effect.suspend(() => {
      const running = runningCloses.get(threadId);
      return running === undefined
        ? release
        : FiberSet.run(
            closeReleases,
            Fiber.await(running.fiber).pipe(Effect.andThen(release)),
          ).pipe(Effect.asVoid);
    }),
  whileAtRest: (threadId, effect, guard = {}) =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      yield* locked(
        rt,
        Effect.gen(function* () {
          const changed = !(yield* guardHolds(threadId, guard));
          if (changed || rt.closing || rt.session !== undefined || !(yield* restsNow(rt))) {
            return yield* new InvalidState({
              message: changed
                ? "the thread changed since it was checked, so its worktree was left alone"
                : "the thread is working, so its worktree was left alone",
              threadId,
              status: rt.status,
            });
          }
          rt.reserved = true;
        }),
      );
      return yield* effect.pipe(
        Effect.ensuring(
          locked(
            rt,
            Effect.gen(function* () {
              rt.reserved = false;
              yield* pumpDeliveries(rt);
            }),
          ),
        ),
      );
    }),
});
