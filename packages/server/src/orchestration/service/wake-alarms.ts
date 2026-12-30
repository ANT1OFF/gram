import {
  type StoredWakeCondition,
  WAKES_PER_THREAD_MAX,
  WAKE_NOTE_MAX,
  type PrStatus,
  DEFAULT_PR_WAKE_EVENTS,
  prRefText,
  type ThreadId,
  type WorkspaceId,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import { randomUUID } from "node:crypto";
import { isBadgeOf } from "../../git/extra-prs.ts";
import { redactText } from "../../logging/redact.ts";
import { conditionWakeOf, type WakeConditionHost } from "../../wakes/conditions.ts";
import { prWakeFields, prWakeWatches } from "../../wakes/thread-wakes.ts";
import {
  armWakeAhead,
  disarmWake,
  preWakeKey,
  type MachinePreWakeShape,
} from "../../host/pre-wake.ts";
import { carrying, ofThread, wakeWords, wordsOfOpenTurn } from "../../persistence/words-sources.ts";
import { withoutWakes, type StoredWake } from "../outbox.ts";
export { preWakeOrOff } from "../../host/pre-wake.ts";
import {
  conditionWakeReason,
  conditionWakeText,
  refusal,
  nextPrWatchSeen,
  prWakeDueAt,
  prWakeEventOf,
  prWakeText,
  type PrWakeFired,
  wakeDueText,
} from "../rules.ts";
import {
  toolError,
  pausedFeatureOf,
  type OrchestrationKit,
  underKeysOf,
  callerKey,
} from "./kit.ts";
import type { OrchestrationShape } from "./shape.ts";
import type { Digests } from "./digests.ts";

/** What scheduled wakes take from the rest of the service. */
export interface WakeAlarmsDeps {
  readonly wake: Digests["wake"];
  /** Asks for a wake's thread's machine ahead of it. */
  readonly preWake: MachinePreWakeShape;
}

/** Scheduled wakes and the PR watches behind them. */
export const makeWakeAlarms = (kit: OrchestrationKit, deps: WakeAlarmsDeps) => {
  const {
    authorityOf,
    findThread,
    listeningWorkspace,
    wakeAlarms,
    wakeClock,
    signals,
    readOutbox,
    publisher,
    updateOutbox,
    store,
    workerWorkspaces,
    findWorkspace,
    orchestrationChanged,
    wakeLock,
    runtimes,
  } = kit;
  const { wake, preWake } = deps;

  const WAKE_RETRY = Duration.minutes(1);
  const NO_WAKE =
    "Only an orchestrator, or a worker its orchestrator still listens to, can set a wake here.";

  const wakeWorkspace = (tool: string, callerId: ThreadId) =>
    Effect.gen(function* () {
      const authority = yield* authorityOf(callerId);
      if (authority !== undefined) return authority.state;
      const thread = yield* findThread(callerId);
      const state = thread === undefined ? undefined : yield* listeningWorkspace(thread);
      if (state === undefined) return yield* toolError(tool, refusal("no_authority", NO_WAKE));
      return state;
    });

  const keepsWakesOf: OrchestrationShape["keepsWakesOf"] = (callerId) =>
    wakeWorkspace("schedule_wake", callerId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

  const armAlarm = (
    workspaceId: WorkspaceId,
    alarm: StoredWake,
    after?: Duration.Duration,
    fired?: PrWakeFired,
  ) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (after === undefined && fired === undefined) {
        const current = Effect.map(readOutbox(workspaceId), (outbox) =>
          outbox.wakes?.find((each) => each.id === alarm.id),
        );
        yield* armWakeAhead({ alarms: wakeAlarms, timers: wakeClock, preWake }, alarm, current);
      }
      yield* FiberMap.run(
        wakeAlarms,
        alarm.id,
        wakeClock
          .until(
            `workspace-wake:${alarm.id}`,
            after === undefined ? alarm.at : now + Duration.toMillis(after),
          )
          .pipe(
            Effect.andThen(
              signals.offer({
                type: "wakeAlarm",
                workspaceId,
                wakeId: alarm.id,
                ...(fired === undefined ? {} : { fired }),
              }),
            ),
          ),
      );
    });

  const syncPrWatches = (workspaceId: WorkspaceId) =>
    readOutbox(workspaceId).pipe(
      Effect.flatMap((outbox) =>
        publisher.watchPrs(`orchestration ${workspaceId}`, prWakeWatches(outbox.wakes ?? [])),
      ),
    );

  const checkPrWake = (workspaceId: WorkspaceId, alarm: StoredWake, badge: PrStatus) =>
    Effect.gen(function* () {
      if (alarm.onPr === undefined || alarm.fired !== undefined || !isBadgeOf(badge, alarm.onPr))
        return;
      const fired = prWakeEventOf(alarm.seen, badge, alarm.on ?? DEFAULT_PR_WAKE_EVENTS);
      if (fired !== undefined) {
        yield* updateOutbox(workspaceId, (outbox) => [
          {
            ...outbox,
            wakes: (outbox.wakes ?? []).map((each) =>
              each.id === alarm.id && each.fired === undefined ? { ...each, fired } : each,
            ),
          },
          undefined,
        ]);
        return yield* armAlarm(workspaceId, alarm, Duration.zero, fired);
      }
      const seen = nextPrWatchSeen(alarm.seen, badge);
      if (JSON.stringify(seen) === JSON.stringify(alarm.seen)) return;
      yield* updateOutbox(workspaceId, (outbox) => [
        (outbox.wakes ?? []).some((each) => each.id === alarm.id)
          ? {
              ...outbox,
              wakes: (outbox.wakes ?? []).map((each) =>
                each.id === alarm.id ? { ...each, seen } : each,
              ),
            }
          : outbox,
        undefined,
      ]);
    });

  const onWatchedPr = (badge: PrStatus) =>
    Effect.gen(function* () {
      for (const state of yield* store.listWorkspaces) {
        for (const alarm of (yield* readOutbox(state.workspace.id)).wakes ?? []) {
          yield* checkPrWake(state.workspace.id, alarm, badge);
        }
      }
      for (const [threadId] of workerWorkspaces) {
        const thread = yield* findThread(threadId);
        if ((thread?.boundPr?.dependsOn ?? []).some((each) => isBadgeOf(badge, each))) {
          yield* signals.offer({ type: "dragCheck", threadId });
        }
      }
    });

  const armAlarms = (workspaceId: WorkspaceId) =>
    Effect.gen(function* () {
      const wakes = (yield* readOutbox(workspaceId)).wakes ?? [];
      for (const alarm of wakes) {
        if (alarm.fired !== undefined) {
          yield* armAlarm(workspaceId, alarm, Duration.zero, alarm.fired);
          continue;
        }
        if (alarm.conditionState?.fired !== undefined) {
          yield* armAlarm(workspaceId, alarm, Duration.zero);
          continue;
        }
        yield* armAlarm(workspaceId, alarm);
        const badge =
          alarm.onPr === undefined ? undefined : yield* publisher.watchedBadge(alarm.onPr);
        if (badge !== undefined) yield* checkPrWake(workspaceId, alarm, badge);
      }
      yield* syncPrWatches(workspaceId);
    });

  const ownWakesWorkspace = (callerId: ThreadId) =>
    wakeWorkspace("cancel_wake", callerId).pipe(
      Effect.catch(() =>
        findThread(callerId).pipe(Effect.flatMap((thread) => findWorkspace(thread?.workspaceId))),
      ),
    );

  const pendingWakesOf: OrchestrationShape["pendingWakesOf"] = (callerId) =>
    Effect.gen(function* () {
      const state = yield* ownWakesWorkspace(callerId);
      if (state === undefined) return 0;
      const wakes = (yield* readOutbox(state.workspace.id)).wakes ?? [];
      return wakes.filter((each) => each.threadId === callerId).length;
    });

  const scheduleWake: OrchestrationShape["scheduleWake"] = (callerId, input, elsewhere = 0) =>
    Effect.gen(function* () {
      const tool = "schedule_wake";
      const state = yield* wakeWorkspace(tool, callerId);
      const workspaceId = state.workspace.id;
      const now = yield* Clock.currentTimeMillis;
      const due = prWakeDueAt(input, now);
      if (!due.ok) return yield* toolError(tool, due.reason);
      const alarm: StoredWake = {
        id: randomUUID(),
        threadId: callerId,
        at: due.at,
        note: redactText(input.note).slice(0, WAKE_NOTE_MAX),
        setAt: now,
        ...prWakeFields(input),
      };
      yield* store.keepWordsFor(wakeWords(alarm.id), yield* wordsOfOpenTurn(store, callerId));
      const taken = yield* updateOutbox(workspaceId, (outbox) => {
        const wakes = outbox.wakes ?? [];
        const pending = wakes.filter((each) => each.threadId === callerId).length + elsewhere;
        if (pending >= WAKES_PER_THREAD_MAX) {
          return [outbox, false];
        }
        return [{ ...outbox, wakes: [...wakes, alarm] }, true];
      });
      if (!taken) {
        return yield* toolError(
          tool,
          `You have ${WAKES_PER_THREAD_MAX} wakes pending already; cancel one with cancel_wake first.`,
        );
      }
      yield* armAlarm(workspaceId, alarm);
      yield* syncPrWatches(workspaceId);
      yield* orchestrationChanged(workspaceId);
      if (alarm.conditionState !== undefined) {
        yield* kit.conditions.nudge(alarm.conditionState.spec.kind);
      }
      const badge =
        alarm.onPr === undefined ? undefined : yield* publisher.watchedBadge(alarm.onPr);
      if (badge !== undefined) yield* checkPrWake(workspaceId, alarm, badge);
      return { id: alarm.id, at: new Date(alarm.at).toISOString() };
    });

  const cancelWake: OrchestrationShape["cancelWake"] = (callerId, id) =>
    underKeysOf(
      wakeLock,
      ownWakesWorkspace(callerId).pipe(
        Effect.map((state) => [state?.workspace.id ?? callerKey(callerId)]),
      ),
      Effect.gen(function* () {
        const state = yield* ownWakesWorkspace(callerId);
        if (state === undefined) {
          if (id === undefined) return { cancelled: 0 };
          return yield* toolError("cancel_wake", `No pending wake of yours has the id ${id}.`);
        }
        const workspaceId = state.workspace.id;
        const dropped = yield* updateOutbox(workspaceId, (outbox) => {
          const wakes = outbox.wakes ?? [];
          const gone = wakes.filter(
            (each) => each.threadId === callerId && (id === undefined || each.id === id),
          );
          return [withoutWakes(outbox, gone), gone];
        });
        if (id !== undefined && dropped.length === 0) {
          return yield* toolError("cancel_wake", `No pending wake of yours has the id ${id}.`);
        }
        for (const alarm of dropped) {
          yield* disarmWake(wakeAlarms, alarm.id);
          if (alarm.conditionState) yield* kit.conditions.nudge(alarm.conditionState.spec.kind);
        }
        if (dropped.length > 0) {
          yield* syncPrWatches(workspaceId);
          yield* orchestrationChanged(workspaceId);
        }
        return { cancelled: dropped.length };
      }),
    );

  const onWakeAlarm = (workspaceId: WorkspaceId, wakeId: string, firedNow?: PrWakeFired) =>
    wakeLock.withLock(
      workspaceId,
      Effect.gen(function* () {
        const alarm = (yield* readOutbox(workspaceId)).wakes?.find((each) => each.id === wakeId);
        if (alarm === undefined) return;
        const fired = alarm.fired ?? firedNow;
        const condition = alarm.conditionState;
        const now = yield* Clock.currentTimeMillis;
        if (fired === undefined && condition?.fired === undefined && now < alarm.at)
          return yield* armAlarm(workspaceId, alarm);
        yield* FiberMap.remove(wakeAlarms, preWakeKey(alarm.id));
        const state = yield* findWorkspace(workspaceId);
        const thread = yield* findThread(alarm.threadId);
        if (state !== undefined && state.workspace.orchestratorThreadId === alarm.threadId) {
          yield* updateOutbox(workspaceId, (outbox) =>
            (outbox.wakes ?? []).some((each) => each.id === alarm.id)
              ? [
                  {
                    ...withoutWakes(outbox, [alarm]),
                    dueWakes: [
                      ...(outbox.dueWakes ?? []),
                      { ...alarm, ...(fired === undefined ? {} : { fired }) },
                    ],
                  },
                  undefined,
                ]
              : [outbox, undefined],
          );
          if (condition && !condition.fired) yield* kit.conditions.nudge(condition.spec.kind);
          yield* syncPrWatches(workspaceId);
          yield* orchestrationChanged(workspaceId);
          return yield* wake(
            workspaceId,
            condition !== undefined
              ? conditionWakeReason(condition)
              : alarm.onPr === undefined
                ? "a wake you scheduled is due"
                : fired === undefined
                  ? `the wake you set on ${prRefText(alarm.onPr)} timed out`
                  : `a wake you set on ${prRefText(alarm.onPr)} fired (${fired.event})`,
            true,
          );
        }
        const listening = thread === undefined ? undefined : yield* listeningWorkspace(thread);
        if (thread !== undefined && listening?.workspace.id === workspaceId && !thread.parked) {
          if (listening.paused !== undefined || pausedFeatureOf(listening, thread)) return;
          const text =
            condition !== undefined
              ? conditionWakeText({ ...alarm, conditionState: condition })
              : alarm.onPr === undefined
                ? wakeDueText(alarm)
                : prWakeText({ ...alarm, onPr: alarm.onPr }, fired);
          const holds = (yield* store.wordsKeptFor(wakeWords(alarm.id))) ?? [ofThread(thread.id)];
          const delivered = yield* runtimes
            .sendNotice(thread.id, `wake:${alarm.id}`, { text, ...carrying(holds, thread.id) })
            .pipe(
              Effect.as(true),
              Effect.catch((e) =>
                Effect.logWarning("scheduled wake not delivered").pipe(
                  Effect.annotateLogs({ threadId: thread.id, error: e.message }),
                  Effect.as(e._tag !== "InvalidState"),
                ),
              ),
            );
          if (!delivered) return yield* armAlarm(workspaceId, alarm, WAKE_RETRY, fired);
          yield* store.keepWordsFor(wakeWords(alarm.id), undefined);
        }
        yield* updateOutbox(workspaceId, (outbox) => [withoutWakes(outbox, [alarm]), undefined]);
        if (condition && !condition.fired) yield* kit.conditions.nudge(condition.spec.kind);
        yield* syncPrWatches(workspaceId);
        yield* orchestrationChanged(workspaceId);
      }),
    );

  const conditionWakes = Effect.gen(function* () {
    const found: Array<{ readonly workspaceId: WorkspaceId; readonly alarm: StoredWake }> = [];
    for (const state of yield* store.listWorkspaces) {
      for (const alarm of (yield* readOutbox(state.workspace.id)).wakes ?? []) {
        if (alarm.conditionState !== undefined) {
          found.push({ workspaceId: state.workspace.id, alarm });
        }
      }
    }
    return found;
  });

  const updateCondition = (
    id: string,
    change: (state: StoredWakeCondition) => StoredWakeCondition,
  ): Effect.Effect<{ readonly workspaceId: WorkspaceId; readonly alarm: StoredWake } | undefined> =>
    Effect.gen(function* () {
      const owner = (yield* conditionWakes).find(({ alarm }) => alarm.id === id);
      if (owner === undefined) return undefined;
      const workspaceId = owner.workspaceId;
      return yield* updateOutbox<
        { readonly workspaceId: WorkspaceId; readonly alarm: StoredWake } | undefined
      >(workspaceId, (outbox) => {
        const found = (outbox.wakes ?? []).find((each) => each.id === id);
        const state = found?.conditionState;
        if (found === undefined || state === undefined || state.fired !== undefined) {
          return [outbox, undefined];
        }
        const alarm: StoredWake = { ...found, conditionState: change(state) };
        const wakes = (outbox.wakes ?? []).map((each) => (each.id === id ? alarm : each));
        return [
          { ...outbox, wakes },
          { workspaceId, alarm },
        ];
      });
    });

  const conditionHost: WakeConditionHost = {
    name: "workspace outboxes",
    pending: conditionWakes.pipe(
      Effect.map((found) => found.flatMap(({ alarm }) => conditionWakeOf(alarm) ?? [])),
    ),
    saveSeen: (id, seen) =>
      updateCondition(id, (state) => ({ ...state, seen })).pipe(Effect.asVoid),
    fire: (id, fired) =>
      Effect.gen(function* () {
        const updated = yield* updateCondition(id, (state) => ({ ...state, fired }));
        if (updated === undefined) return;
        yield* orchestrationChanged(updated.workspaceId);
        yield* armAlarm(updated.workspaceId, updated.alarm, Duration.zero);
      }),
  };

  return {
    conditionHost,
    keepsWakesOf,
    armAlarm,
    syncPrWatches,
    onWatchedPr,
    armAlarms,
    pendingWakesOf,
    scheduleWake,
    cancelWake,
    onWakeAlarm,
  };
};

/** What `makeWakeAlarms` makes, for the parts whose `deps` take some of it. */
export type WakeAlarms = ReturnType<typeof makeWakeAlarms>;
