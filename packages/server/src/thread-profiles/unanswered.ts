import { embeddingOn, type PendingRequest, type RequestAnswer, type Thread } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";

/** How long a card of a thread nobody follows (`ThreadProfile.unattended`) waits for an answer. */
export const UNANSWERED_AFTER_MS = Duration.toMillis("30 minutes");

const LOOK = "15 seconds";

/** What an agent is told of a card nobody answered. */
export const NOBODY_ANSWERED =
  "Nobody answered this within 30 minutes, so it was not done. Nobody is following this thread, so don't ask again: go on without it, and say in your report what was not done and why.";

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

/**
 * Declines the cards of threads nobody follows once they have stood `UNANSWERED_AFTER_MS`, so an
 * agent that asked goes on without and ends its turn, rather than wait until its machine is taken
 * away. It only ever declines, and leaves an agent's form (`QuestionRequest.personOnly`), which
 * takes nobody's answer but a person's. The time runs from when this server first sees the card: a server
 * that starts again has no cards from before.
 */
export const UnansweredCardsLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    let seen = new Map<string, number>();

    const lookAt = (
      thread: Thread,
      requests: ReadonlyArray<PendingRequest>,
      now: number,
      standing: Map<string, number>,
    ) =>
      Effect.gen(function* () {
        for (const request of requests) {
          if (request.kind === "question" && request.personOnly === true) continue;
          const key = JSON.stringify([thread.id, request.id, request.shown]);
          const since = seen.get(key) ?? now;
          standing.set(key, since);
          if (now - since < UNANSWERED_AFTER_MS) continue;
          yield* runtimes.respond(thread.id, request.id, declined(request), request.shown).pipe(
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
        }
      });

    const look = Effect.gen(function* () {
      if (!embeddingOn(yield* store.getSettings)) return;
      const now = yield* Clock.currentTimeMillis;
      const standing = new Map<string, number>();
      const alone = (yield* store.listThreads).filter((t) => t.profile?.unattended === true);
      const requests = alone.length === 0 ? undefined : yield* store.openRequests;
      for (const thread of alone)
        yield* lookAt(thread, requests?.get(thread.id) ?? [], now, standing);
      seen = standing;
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
