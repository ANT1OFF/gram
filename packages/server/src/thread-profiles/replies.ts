import {
  isNoticePrompt,
  lastTurnOf,
  REPLY_REMINDER,
  replyDue,
  sendsReplies,
  sinceAsked,
  type Thread,
  type TurnId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ThreadStore } from "../persistence/thread-store.ts";
import {
  ThreadRuntimes,
  type ObservedTurnEnd,
  type SystemDelivery,
} from "../runtime/thread-runtimes.ts";

const REMINDER_KEY = "reply-reminder";

const MOST_TURNS = 200;
const LONGEST_TURN = 5_000;

const endedByItself = (thread: Thread, end: ObservedTurnEnd): boolean =>
  sendsReplies(thread) &&
  end.reason === "completed" &&
  !end.synthesized &&
  end.queueEmpty &&
  end.stopAsked !== true &&
  end.idleCompaction === undefined;

/**
 * Reminds a thread that answers with `message_user` (`sendsReplies`) when its turn ended
 * without telling the person anything (`replyDue`), once for that turn: an agent that forgets the
 * tool and stops would otherwise look, in a transcript of what was sent, as if it never answered.
 * One that wrote its answer in plain words needs no reminder, since those are shown. Decided as the
 * reminder is about to go, so it never follows a newer message, a background task that will wake
 * the thread, a limit's wait or an archive.
 */
export const ReplyRemindersLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;

    const reminder = (threadId: Thread["id"], ended: TurnId): SystemDelivery => ({
      build: (_turnId, rest) =>
        Effect.gen(function* () {
          if (rest.status !== "idle" || rest.background > 0 || rest.subagentsRunning) return;
          const thread = yield* store.getThread(threadId).pipe(Effect.orDie);
          if (thread.parked === true || thread.limitWait !== undefined) return;
          let messages = yield* store.lastMessages(threadId, MOST_TURNS);
          if (messages.length === MOST_TURNS && sinceAsked(messages).length === 0)
            messages = yield* store.lastMessages(threadId, LONGEST_TURN);
          const last = lastTurnOf(messages);
          const startedByAgent = last[0]?.metadata?.initiator === "agent";
          if (!startedByAgent && !last.some(({ metadata }) => metadata?.turnId === ended)) return;
          if (!replyDue(messages)) return;
          const turns = yield* store.listTurns(threadId);
          const at = (id: TurnId | undefined) => turns.findIndex((turn) => turn.id === id);
          const since = sinceAsked(messages);
          const askedAt = at(since[0]?.metadata?.turnId);
          const stoppedAt = at(yield* store.wakeStopOf(threadId));
          if (askedAt !== -1 && stoppedAt >= askedAt) return;
          const prompted = since.findLast(
            (message) => message.role === "user" && !isNoticePrompt(message),
          );
          const reason = turns[at(prompted?.metadata?.turnId)]?.reason;
          if (reason !== undefined && reason !== "completed") return;
          return { text: REPLY_REMINDER, wordsFrom: [] };
        }),
      accepted: () => Effect.void,
      failed: (_turnId, reason) =>
        Effect.logInfo("a thread wasn't reminded to answer").pipe(
          Effect.annotateLogs({ threadId, reason }),
        ),
    });

    yield* runtimes.observe({
      onTurnEnd: (thread, end) =>
        endedByItself(thread, end)
          ? runtimes
              .requestSystemDelivery(thread.id, REMINDER_KEY, reminder(thread.id, end.turnId))
              .pipe(Effect.ignore)
          : Effect.void,
    });
  }),
);
