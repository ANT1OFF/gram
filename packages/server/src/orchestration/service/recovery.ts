import type { Thread, WorkspaceId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import { accountOf, limitClearedBy } from "../../runtime/limit-wait.ts";
import type { WorkerFacts } from "../ledger.ts";
import type { PendingReason } from "../rules.ts";
import { recoverablePause, type OrchestrationKit } from "./kit.ts";

/**
 * How long a pause of an orchestrator that failed waits before each look at whether it can be
 * reached again, and the pause lifted; the last repeats for as long as it can't. A look starts a
 * server that was stopped meanwhile, so the waits grow until one that can't recover costs little.
 */
export const RECOVERY_DELAYS: ReadonlyArray<Duration.Duration> = [
  Duration.minutes(1),
  Duration.minutes(2),
  Duration.minutes(5),
  Duration.minutes(10),
  Duration.minutes(30),
  Duration.hours(1),
  Duration.hours(2),
  Duration.hours(4),
  Duration.hours(8),
];
/**
 * How long an orchestrator whose agent can't run its model is left alone before a look tries it
 * again. Another try starts the agent only to be refused the same way, until someone picks another
 * model or the model is granted.
 */
export const MODEL_ERROR_REST_MS = Duration.toMillis(Duration.days(1));

const FORGET_TRY_AFTER_MS = Duration.toMillis(Duration.days(1));

/** Wakes a workspace's orchestrator with a digest (`Digests.wake`). */
export type Wake = (
  workspaceId: WorkspaceId,
  reason: string,
  withoutDiff?: boolean,
  about?: Omit<PendingReason, "reason">,
) => Effect.Effect<void>;

/** What recovery takes from the rest of the service. */
export interface RecoveryDeps {
  readonly wake: Wake;
  readonly armAlarms: (workspaceId: WorkspaceId) => Effect.Effect<void>;
}

const modelOf = ({ model }: Thread): string =>
  JSON.stringify([model.agent, model.model, model.profileId, model.variant]);

const restsOnModelUntil = (error: Thread["lastError"], now: number): number | undefined => {
  if (error?.kind !== "modelUnavailable" || error.retryable) return undefined;
  const until = error.at + MODEL_ERROR_REST_MS;
  return now < until ? until : undefined;
};

/** Lifting an in-error pause by itself: at growing waits, or once what stopped it has changed. */
export const makeRecovery = (kit: OrchestrationKit, { wake, armAlarms }: RecoveryDeps) => {
  const {
    store,
    findWorkspace,
    workspacesChanged,
    orchestrationChanged,
    recovering,
    recoveryTimers,
    signals,
    selfResumed,
    findThread,
    runtimes,
    updateOutbox,
    limitReadings,
    wakeClock,
  } = kit;
  const stoppedOn = new Map<
    WorkspaceId,
    { readonly model: string; readonly errored: boolean; readonly parked: boolean }
  >();
  const lookedEarly = new Set<WorkspaceId>();

  const holderOf = (workspaceId: WorkspaceId) =>
    Effect.gen(function* () {
      const state = yield* findWorkspace(workspaceId);
      if (state?.paused === undefined || !recoverablePause(state.paused)) return undefined;
      const holder = state.workspace.orchestratorThreadId;
      return holder === undefined ? undefined : yield* findThread(holder);
    });

  const noteStop = (workspaceId: WorkspaceId, thread: Thread) =>
    Effect.sync(
      () =>
        void stoppedOn.set(workspaceId, {
          model: modelOf(thread),
          errored: thread.lastError !== undefined,
          parked: thread.parked,
        }),
    );

  const armRecovery = (workspaceId: WorkspaceId, lookAt?: number) =>
    Effect.gen(function* () {
      const looks = recovering.get(workspaceId) ?? 0;
      recovering.set(workspaceId, looks);
      const thread = yield* holderOf(workspaceId);
      if (thread !== undefined) yield* noteStop(workspaceId, thread);
      const delay = RECOVERY_DELAYS[looks] ?? RECOVERY_DELAYS.at(-1)!;
      const at = lookAt ?? (yield* Clock.currentTimeMillis) + Duration.toMillis(delay);
      yield* updateOutbox(workspaceId, (outbox) => [
        { ...outbox, recovery: { looks, at } },
        undefined,
      ]);
      yield* FiberMap.run(
        recoveryTimers,
        workspaceId,
        wakeClock
          .until(`recovery:${workspaceId}`, at)
          .pipe(Effect.andThen(signals.offer({ type: "recoveryDue", workspaceId }))),
      );
    }).pipe(Effect.asVoid);

  const endRecovery = (workspaceId: WorkspaceId) =>
    Effect.gen(function* () {
      recovering.delete(workspaceId);
      selfResumed.delete(workspaceId);
      stoppedOn.delete(workspaceId);
      lookedEarly.delete(workspaceId);
      yield* FiberMap.remove(recoveryTimers, workspaceId);
      yield* updateOutbox(workspaceId, (outbox) => {
        if (outbox.recovery === undefined) return [outbox, undefined];
        const { recovery: _, ...rest } = outbox;
        return [rest, undefined];
      });
    });

  const resumeRecovery = (workspaceId: WorkspaceId, paused: boolean) =>
    Effect.gen(function* () {
      const kept = yield* updateOutbox(workspaceId, (outbox) => [outbox, outbox.recovery]);
      if (paused) {
        recovering.set(workspaceId, kept?.looks ?? 0);
        yield* armRecovery(workspaceId, kept?.at);
      } else if (kept !== undefined) {
        if ((yield* Clock.currentTimeMillis) - kept.at > FORGET_TRY_AFTER_MS)
          return yield* endRecovery(workspaceId);
        recovering.set(workspaceId, kept.looks);
        selfResumed.add(workspaceId);
      }
    });

  const look = (workspaceId: WorkspaceId, changed = false) =>
    Effect.gen(function* () {
      const thread = yield* holderOf(workspaceId);
      if (thread === undefined) return yield* endRecovery(workspaceId);
      if (thread.parked) return yield* noteStop(workspaceId, thread);
      const restsUntil = restsOnModelUntil(thread.lastError, yield* Clock.currentTimeMillis);
      if (restsUntil !== undefined && !changed) return yield* armRecovery(workspaceId, restsUntil);
      const status = yield* runtimes
        .status(thread.id)
        .pipe(Effect.orElseSucceed((): WorkerFacts["status"] => "cold"));
      if (status === "ended") return yield* endRecovery(workspaceId);
      const looks = (recovering.get(workspaceId) ?? 0) + 1;
      recovering.set(workspaceId, looks);
      let lifted = false;
      yield* store
        .updateWorkspace(workspaceId, (current) => {
          if (current.paused?.reason !== "deliveryFailed") return current;
          lifted = true;
          const { paused: _, ...rest } = current;
          return rest;
        })
        .pipe(Effect.orElseSucceed(() => undefined));
      if (!lifted) return yield* endRecovery(workspaceId);
      selfResumed.add(workspaceId);
      stoppedOn.delete(workspaceId);
      yield* FiberMap.remove(recoveryTimers, workspaceId);
      const at = yield* Clock.currentTimeMillis;
      yield* updateOutbox(workspaceId, (outbox) => [
        { ...outbox, failures: 0, recovery: { looks, at } },
        undefined,
      ]);
      yield* store.appendOrchestrationEvent(workspaceId, {
        at,
        kind: "resume",
        data: { by: "recovery" },
      });
      yield* Effect.logInfo("orchestration resuming by itself").pipe(
        Effect.annotateLogs({ workspaceId, looks }),
      );
      yield* workspacesChanged;
      yield* orchestrationChanged(workspaceId);
      yield* wake(workspaceId, "the orchestrator could be reached again", true);
      yield* armAlarms(workspaceId);
    });

  const onRecoveryDue = (workspaceId: WorkspaceId, changed = false) =>
    Effect.suspend(() => {
      lookedEarly.delete(workspaceId);
      return look(workspaceId, changed);
    });

  const startOver = (workspaceId: WorkspaceId) =>
    Effect.suspend(() => {
      recovering.set(workspaceId, 0);
      return onRecoveryDue(workspaceId, true);
    });

  const recoverOnChange = (workspaceId: WorkspaceId) =>
    Effect.gen(function* () {
      const before = stoppedOn.get(workspaceId);
      if (before === undefined) return;
      const thread = yield* holderOf(workspaceId);
      if (thread === undefined || thread.parked) return;
      const changed =
        before.parked ||
        before.model !== modelOf(thread) ||
        (before.errored && thread.lastError === undefined);
      if (changed) yield* startOver(workspaceId);
    });

  const recoverAll = Effect.suspend(() =>
    Effect.forEach([...stoppedOn.keys()], startOver, { discard: true }),
  );

  const recoverAtHeadroom = (workspaceId: WorkspaceId) =>
    Effect.gen(function* () {
      if (Option.isNone(limitReadings) || lookedEarly.has(workspaceId)) return;
      const thread = yield* holderOf(workspaceId);
      const error = thread?.lastError;
      if (thread === undefined || error?.kind !== "rateLimit") return;
      if (thread.parked || thread.limitWait?.cancelled === true) return;
      const now = yield* Clock.currentTimeMillis;
      const readings = (yield* limitReadings.value.current).map((record) => ({
        ...record,
        accountScope: undefined,
      }));
      if (!limitClearedBy(readings, accountOf(thread.model), error.at, now)) return;
      yield* Effect.logInfo("the limit that stopped the orchestrator no longer applies").pipe(
        Effect.annotateLogs({ workspaceId }),
      );
      lookedEarly.add(workspaceId);
      yield* look(workspaceId);
    });

  return {
    armRecovery,
    endRecovery,
    resumeRecovery,
    onRecoveryDue,
    recoverOnChange,
    recoverAll,
    recoverAtHeadroom,
  };
};
