import type { GramUIMessageChunk, MessageId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { LiveFeedEvent } from "../events/event-hub.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { cardsDue, fullerCopy, showsCard, storedReply, withCard } from "./restored-cards.ts";
import { feedLocked, type InFlight, type Runtime } from "./runtime-state.ts";

/** The feed writer's own steps, which run under the feed's lock. */
export interface StoredRepliesDeps {
  readonly store: Pick<ThreadStoreShape, "upsertMessage">;
  readonly persist: (rt: Runtime, inFlight: InFlight) => Effect.Effect<number>;
  readonly publishFeed: (rt: Runtime, event: LiveFeedEvent) => Effect.Effect<unknown>;
  readonly takeChunk: (
    rt: Runtime,
    messageId: MessageId,
    chunk: GramUIMessageChunk,
  ) => Effect.Effect<void>;
}

/**
 * Keeps the replies a Gram before this one stored whole, while the agent says them again: Gram's
 * own cards go back in place, and the stored copy stands until the agent is through it.
 */
export const makeStoredReplies = ({
  store,
  persist,
  publishFeed,
  takeChunk,
}: StoredRepliesDeps) => {
  const restoreCards = (rt: Runtime, inFlight: InFlight | undefined, ending: boolean) =>
    Effect.gen(function* () {
      if (inFlight?.stored === undefined || inFlight.finished) return;
      for (const card of cardsDue(inFlight.stored, inFlight.accumulator.said, ending))
        yield* takeChunk(rt, inFlight.messageId, card);
    });

  const letGo = (rt: Runtime, stands: boolean) =>
    Effect.gen(function* () {
      if (rt.sayingAgain !== true) return;
      if (!stands) for (const inFlight of rt.open.values()) yield* restoreCards(rt, inFlight, true);
      rt.sayingAgain = false;
      for (const inFlight of rt.open.values()) {
        const message = inFlight.stored?.message;
        if (message === undefined) continue;
        inFlight.stored = undefined;
        if (stands) {
          inFlight.accumulator.adopt(message);
          inFlight.stands = true;
        }
        const rev = yield* persist(rt, inFlight);
        inFlight.unsaved = false;
        if (stands) yield* publishFeed(rt, { type: "message", message, rev });
      }
    });

  const appendCard = (rt: Runtime, inFlight: InFlight, chunk: GramUIMessageChunk) =>
    Effect.gen(function* () {
      const stored = fullerCopy(rt, inFlight);
      if (stored === undefined) {
        yield* takeChunk(rt, inFlight.messageId, chunk);
        return;
      }
      const message = withCard(stored.message, chunk);
      inFlight.stored = storedReply(message);
      yield* store.upsertMessage(rt.threadId, message, inFlight.turnId);
      if (showsCard(inFlight.accumulator.said, chunk))
        yield* takeChunk(rt, inFlight.messageId, chunk);
      yield* restoreCards(rt, inFlight, false);
    });

  return {
    restoreCards,
    /** Under the feed's lock: the agent won't say the rest again, so what is stored stands. */
    keepStoredLocked: (rt: Runtime) => letGo(rt, true),
    keepStored: (rt: Runtime) => feedLocked(rt, letGo(rt, true)),
    /** The agent has said again all that was stored: its replies go on from here. */
    saidAgain: (rt: Runtime) => feedLocked(rt, letGo(rt, false)),
    /** Shows a card of Gram's own, or its new state, in a message still open. */
    appendCard: (rt: Runtime, inFlight: InFlight, chunk: GramUIMessageChunk) =>
      feedLocked(rt, appendCard(rt, inFlight, chunk)),
  };
};

export type StoredReplies = ReturnType<typeof makeStoredReplies>;
