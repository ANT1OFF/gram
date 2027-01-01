import { embeddingOn, type PendingRequest, type RequestAnswer, type Thread } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";

/**
 * How long a card of a thread nobody follows (`ThreadProfile.unattended`) waits for an answer. A
 * waiting thread counts as quiet, so this stays under the time a quiet machine is given before it is
 * stopped (often 15 minutes): the agent then goes on with its machine and its work still there.
 */
export const UNANSWERED_AFTER_MS = Duration.toMillis("10 minutes");

/** How long a server that just started leaves the cards it finds: an answer may have woken it. */
export const FIRST_LEFT_MS = Duration.toMillis("1 minute");

const LOOK = "15 seconds";

/** What an agent is told of a card nobody answered. */
export const NOBODY_ANSWERED =
  "Nobody answered this within 10 minutes, so it was not done. Nobody is following this thread, so don't ask again: go on without it, and say in your report what was not done and why.";

/** The answer that turns a card down, in the words its agent reads. */
export const declined = (request: PendingRequest): RequestAnswer => {
  switch (request.kind) {
    case "approval":
      return { kind: "approval", decision: "deny", scope: "once", message: NOBODY_ANSWERED };
    case "plan":
      return { kind: "plan", decision: "reject", message: NOBODY_ANSWERED };
    case "question":
      return {
        kind: "question",
        answers: Object.fromEntries(
          request.questions.map(({ question }) => [question, [NOBODY_ANSWERED]]),
        ),
      };
  }
};

/** The open cards of threads nobody follows, but for the forms only a person can fill in. */
export const cardsNobodyFollows = (
  store: Pick<ThreadStoreShape, "listThreads" | "openRequests">,
): Effect.Effect<
  ReadonlyArray<{ readonly thread: Thread; readonly requests: ReadonlyArray<PendingRequest> }>
> =>
  Effect.gen(function* () {
    const alone = (yield* store.listThreads).filter((t) => t.profile?.unattended === true);
    if (alone.length === 0) return [];
    const open = yield* store.openRequests;
    return alone.flatMap((thread) => {
      const requests = (open.get(thread.id) ?? []).filter(
        (request) => request.kind !== "question" || request.personOnly !== true,
      );
      return requests.length === 0 ? [] : [{ thread, requests }];
    });
  });

/**
 * Declines the cards of threads nobody follows once they have stood `UNANSWERED_AFTER_MS`, so an
 * agent that asked goes on without and ends its turn, rather than wait until its machine is taken
 * away. It only ever declines, and leaves an agent's form (`QuestionRequest.personOnly`), which
 * takes nobody's answer but a person's. The time runs from when the card was raised, so a card kept
 * over a restart, or by a thread whose machine went, doesn't start its wait again. A server that just
 * started declines nothing for `FIRST_LEFT_MS`, so an answer on its way to it comes first.
 */
export const UnansweredCardsLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const from = (yield* Clock.currentTimeMillis) + FIRST_LEFT_MS;

    const decline = (thread: Thread, request: PendingRequest) =>
      runtimes.respond(thread.id, request.id, declined(request), request.shown).pipe(
        Effect.tap(() =>
          Effect.logInfo("a card nobody answered was declined").pipe(
            Effect.annotateLogs({ threadId: thread.id, kind: request.kind }),
          ),
        ),
        Effect.catch((error) =>
          Effect.logWarning("a card nobody answered couldn't be declined").pipe(
            Effect.annotateLogs({ threadId: thread.id, reason: error._tag }),
          ),
        ),
      );

    const look = Effect.gen(function* () {
      if (!embeddingOn(yield* store.getSettings)) return;
      const now = yield* Clock.currentTimeMillis;
      if (now < from) return;
      for (const { thread, requests } of yield* cardsNobodyFollows(store)) {
        const raised = yield* store.requestsRaisedAt(thread.id);
        for (const request of requests)
          if (now - (raised.get(request.id) ?? now) >= UNANSWERED_AFTER_MS)
            yield* decline(thread, request);
      }
    });

    yield* Effect.forkScoped(
      look.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("couldn't look for cards nobody answered").pipe(
            Effect.annotateLogs({ cause: Cause.pretty(cause) }),
          ),
        ),
        Effect.andThen(Effect.sleep(LOOK)),
        Effect.forever,
      ),
    );
  }),
);
