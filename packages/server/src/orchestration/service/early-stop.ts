import {
  effectiveCheckout,
  isOpenQuestion,
  type Thread,
  type WorkspaceState,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ObservedTurnEnd } from "../../runtime/thread-runtimes.ts";
import {
  continueText,
  earlyStopStep,
  openWorkOf,
  wrapUpDue,
  type WrapUpFacts,
} from "../early-stop.ts";
import { waitingOnAutomation } from "../ledger.ts";
import { wakesOf, type OutboxState } from "../outbox.ts";
import { questionsOf } from "../worker-questions.ts";
import { pausedFeatureOf, type OrchestrationKit } from "./kit.ts";
import type { LedgerWatch } from "./ledger-watch.ts";

const WRAP_UP_KEY = "wrap-up";

/**
 * The turn a worker is sent when it stops without a word (`wrapUpDue`): a continuation naming its
 * open work, or the ask for its report (`earlyStopStep`). Answers whether it sent one. Nothing goes
 * once input from its orchestrator or the user has arrived since the turn ended, or a turn of its
 * own is under way: that input says what comes next.
 */
export const makeEarlyStop = (kit: OrchestrationKit, survey: LedgerWatch["survey"]) => {
  const { runtimes, store, publisher, updateMemo, readOutbox, orchestrationChanged } = kit;
  return (
    state: WorkspaceState,
    thread: Thread,
    end: ObservedTurnEnd,
    facts: { readonly stopAsked: boolean; readonly outbox: OutboxState },
  ) =>
    Effect.gen(function* () {
      const workspaceId = state.workspace.id;
      const memo = facts.outbox.workers[thread.id];
      const due = (pending: WrapUpFacts["pending"], ledgerQuiet: boolean) =>
        wrapUpDue({
          reason: end.reason,
          synthesized: end.synthesized,
          queueEmpty: end.queueEmpty,
          stopAsked: facts.stopAsked,
          reported: memo?.reportInTurn === true,
          idleCompaction: end.idleCompaction !== undefined,
          limitWait: thread.limitWait !== undefined,
          parked: thread.parked === true || thread.completedAt !== undefined,
          paused: state.paused !== undefined || pausedFeatureOf(state, thread) !== undefined,
          userIntervened: memo?.userIntervened === true,
          pending,
          afterWrapUp: memo?.wrapUp === true && memo.nudge?.asked === true,
          ledgerQuiet,
        });
      if (due([], true) === undefined) return false;
      const live = yield* runtimes.summaryOf(thread.id);
      const pending: Array<WrapUpFacts["pending"][number]> = [];
      if (waitingOnAutomation(thread, wakesOf(facts.outbox, thread.id))) pending.push("automation");
      if (
        [thread.boundPr, ...(thread.extraPrs ?? [])].some((pr) => (pr?.dependsOn?.length ?? 0) > 0)
      )
        pending.push("dependency");
      if ((live?.background?.length ?? 0) > 0 || (memo?.background?.length ?? 0) > 0)
        pending.push("background");
      if (
        questionsOf(facts.outbox).some(
          (question) => question.threadId === thread.id && isOpenQuestion(question),
        )
      )
        pending.push("question");
      if ((live?.pendingRequests.length ?? 0) > 0) pending.push("request");
      if (due(pending, true) === undefined) return false;
      const row = (yield* survey(state, false, end.turnId)).features
        .flatMap((feature) => feature.workers)
        .find((worker) => worker.threadId === thread.id);
      const why = due(pending, row?.quiet?.kind === "turnEnded");
      if (why === undefined) return false;
      const plan = yield* store.getPlan(thread.id);
      const open = openWorkOf({
        plan: plan.plan,
        turnPlan: plan.turnPlan,
        git: yield* publisher.stateFor(effectiveCheckout(thread).path),
        hasPr: row?.pr !== undefined || (row?.morePrs?.length ?? 0) > 0,
      });
      const step = earlyStopStep(why, open, memo?.nudge, memo?.lastInputAt ?? 0);
      const latest = (yield* readOutbox(workspaceId)).workers[thread.id];
      const now = yield* runtimes.summaryOf(thread.id);
      if (
        (latest?.lastInputAt ?? 0) > (end.endedAt ?? thread.lastActivityAt) ||
        (now?.queue.length ?? 0) > 0 ||
        now?.status === "running"
      )
        return false;
      const text = step.kind === "continue" ? continueText(step.open) : step.text;
      const sent = yield* runtimes.sendNotice(thread.id, WRAP_UP_KEY, { text, wordsFrom: [] }).pipe(
        Effect.as(true),
        Effect.catch((e) =>
          Effect.logWarning("couldn't send a worker its wrap-up turn").pipe(
            Effect.annotateLogs({ threadId: thread.id, error: e.message }),
            Effect.as(false),
          ),
        ),
      );
      if (!sent) return false;
      yield* updateMemo(workspaceId, thread.id, (current) => {
        const { quiet: _, ...rest } = current;
        return { ...rest, wrapUp: true, nudge: step.nudge };
      });
      yield* orchestrationChanged(workspaceId);
      return true;
    });
};
