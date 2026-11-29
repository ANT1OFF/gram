import { isOpenQuestion, type ThreadId, type WorkspaceId } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import {
  IDLE_OPEN_WORK_REASON,
  IDLE_OPEN_WORK_SWEEP_MS,
  idleOpenWorkNote,
  idleWithOpenWork,
} from "../idle-open-work.ts";
import { emptyWorkerMemo, withNotes } from "../outbox.ts";
import { questionsOf } from "../worker-questions.ts";
import { pausedFeatureOf, type OrchestrationKit } from "./kit.ts";
import type { LedgerWatch } from "./ledger-watch.ts";
import type { Digests } from "./digests.ts";

/**
 * The stuck-worker watchdog: each sweep looks over every listening workspace's workers and tells
 * its orchestrator, in one digest line each, of those `idleWithOpenWork` names. When each was told
 * is kept in its memo, so the hourly cap holds across a restart. It tells and does nothing more.
 * It runs every `IDLE_OPEN_WORK_SWEEP_MS` on a fiber of the service's scope, as the coalesce
 * alarm does: the outbox is updated whole and `wake` only arms the digest.
 */
export const runIdleSweep = (
  kit: OrchestrationKit,
  deps: { readonly survey: LedgerWatch["survey"]; readonly wake: Digests["wake"] },
) =>
  Effect.gen(function* () {
    const { store, updateOutbox, findThread } = kit;

    const sweepWorkspace = (workspaceId: WorkspaceId) =>
      Effect.gen(function* () {
        const state = yield* kit.findWorkspace(workspaceId);
        const holder = state?.workspace.orchestratorThreadId;
        if (state === undefined || holder === undefined || state.paused !== undefined) return;
        if ((yield* findThread(holder))?.parked === true) return;
        const found = yield* deps.survey(state, false);
        const now = yield* Clock.currentTimeMillis;
        const threads = new Map(found.workers.map((thread) => [thread.id, thread]));
        const questions = questionsOf(found.outbox).filter(isOpenQuestion);
        const told: Array<{ readonly threadId: ThreadId; readonly note: string }> = [];
        for (const worker of found.features.flatMap((feature) => feature.workers)) {
          const thread = threads.get(worker.threadId);
          if (thread === undefined) continue;
          const memo = found.outbox.workers[worker.threadId];
          const lastTurn = yield* store.lastTurn(worker.threadId);
          const stuck = idleWithOpenWork({
            worker,
            parked:
              thread.parked ||
              thread.completedReason === "user" ||
              thread.completedReason === "agent",
            paused: pausedFeatureOf(state, thread) !== undefined,
            lastTurn,
            stoppedTurn: memo?.stoppedTurn,
            lastActivityAt: thread.lastActivityAt,
            lastInputAt: memo?.lastInputAt,
            openWaits: (yield* store.listWaits(worker.threadId, "open")).length,
            openQuestions: questions.filter((question) => question.threadId === worker.threadId)
              .length,
            background: memo?.background?.length ?? 0,
            toldAt: memo?.idleToldAt,
            now,
          });
          if (stuck !== undefined)
            told.push({ threadId: worker.threadId, note: idleOpenWorkNote(worker, stuck) });
        }
        if (told.length === 0) return;
        yield* updateOutbox(workspaceId, (outbox) => {
          const workers = { ...outbox.workers };
          for (const { threadId } of told) {
            workers[threadId] = { ...(workers[threadId] ?? emptyWorkerMemo(now)), idleToldAt: now };
          }
          return [
            withNotes(
              { ...outbox, workers },
              told.map((each) => each.note),
            ),
            undefined,
          ];
        });
        yield* Effect.logInfo("told an orchestrator of workers idle with open work").pipe(
          Effect.annotateLogs({ workspaceId, workers: told.map((each) => each.threadId) }),
        );
        yield* deps.wake(workspaceId, IDLE_OPEN_WORK_REASON, true);
      });

    /** One sweep of every workspace; one that fails is logged and the rest go on. */
    const sweep = Effect.gen(function* () {
      for (const state of yield* store.listWorkspaces) {
        yield* sweepWorkspace(state.workspace.id).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("idle sweep of a workspace failed").pipe(
              Effect.annotateLogs({ workspaceId: state.workspace.id, cause: Cause.pretty(cause) }),
            ),
          ),
        );
      }
    });

    return yield* Effect.sleep(Duration.millis(IDLE_OPEN_WORK_SWEEP_MS)).pipe(
      Effect.andThen(sweep),
      Effect.forever,
      Effect.forkScoped,
      Effect.asVoid,
    );
  });
