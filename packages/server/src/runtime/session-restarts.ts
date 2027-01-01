import { ARCHIVED_FIRST } from "./archived-words.ts";
import { isStoppedLaunch, recentTurnsOf } from "./recent-turns.ts";
import { HANDOFF_LIMIT_TURNS_TOKENS, renderFreshOn } from "./switch-handoff.ts";
import {
  type AgentUnavailable,
  type ThreadId,
  type ThreadStatus,
  type GramUIMessage,
  type AgentKind,
  type ProfileId,
  type SessionRestartReason,
  type Thread,
  InvalidState,
  restartOnMcpChangeOn,
  effectiveCheckout,
} from "@gram/contracts";
import { samePath } from "@gram/git";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Clock from "effect/Clock";
import * as FiberMap from "effect/FiberMap";
import { AWAITS_MACHINE, type Runtime, locked, type GetRuntime } from "./runtime-state.ts";
import type { AgentHosts } from "./agent-hosts.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { EventHubShape } from "../events/event-hub.ts";
import { accountOf, waitOnAccount } from "./limit-wait.ts";
import type { LimitResume } from "./limit-resume.ts";
import type { Dispatch } from "./runtime-observer.ts";
import type { TurnLifecycle } from "./turn-lifecycle.ts";
import type * as Semaphore from "effect/Semaphore";
import { missingThreadFolder } from "../fs/folders.ts";
import type { ThreadRuntimesShape } from "./thread-runtimes-shape.ts";
import type { CheckoutServiceShape } from "./hooks.ts";

/** A change to an agent's MCP servers, in its own config or the shared list, as `mcpConfigChanged` takes it. */
export interface McpConfigChange {
  readonly agent: AgentKind;
  /** The project folder, for a change only sessions running there read; absent reaches them all. */
  readonly folder?: string | undefined;
  /** Only these threads, of those it reaches: the ones a live fix didn't reach. */
  readonly threads?: ReadonlyArray<ThreadId> | undefined;
  /** Threads it reaches that have the change already, reloaded live. */
  readonly except?: ReadonlyArray<ThreadId> | undefined;
  /**
   * Restart whatever `agents.restartOnMcpChange` says: the change is to these threads' own setup,
   * such as their workspace's connector set, which the user changed for them.
   */
  readonly always?: boolean | undefined;
  /**
   * The change reaches sessions through what they are opened with, the shared servers, not the
   * agent's own config: nothing of the agent's is reloaded, only its live sessions restart.
   */
  readonly sessionOnly?: boolean | undefined;
}

/** Whether the session of a thread on `agent`, running in `folder`, reads what `change` touched. */
export const mcpChangeReaches = (
  change: McpConfigChange,
  session: { readonly threadId: ThreadId; readonly agent: string; readonly folder: string },
) =>
  session.agent === change.agent &&
  (change.folder === undefined || samePath(change.folder, session.folder)) &&
  (change.threads === undefined || change.threads.includes(session.threadId)) &&
  !(change.except ?? []).includes(session.threadId);

/** What `restartReady` reads of a thread's runtime. */
export interface RestartReadiness {
  readonly status: ThreadStatus;
  readonly hasSession: boolean;
  /** A reopen, close or `whileAtRest` has the session, or a reopen waits for the next idle. */
  readonly busyElsewhere: boolean;
  readonly turnOpen: boolean;
  /** Queued items, the launch and system deliveries still to go. */
  readonly waiting: number;
  readonly backgroundTasks: number;
  readonly subagentsRunning: boolean;
  readonly openRequests: number;
}

/**
 * Whether a session marked to restart on its own may go now: at rest with nothing left to run,
 * since a restart stops whatever the session still has going. `error` is a turn that failed, at
 * rest too.
 */
export const restartReady = (rt: RestartReadiness) =>
  rt.hasSession &&
  (rt.status === "idle" || rt.status === "error") &&
  !rt.busyElsewhere &&
  !rt.turnOpen &&
  rt.waiting === 0 &&
  rt.backgroundTasks === 0 &&
  !rt.subagentsRunning &&
  rt.openRequests === 0;

const MARKER_PARTS: ReadonlySet<string> = new Set(["data-session-restart", "data-turn-undo"]);

/**
 * A message that is only a `session-restart` divider or a `turn-undo` receipt, which no agent
 * message stands behind: resuming, rewinding and forking look past it.
 */
export const isRestartMarker = (message: GramUIMessage) =>
  message.parts.length > 0 && message.parts.every((part) => MARKER_PARTS.has(part.type));

/** Whether no agent's conversation holds `message`, so resuming, rewinding and forking look past it. */
export const neverHeard = (message: GramUIMessage) =>
  isRestartMarker(message) || isStoppedLaunch(message);

/**
 * How long a pending restart holds off once the last background task ends: the agent may start a
 * turn to report on it, and Claude's starts about 30 ms after the task leaves its list
 * (`p14-background-shells.jsonl`), when the thread still looks at rest.
 */
export const BACKGROUND_SETTLE = Duration.seconds(5);

/** What restarting or reopening a session reads and changes beside a thread's `Runtime`. */
export interface SessionRestartsDeps {
  readonly store: ThreadStoreShape;
  readonly hub: EventHubShape;
  readonly hosts: AgentHosts["Service"];
  readonly runtimes: ReadonlyMap<ThreadId, Runtime>;
  readonly dispatch: Dispatch;
  readonly reopens: FiberMap.FiberMap<ThreadId>;
  readonly setStatus: TurnLifecycle["setStatus"];
  readonly stopSession: TurnLifecycle["stopSession"];
  readonly failUnavailable: TurnLifecycle["failUnavailable"];
  readonly openSession: (
    rt: Runtime,
    thread: Thread,
    resumeAt?: string,
    switchAttempt?: string,
  ) => Effect.Effect<void, AgentUnavailable>;
}

/** A session's restart once it is at rest, and the reopen a changed checkout or model waits for. */
export const makeSessionRestarts = ({
  store,
  hub,
  hosts,
  runtimes,
  dispatch,
  reopens,
  setStatus,
  stopSession,
  failUnavailable,
  openSession,
}: SessionRestartsDeps) => {
  const reloadHostConfig = (agent: AgentKind, profileId: ProfileId | undefined) =>
    hosts.get(agent).pipe(
      Effect.option,
      Effect.flatMap((host) =>
        Option.isSome(host) && host.value.reloadConfig !== undefined
          ? host.value.reloadConfig(profileId)
          : Effect.void,
      ),
    );

  const setPendingRestart = (rt: Runtime, reason: SessionRestartReason | undefined) =>
    Effect.suspend(() => {
      if (rt.pendingRestart === reason) return Effect.void;
      rt.pendingRestart = reason;
      return hub.publish({
        type: "thread.pendingRestart",
        threadId: rt.threadId,
        ...(reason === undefined ? {} : { reason }),
      });
    });

  const restartIfPending = (rt: Runtime): Effect.Effect<void> =>
    Effect.gen(function* () {
      const reason = rt.pendingRestart;
      if (reason === undefined) return;
      const ready = restartReady({
        status: rt.status,
        hasSession: rt.session !== undefined,
        busyElsewhere:
          rt.reopening || rt.reopenOnIdle || rt.closing || rt.reserved || rt.agentRunning,
        turnOpen: rt.turn !== undefined,
        waiting: rt.queue.length + rt.deliveries.size + (rt.launch === undefined ? 0 : 1),
        backgroundTasks: rt.background.length,
        subagentsRunning: rt.activity.subagentsRunning,
        openRequests: 0,
      });
      if (!ready || (yield* store.listRequests(rt.threadId)).length > 0) return;
      const now = yield* Clock.currentTimeMillis;
      if (
        rt.tasksEndedAt !== undefined &&
        now - rt.tasksEndedAt < Duration.toMillis(BACKGROUND_SETTLE)
      ) {
        return;
      }
      if (rt.session?.configCurrent !== undefined && (yield* rt.session.configCurrent)) {
        const thread = yield* store.getThread(rt.threadId).pipe(Effect.orDie);
        const owner = rt.session.configOwner;
        yield* reloadHostConfig(thread.model.agent, thread.model.profileId);
        if (owner !== undefined) {
          for (const sibling of runtimes.values()) {
            if (sibling === rt || sibling.session?.configOwner !== owner) continue;
            yield* dispatch(
              sibling.threadId,
              "shared config restart",
              locked(
                sibling,
                Effect.gen(function* () {
                  if (
                    sibling.closing ||
                    sibling.status === "ended" ||
                    sibling.session?.configOwner !== owner
                  )
                    return;
                  yield* setPendingRestart(sibling, "mcpConfig");
                  yield* restartIfPending(sibling);
                }),
              ),
            );
          }
        }
      }
      yield* setPendingRestart(rt, undefined);
      rt.restartMarker = reason;
      yield* reopenNow(rt);
    });

  const reopenWhenIdle = (rt: Runtime): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (rt.session === undefined) {
        rt.reopenOnIdle = false;
        return;
      }
      if (rt.status !== "idle" || rt.turn !== undefined) {
        rt.reopenOnIdle = true;
        return;
      }
      yield* reopenNow(rt);
    });

  const reopenNow = (rt: Runtime): Effect.Effect<void> =>
    Effect.gen(function* () {
      rt.reopenOnIdle = false;
      rt.reopening = true;
      yield* setStatus(rt, "starting");
      const stopped = rt.session;
      yield* FiberMap.run(
        reopens,
        rt.threadId,
        Effect.gen(function* () {
          yield* stopSession(rt, "recover");
          yield* locked(
            rt,
            Effect.gen(function* () {
              if (rt.closing) return;
              if (stopped !== undefined && rt.endedOnItsOwn === stopped) return;
              const thread = yield* store.getThread(rt.threadId).pipe(Effect.orDie);
              yield* openSession(rt, thread).pipe(
                Effect.catchTag("AgentUnavailable", (e) => failUnavailable(rt, e)),
              );
            }),
          );
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (rt.session === undefined) rt.reopening = false;
            }),
          ),
        ),
      );
    });

  return { reloadHostConfig, setPendingRestart, restartIfPending, reopenWhenIdle, reopenNow };
};

/** What `makeSessionRestarts` gives the rest of `ThreadRuntimes`. */
export type SessionRestarts = ReturnType<typeof makeSessionRestarts>;

/** What the restart `ThreadRuntimes` methods read beside the restarts themselves. */
export interface RestartMethodsDeps {
  readonly finishWaitSwitch: LimitResume["finishWaitSwitch"];
  readonly scheduleWait: LimitResume["scheduleWait"];
  readonly store: ThreadStoreShape;
  readonly hub: EventHubShape;
  readonly checkouts: CheckoutServiceShape;
  readonly hosts: AgentHosts["Service"];
  readonly runtimes: ReadonlyMap<ThreadId, Runtime>;
  readonly getRuntime: GetRuntime;
  readonly sessions: FiberMap.FiberMap<ThreadId>;
  readonly switchGenerations: ReadonlyMap<ThreadId, string>;
  readonly switchConfigLock: Semaphore.Semaphore;
  readonly reloadHostConfig: SessionRestarts["reloadHostConfig"];
  readonly setPendingRestart: SessionRestarts["setPendingRestart"];
  readonly restartIfPending: SessionRestarts["restartIfPending"];
  readonly reopenWhenIdle: SessionRestarts["reopenWhenIdle"];
  readonly reopenNow: SessionRestarts["reopenNow"];
  readonly setStatus: TurnLifecycle["setStatus"];
  readonly stopSession: TurnLifecycle["stopSession"];
  readonly failUnavailable: TurnLifecycle["failUnavailable"];
  readonly publishUpsert: TurnLifecycle["publishUpsert"];
  readonly openSession: (
    rt: Runtime,
    thread: Thread,
    resumeAt?: string,
    switchAttempt?: string,
  ) => Effect.Effect<void, AgentUnavailable>;
  readonly interrupt: ThreadRuntimesShape["interrupt"];
}

/** The `ThreadRuntimes` methods that reload, restart, start or replace a thread's session. */
export const makeRestartMethods = ({
  finishWaitSwitch,
  scheduleWait,
  store,
  hub,
  checkouts,
  hosts,
  runtimes,
  getRuntime,
  sessions,
  switchGenerations,
  switchConfigLock,
  reloadHostConfig,
  setPendingRestart,
  restartIfPending,
  reopenWhenIdle,
  reopenNow,
  setStatus,
  stopSession,
  failUnavailable,
  publishUpsert,
  openSession,
  interrupt,
}: RestartMethodsDeps): Pick<
  ThreadRuntimesShape,
  "mcpConfigChanged" | "reloadSession" | "restartSession" | "startSession" | "freshSession"
> => ({
  reloadSession: (threadId) =>
    Effect.gen(function* () {
      const generation = switchGenerations.get(threadId);
      const rt = yield* getRuntime(threadId);
      return yield* locked(
        rt,
        Effect.gen(function* () {
          if (
            switchGenerations.get(threadId) !== generation ||
            (yield* store.getThread(threadId)).sessionSwitch !== undefined
          )
            return "noSession" as const;
          if (rt.session === undefined) {
            if (!rt.closing && (rt.status === "starting" || rt.reopening)) {
              rt.reopenOnIdle = true;
              return "reopening" as const;
            }
            return "noSession" as const;
          }
          yield* reopenWhenIdle(rt);
          return "reopening" as const;
        }),
      );
    }),
  restartSession: (threadId, midTurn = "afterTurn", by) =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      const refuse = (message: string) =>
        new InvalidState({ message, threadId, status: rt.status });
      const refusal = () =>
        rt.closing || rt.status === "ended"
          ? refuse("the thread is closed")
          : rt.status === "starting" || rt.reopening
            ? refuse("the session is still starting; restart it once it is up")
            : rt.reserved
              ? refuse("its worktree is being worked on")
              : undefined;
      const early = refusal();
      if (early !== undefined) return yield* early;
      const generation = switchGenerations.get(threadId);
      const before = yield* store.getThread(threadId);
      if (before.sessionSwitch !== undefined)
        return yield* refuse("An orchestrator switch owns this session. Review its status first.");
      if (!(yield* checkouts.present(before.checkout.path))) {
        return yield* refuse(missingThreadFolder(before.checkout.path));
      }
      const next = yield* locked(
        rt,
        Effect.gen(function* () {
          const refused = refusal();
          if (refused !== undefined) return yield* refused;
          if (
            switchGenerations.get(threadId) !== generation ||
            (yield* store.getThread(threadId)).sessionSwitch !== undefined
          )
            return yield* refuse(
              "The orchestrator changed while this restart waited. Review its current session and try again.",
            );
          yield* reloadHostConfig(before.model.agent, before.model.profileId);
          yield* setPendingRestart(rt, undefined);
          if (rt.session === undefined) {
            const thread = yield* store.getThread(threadId);
            const conversation =
              (thread.agentSessionId !== undefined && thread.agentSessionUnused !== true) ||
              thread.forkedFrom !== undefined;
            if (!conversation) return "noSession" as const;
            rt.restartMarker = "asked";
            yield* openSession(rt, thread).pipe(
              Effect.catchTag("AgentUnavailable", (e) => failUnavailable(rt, e)),
            );
            return "restarting" as const;
          }
          rt.restartMarker = "asked";
          if (rt.turn === undefined && (rt.status === "idle" || rt.status === "error")) {
            yield* reopenNow(rt);
            return "restarting" as const;
          }
          rt.reopenOnIdle = true;
          return midTurn === "interrupt" ? ("interrupt" as const) : ("afterTurn" as const);
        }),
      );
      if (next !== "interrupt") return next;
      yield* interrupt(
        threadId,
        by === undefined ? undefined : { by: { ...by, why: by.why ?? "restarting your session" } },
      );
      return "restarting" as const;
    }),
  startSession: (threadId) =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      const refuse = (message: string) =>
        new InvalidState({ message, threadId, status: rt.status });
      const before = yield* store.getThread(threadId);
      if (before.role === "dream") return yield* refuse("a dream's session opens only for its run");
      if (before.awaitingMachine !== undefined) return yield* refuse(AWAITS_MACHINE);
      if (!(yield* checkouts.present(before.checkout.path))) {
        return yield* refuse(missingThreadFolder(before.checkout.path));
      }
      return yield* locked(
        rt,
        Effect.gen(function* () {
          if (rt.closing || rt.status === "ended") return yield* refuse("the thread is closed");
          if (rt.session !== undefined || rt.status === "starting" || rt.reopening) {
            return "open" as const;
          }
          if (rt.reserved) return yield* refuse("its worktree is being worked on");
          if (rt.queue.length > 0 || rt.launch !== undefined) {
            return yield* refuse("a message waits to be sent; sending it starts the session");
          }
          const thread = yield* store.getThread(threadId);
          if (thread.parked) return yield* refuse(ARCHIVED_FIRST);
          yield* openSession(rt, thread).pipe(
            Effect.catchTag("AgentUnavailable", (e) => failUnavailable(rt, e)),
          );
          return "starting" as const;
        }),
      );
    }),
  mcpConfigChanged: (change) =>
    switchConfigLock.withPermits(1)(
      Effect.gen(function* () {
        if (change.always !== true && !restartOnMcpChangeOn(yield* store.getSettings)) return [];
        const held = (yield* store.listThreads).find(
          (thread) =>
            thread.sessionSwitch !== undefined &&
            (thread.sessionSwitch.previous.agent === change.agent ||
              thread.sessionSwitch.target.agent === change.agent),
        );
        if (held !== undefined) {
          yield* hub.publish({
            type: "notify",
            kind: "info",
            threadId: held.id,
            title: "Session refresh waits for the orchestrator switch",
            body: "Your configuration was saved. Retry session refresh once the orchestrator switch is resolved.",
          });
          return [];
        }
        const reached: Array<{ readonly rt: Runtime; readonly thread: Thread }> = [];
        for (const rt of Array.from(runtimes.values())) {
          const live = rt.session !== undefined || rt.reopening || rt.status === "starting";
          if (!live || rt.closing || rt.status === "ended") continue;
          const thread = yield* store.getThread(rt.threadId).pipe(Effect.option);
          if (Option.isNone(thread)) continue;
          const agent = rt.agent ?? thread.value.model.agent;
          const folder = effectiveCheckout(thread.value).path;
          if (!mcpChangeReaches(change, { threadId: rt.threadId, agent, folder })) continue;
          reached.push({ rt, thread: thread.value });
        }
        const host =
          change.sessionOnly === true
            ? Option.none()
            : yield* hosts.get(change.agent).pipe(Effect.option);
        if (Option.isSome(host) && host.value.reloadAllConfig !== undefined) {
          yield* host.value.reloadAllConfig;
        } else if (change.sessionOnly !== true) {
          const profiles = new Map(
            reached.map(({ rt, thread }) => [
              `${rt.agent ?? thread.model.agent}:${thread.model.profileId ?? ""}`,
              [rt.agent ?? thread.model.agent, thread.model.profileId] as const,
            ]),
          );
          for (const [agent, profileId] of profiles.values()) {
            yield* reloadHostConfig(agent, profileId);
          }
        }
        for (const { rt } of reached) {
          yield* locked(
            rt,
            Effect.gen(function* () {
              yield* setPendingRestart(rt, "mcpConfig");
              yield* restartIfPending(rt);
            }),
          );
        }
        if (reached.length > 0) {
          yield* Effect.logInfo("sessions restart once idle for an MCP config change").pipe(
            Effect.annotateLogs({ agent: change.agent, threads: reached.length }),
          );
        }
        return reached.map(({ rt }) => rt.threadId);
      }),
    ),
  freshSession: (threadId, model, options) =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      const before = yield* locked(
        rt,
        Effect.gen(function* () {
          const thread = yield* store.getThread(threadId);
          if (thread.sessionSwitch !== undefined)
            return yield* new InvalidState({
              threadId,
              message: "Resolve the orchestrator switch before starting a fresh session.",
            });
          const refuse = (message: string) =>
            new InvalidState({ message, threadId, status: rt.status });
          if (rt.closing) return yield* refuse("the thread is closing");
          const free = rt.status === "idle" || rt.status === "cold" || rt.status === "error";
          if (rt.turn !== undefined || !free) {
            return yield* refuse("a fresh session has to wait until the agent is idle");
          }
          if (thread.forkedFrom !== undefined && options?.carryTurns !== true) {
            return yield* refuse("a fork reopens from its source, so it can't start afresh");
          }
          yield* setStatus(rt, "starting");
          return thread;
        }),
      );
      const seed =
        options?.carryTurns === true
          ? yield* recentTurnsOf(
              store,
              rt,
              options.facts === undefined ? undefined : HANDOFF_LIMIT_TURNS_TOKENS,
            ).pipe(
              Effect.map((turns) =>
                turns === undefined
                  ? undefined
                  : renderFreshOn(
                      before.model.agent,
                      (model ?? before.model).agent,
                      turns,
                      options.facts,
                    ),
              ),
              Effect.orElseSucceed(() => undefined),
            )
          : undefined;
      yield* stopSession(rt, "rewind");
      yield* locked(
        rt,
        Effect.gen(function* () {
          if (rt.closing) return;
          const thread = yield* store.updateThread(threadId, (t) => {
            const { agentSessionId, agentSessionUnused, codexHome, forkedFrom, ...own } = t;
            void agentSessionId;
            void agentSessionUnused;
            void codexHome;
            const rest: Thread = {
              ...own,
              ...(forkedFrom?.threadId === undefined
                ? {}
                : { forkedFrom: { threadId: forkedFrom.threadId } }),
            };
            if (model === undefined) return rest;
            if (options?.dropBackup && rest.limitWait?.backup && !rest.limitWait.cancelled) {
              const { backup: _, ...limitWait } = rest.limitWait;
              return { ...rest, limitWait, model };
            }
            if (
              !options?.clearWait ||
              !rest.limitWait ||
              !waitOnAccount(rest.limitWait, accountOf(t.model))
            )
              return { ...rest, model };
            const { limitWait: _, ...cleared } = rest;
            return { ...cleared, model };
          });
          if (options?.clearWait && rt.limitWait !== undefined && thread.limitWait === undefined)
            yield* finishWaitSwitch(rt, rt.limitWait, thread);
          if (options?.dropBackup && rt.limitWait?.backup && thread.limitWait !== undefined) {
            rt.limitWait = thread.limitWait;
            yield* scheduleWait(threadId, thread.limitWait);
          }
          yield* publishUpsert(thread);
          rt.usage = undefined;
          rt.lostSession = seed;
          yield* openSession(rt, thread).pipe(
            Effect.catchTag("AgentUnavailable", (e) => failUnavailable(rt, e)),
          );
        }),
      );
      return before.agentSessionId;
    }).pipe(
      Effect.onError(() =>
        Effect.suspend(() => {
          const rt = runtimes.get(threadId);
          if (rt === undefined) return Effect.void;
          return locked(
            rt,
            Effect.gen(function* () {
              if (
                !rt.closing &&
                rt.status === "starting" &&
                !FiberMap.hasUnsafe(sessions, threadId)
              )
                yield* setStatus(rt, "cold");
            }),
          );
        }),
      ),
    ),
});
