import { personKey } from "../../embedding/person.ts";
import { readableByOfWorkspace } from "../../embedding/readable-by.ts";
import {
  InvalidState,
  type OrchestrationPause,
  type PauseReason,
  type Thread,
  type ThreadId,
  type WorkspaceState,
  type WorkspaceId,
  inlineText,
} from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import { ofThread } from "../../persistence/words-sources.ts";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import { clockText, pauseResumePlan, spanText } from "../../runtime/limit-wait.ts";
import { dueAtPause } from "../worker-questions.ts";
import { readOutbox as readStoredOutbox, type PauseResume } from "../outbox.ts";
import {
  OUTBOX_UNREADABLE_DETAIL,
  workersOf,
  recoverablePause,
  userCanPause,
  CHARTER_MOVED,
  heldByUser,
  type OrchestrationKit,
} from "./kit.ts";
import type { OrchestrationShape } from "./shape.ts";
import type { Features } from "./features.ts";
import type { HandoffPart } from "./handoff.ts";
import { makeRecovery, type Wake } from "./recovery.ts";

/** The `sendNotice` key of what a worker the user's pause stopped is told as it resumes. */
export const PAUSE_RESUME_KEY = "pause-resume";
const pauseResumeText = (entry: PauseResume) =>
  `The user paused this workspace at ${clockText(entry.pausedAt)} and resumed it at ${clockText(entry.resumedAt)}. You were asked to stop while it was paused, and nothing was cut off. Continue where you left off.`;

/** What pauses take from the rest of the service. */
export interface PausesDeps {
  readonly cancelDelivery: (
    workspaceId: WorkspaceId,
    orchestratorId: ThreadId | undefined,
  ) => Effect.Effect<void>;
  readonly wake: Wake;
  readonly armAlarms: (workspaceId: WorkspaceId) => Effect.Effect<void>;
  readonly noteForNextDigest: Features["noteForNextDigest"];
  readonly armLimitResume: (workspaceId: WorkspaceId) => Effect.Effect<void>;
  readonly abandonHandoff: HandoffPart["abandonHandoff"];
}

/** Pausing, recovery and resuming a workspace. */
export const makePauses = (kit: OrchestrationKit, deps: PausesDeps) => {
  const {
    store,
    findWorkspace,
    outboxLock,
    setAside,
    unreadableSignalled,
    pauseFence,
    workspacesChanged,
    orchestrationChanged,
    recovering,
    hub,
    signals,
    findThread,
    runtimes,
    updateOutbox,
    pauseResumeTimers,
    readOutbox,
    orchestratorState,
    listeningWorkspace,
    releaseSetAside,
  } = kit;
  const { cancelDelivery, wake, armAlarms, noteForNextDigest, armLimitResume, abandonHandoff } =
    deps;
  const recovery = makeRecovery(kit, { wake, armAlarms });
  const { armRecovery, endRecovery } = recovery;

  const quarantineOutbox = (workspaceId: WorkspaceId) =>
    Effect.gen(function* () {
      const before = readStoredOutbox(yield* store.getOutbox(workspaceId));
      const kept = before._tag === "read" && before.setAside !== undefined;
      if (before._tag !== "unreadable" && !kept) return;
      const state = yield* findWorkspace(workspaceId);
      if (state?.paused?.detail !== OUTBOX_UNREADABLE_DETAIL) {
        yield* pause(workspaceId, "deliveryFailed", OUTBOX_UNREADABLE_DETAIL, "any");
      }
      yield* outboxLock.withLock(
        workspaceId,
        Effect.gen(function* () {
          yield* setAside(workspaceId, yield* store.getOutbox(workspaceId));
        }),
      );
      unreadableSignalled.delete(workspaceId);
    });

  const STOPPED_ON_ERROR_NEXT =
    "Sort that out, then resume it from its chat. Gram also tries again by itself, at most 8 hours apart.";

  const PAUSE_TITLES: Record<PauseReason, string> = {
    user: "Orchestration paused",
    parked: "Orchestration paused: the orchestrator is parked",
    deliveryFailed: "Orchestration paused: the orchestrator couldn't be reached",
  };

  const pause = (
    workspaceId: WorkspaceId,
    reason: PauseReason,
    detail?: string,
    replaces?: PauseReason | "any",
    retries = false,
  ) =>
    Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis;
      let taken = false;
      const state = yield* pauseFence.withLock(
        workspaceId,
        store
          .updateWorkspace(workspaceId, (current) => {
            if (
              current.paused !== undefined &&
              replaces !== "any" &&
              current.paused.reason !== replaces &&
              !(reason === "user" && userCanPause(current.paused))
            ) {
              return current;
            }
            taken = true;
            return {
              ...current,
              paused: {
                reason,
                ...(detail === undefined ? {} : { detail }),
                at,
                ...(retries ? { retries } : {}),
              },
            };
          })
          .pipe(Effect.orElseSucceed(() => undefined)),
      );
      if (state === undefined || !taken) return;
      yield* afterPause(workspaceId, state, reason, detail, at);
    });

  const forwardQuestionsInTriageToTheUser = (workspaceId: WorkspaceId, at: number) =>
    Effect.gen(function* () {
      const due = yield* updateOutbox(workspaceId, (outbox) => dueAtPause(outbox, at));
      for (const questionId of due)
        yield* signals.offer({ type: "questionDue", workspaceId, questionId });
    }).pipe(Effect.ignore);

  const afterPause = (
    workspaceId: WorkspaceId,
    state: WorkspaceState,
    reason: PauseReason,
    detail: string | undefined,
    at: number,
  ) =>
    Effect.gen(function* () {
      const holder = state.workspace.orchestratorThreadId;
      yield* cancelDelivery(workspaceId, holder);
      yield* store.appendOrchestrationEvent(workspaceId, {
        at,
        kind: "pause",
        data: { reason, ...(detail === undefined ? {} : { detail }) },
      });
      yield* Effect.logInfo("orchestration paused").pipe(
        Effect.annotateLogs({ workspaceId, reason }),
      );
      if (reason === "user") {
        yield* endRecovery(workspaceId);
        yield* haltWorkspace(workspaceId);
      }
      yield* forwardQuestionsInTriageToTheUser(workspaceId, at);
      yield* workspacesChanged;
      yield* orchestrationChanged(workspaceId);
      if (reason === "user" || reason === "parked") return;
      const recoverable = state.paused !== undefined && recoverablePause(state.paused);
      const told = recoverable && recovering.has(workspaceId);
      if (recoverable) yield* armRecovery(workspaceId);
      else if (recovering.has(workspaceId)) yield* endRecovery(workspaceId);
      if (told) return;
      const stoppedOn =
        !recoverable || holder === undefined ? undefined : yield* findThread(holder);
      const error = stoppedOn?.lastError?.text;
      const title =
        detail === OUTBOX_UNREADABLE_DETAIL
          ? "Orchestration paused: its delivery state can't be read"
          : error === undefined
            ? PAUSE_TITLES[reason]
            : "Orchestration paused: the orchestrator stopped on an error";
      const body = error === undefined ? detail : `${error} ${STOPPED_ON_ERROR_NEXT}`;
      const notice = {
        type: "notify" as const,
        kind: "needsInput" as const,
        title: `${title} (${state.workspace.name})`,
        ...(body === undefined ? {} : { body }),
        ...(holder === undefined ? {} : { threadId: holder }),
      };
      const reader = readableByOfWorkspace(workspaceId, holder);
      yield* reader === undefined ? hub.publish(notice) : hub.publishTo(personKey(reader), notice);
    });

  const haltWorkspace = (workspaceId: WorkspaceId) =>
    Effect.gen(function* () {
      yield* FiberMap.remove(pauseResumeTimers, workspaceId);
      const stillResuming = yield* updateOutbox(workspaceId, (outbox) => {
        if (outbox.resuming === undefined) return [outbox, []];
        const { resuming, ...rest } = outbox;
        return [rest, resuming.filter((each) => each.stopped).map((each) => each.threadId)];
      });
      const state = yield* findWorkspace(workspaceId);
      if (state === undefined) return;
      const threads = yield* store.listThreads;
      const { workers: memos } = yield* readOutbox(workspaceId);
      const now = yield* Clock.currentTimeMillis;
      const holder = state.workspace.orchestratorThreadId;
      const handingOff = (yield* readOutbox(workspaceId)).handoff !== undefined;
      const targets = [
        ...threads.filter(
          (thread) => thread.id === holder && !handingOff && thread.sessionSwitch === undefined,
        ),
        ...workersOf(threads, state).filter(
          (worker) => !worker.parked && !heldByUser(memos[worker.id], now),
        ),
      ];
      const stopped = [...stillResuming];
      for (const thread of targets) {
        const status = yield* runtimes
          .status(thread.id)
          .pipe(Effect.orElseSucceed(() => "cold" as const));
        if (status === "idle" || status === "cold" || status === "error" || status === "ended") {
          continue;
        }
        const turnOpen = yield* runtimes
          .stopAtToolBoundary(thread.id)
          .pipe(
            Effect.catch((e) =>
              Effect.logWarning("a paused workspace's thread couldn't be stopped").pipe(
                Effect.annotateLogs({ threadId: thread.id, error: e.message }),
                Effect.as(false),
              ),
            ),
          );
        if (turnOpen && !stopped.includes(thread.id)) stopped.push(thread.id);
      }
      if (stopped.length === 0) return;
      yield* store
        .updateWorkspace(workspaceId, (current) =>
          current.paused?.reason === "user"
            ? { ...current, paused: { ...current.paused, stopped } }
            : current,
        )
        .pipe(Effect.ignore);
    });

  const planPauseResume = (workspaceId: WorkspaceId, ended: OrchestrationPause) =>
    Effect.gen(function* () {
      const state = yield* findWorkspace(workspaceId);
      if (state === undefined) return;
      const now = yield* Clock.currentTimeMillis;
      const holder = state.workspace.orchestratorThreadId;
      const workers = workersOf(yield* store.listThreads, state).filter((worker) => !worker.parked);
      const stoppedIds = ended.stopped ?? [];
      const stopped = stoppedIds.flatMap((id) => workers.find((worker) => worker.id === id) ?? []);
      const waiting: Array<Thread> = [];
      const free: Array<Thread> = [];
      for (const worker of workers) {
        if (stoppedIds.includes(worker.id)) continue;
        ((yield* store.listQueue(worker.id)).length > 0 ? waiting : free).push(worker);
      }
      const order = [...stopped, ...waiting];
      const plan = pauseResumePlan(
        order.map((worker) => worker.id),
        now,
      );
      const entries: Array<PauseResume> = order.map((worker) => ({
        threadId: worker.id,
        at: plan.get(worker.id)!,
        ...(stoppedIds.includes(worker.id) ? { stopped: true as const } : {}),
        pausedAt: ended.at,
        resumedAt: now,
      }));
      yield* updateOutbox(workspaceId, (outbox) => {
        const { resuming: _, ...rest } = outbox;
        return [entries.length === 0 ? rest : { ...rest, resuming: entries }, undefined];
      });
      const parts = [
        `The user paused orchestration at ${clockText(ended.at)} and resumed it at ${clockText(now)} (${spanText(now - ended.at)}).`,
      ];
      if (holder !== undefined && stoppedIds.includes(holder)) {
        parts.push(
          "Your own turn was asked to stop when the pause began; continue where you left off.",
        );
      }
      const when = (list: ReadonlyArray<Thread>) =>
        list
          .map((worker) => `${inlineText(worker.title)} at ${clockText(plan.get(worker.id)!)}`)
          .join(", ");
      if (stopped.length > 0) {
        parts.push(
          `The pause stopped ${stopped.length === 1 ? "1 worker" : `${stopped.length} workers`} mid-turn. They resume on their own in batches, each told to continue where it left off: ${when(stopped)}.`,
        );
      }
      if (waiting.length > 0) {
        parts.push(`Input held for other workers goes in the same batches: ${when(waiting)}.`);
      }
      parts.push("Don't message them to resume; it happens by itself.");
      yield* noteForNextDigest(
        workspaceId,
        parts.join(" "),
        [],
        [...stopped, ...waiting].map((worker) => ofThread(worker.id)),
      );
      for (const worker of free) yield* runtimes.releaseQueue(worker.id);
      yield* armPauseResumes(workspaceId);
    });

  const letGoAfterPause = (entry: PauseResume) =>
    Effect.gen(function* () {
      const thread = yield* findThread(entry.threadId);
      if (thread === undefined || thread.parked) return;
      const memo =
        thread.workspaceId === undefined
          ? undefined
          : (yield* readOutbox(thread.workspaceId)).workers[thread.id];
      const theirs = heldByUser(memo, yield* Clock.currentTimeMillis);
      if (entry.stopped === true && thread.limitWait === undefined && !theirs) {
        yield* runtimes
          .sendNotice(thread.id, PAUSE_RESUME_KEY, { text: pauseResumeText(entry), wordsFrom: [] })
          .pipe(
            Effect.catch((e) =>
              Effect.logWarning("a resumed worker wasn't told to continue").pipe(
                Effect.annotateLogs({ threadId: thread.id, error: e.message }),
              ),
            ),
          );
      }
      yield* runtimes.releaseQueue(thread.id);
    });

  const armPauseResumes = (workspaceId: WorkspaceId) =>
    FiberMap.run(
      pauseResumeTimers,
      workspaceId,
      Effect.gen(function* () {
        for (;;) {
          const resuming = (yield* readOutbox(workspaceId)).resuming ?? [];
          if (resuming.length === 0) return;
          const now = yield* Clock.currentTimeMillis;
          const next = Math.min(...resuming.map((each) => each.at));
          if (next > now) {
            yield* Effect.sleep(Duration.millis(next - now));
            continue;
          }
          const due = yield* updateOutbox(workspaceId, (outbox) => {
            const all = outbox.resuming ?? [];
            const taken = all.filter((each) => each.at <= now);
            const left = all.filter((each) => each.at > now);
            const { resuming: _, ...rest } = outbox;
            return [left.length === 0 ? rest : { ...rest, resuming: left }, taken];
          });
          for (const entry of due) yield* letGoAfterPause(entry);
          if (due.length > 0) yield* orchestrationChanged(workspaceId);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("letting go of resumed workers failed").pipe(
            Effect.annotateLogs({ workspaceId, cause: Cause.pretty(cause) }),
          ),
        ),
      ),
    ).pipe(Effect.asVoid);

  const forgetStopped = (thread: Thread) =>
    Effect.gen(function* () {
      const workspaceId = thread.workspaceId;
      if (workspaceId === undefined) return;
      yield* store
        .updateWorkspace(workspaceId, (current) => {
          const stopped = current.paused?.stopped;
          if (stopped === undefined || !stopped.includes(thread.id)) return current;
          const kept = stopped.filter((id) => id !== thread.id);
          const { stopped: _, ...rest } = current.paused!;
          return { ...current, paused: kept.length === 0 ? rest : { ...rest, stopped: kept } };
        })
        .pipe(Effect.ignore);
      if ((yield* findWorkspace(workspaceId)) === undefined) return;
      yield* updateOutbox(workspaceId, (outbox) => {
        const resuming = outbox.resuming;
        if (resuming?.some((each) => each.threadId === thread.id && each.stopped) !== true) {
          return [outbox, undefined];
        }
        return [
          {
            ...outbox,
            resuming: resuming.map((each) => {
              if (each.threadId !== thread.id) return each;
              const { stopped: _, ...rest } = each;
              return rest;
            }),
          },
          undefined,
        ];
      });
    });

  const recordHeldStop = (thread: Thread) =>
    Effect.gen(function* () {
      const own = yield* orchestratorState(thread);
      const state = own ?? (yield* listeningWorkspace(thread));
      if (state?.paused?.reason !== "user") return;
      yield* store
        .updateWorkspace(state.workspace.id, (current) => {
          if (current.paused?.reason !== "user") return current;
          const stopped = current.paused.stopped ?? [];
          if (stopped.includes(thread.id)) return current;
          return { ...current, paused: { ...current.paused, stopped: [...stopped, thread.id] } };
        })
        .pipe(Effect.ignore);
    });

  const setPaused: OrchestrationShape["setPaused"] = (workspaceId, paused) =>
    Effect.gen(function* () {
      if (paused) {
        yield* store.getWorkspace(workspaceId);
        yield* pause(workspaceId, "user");
        return yield* store.getWorkspace(workspaceId);
      }
      let lifted: OrchestrationPause | undefined;
      const state = yield* store.updateWorkspace(workspaceId, (current) => {
        if (current.paused === undefined) return current;
        lifted = current.paused;
        const { paused: _, ...rest } = current;
        return rest;
      });
      if (lifted === undefined) return state;
      return yield* afterResume(workspaceId, state, lifted);
    });

  const afterResume = (
    workspaceId: WorkspaceId,
    state: WorkspaceState,
    lifted: OrchestrationPause,
  ) =>
    Effect.gen(function* () {
      yield* endRecovery(workspaceId);
      const holder = state.workspace.orchestratorThreadId;
      if (holder !== undefined) {
        yield* runtimes
          .updateThread(holder, (thread) => (thread.parked ? { ...thread, parked: false } : thread))
          .pipe(Effect.ignore);
      }
      const letGo = yield* releaseSetAside(workspaceId);
      yield* updateOutbox(workspaceId, (outbox) => [{ ...outbox, failures: 0 }, undefined]);
      yield* store.appendOrchestrationEvent(workspaceId, {
        at: yield* Clock.currentTimeMillis,
        kind: "resume",
        data: letGo ? { outbox: "startedOver" } : {},
      });
      if (lifted.reason === "user") yield* planPauseResume(workspaceId, lifted);
      yield* workspacesChanged;
      yield* orchestrationChanged(workspaceId);
      yield* wake(workspaceId, "the user resumed orchestration", true);
      yield* armAlarms(workspaceId);
      yield* armLimitResume(workspaceId);
      return state;
    });

  const launchUnlessPaused: OrchestrationShape["launchUnlessPaused"] = (workspaceId, launch) =>
    pauseFence.withLock(
      workspaceId,
      Effect.gen(function* () {
        const state = yield* findWorkspace(workspaceId);
        if (state === undefined || state.paused !== undefined) return undefined;
        return yield* launch;
      }),
    );

  const changePaused: OrchestrationShape["changePaused"] = (workspaceId, paused, audit) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const at = yield* Clock.currentTimeMillis;
        let lifted: OrchestrationPause | undefined;
        const done = yield* pauseFence.withLock(
          workspaceId,
          store.updateWorkspaceAudited(
            workspaceId,
            (current) => {
              if (paused ? !userCanPause(current.paused) : current.paused === undefined)
                return undefined;
              if (paused) return { ...current, paused: { reason: "user" as const, at } };
              lifted = current.paused;
              const { paused: _, ...rest } = current;
              return rest;
            },
            audit,
          ),
        );
        if (done === undefined) return yield* new InvalidState({ message: CHARTER_MOVED });
        if (paused) yield* afterPause(workspaceId, done.state, "user", undefined, at);
        else if (lifted !== undefined) yield* afterResume(workspaceId, done.state, lifted);
        return done;
      }),
    );

  const followPark = (workspaceId: WorkspaceId, holder: Thread) =>
    Effect.gen(function* () {
      const state = yield* findWorkspace(workspaceId);
      if (state === undefined) return;
      if (holder.parked) {
        if ((yield* readOutbox(workspaceId)).handoff !== undefined) {
          yield* abandonHandoff(workspaceId, holder.id, "The orchestrator was parked.");
        }
        if (state.paused === undefined) yield* pause(workspaceId, "parked");
      }
      if (!holder.parked && state.paused?.reason === "parked") {
        yield* setPaused(workspaceId, false).pipe(Effect.ignore);
      }
      yield* recovery.recoverOnChange(workspaceId);
    });

  return {
    ...recovery,
    quarantineOutbox,
    pause,
    armPauseResumes,
    forgetStopped,
    recordHeldStop,
    setPaused,
    launchUnlessPaused,
    changePaused,
    followPark,
  };
};

/** What `makePauses` makes, for the parts whose `deps` take some of it. */
export type Pauses = ReturnType<typeof makePauses>;
