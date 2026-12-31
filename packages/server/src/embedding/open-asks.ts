import * as Effect from "effect/Effect";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";

/** A card open now, as `sink.started` lists it: its id, and its key where it has one. */
export interface OpenAsk {
  readonly id: string;
  readonly shown?: string;
}

/**
 * Every thread's open cards, each with its key, for a relay to answer naming the card. `booting`:
 * only those that outlive the restart, as the rest are about to be dropped (`closeAtBoot`).
 */
export const openAsksOf = (
  store: Pick<ThreadStoreShape, "openRequests">,
  booting = false,
): Effect.Effect<ReadonlyArray<OpenAsk>> =>
  store.openRequests.pipe(
    Effect.map((requests) =>
      [...requests.values()]
        .flat()
        .filter((request) => !booting || request.outlives !== undefined)
        .map((request) =>
          request.shown === undefined
            ? { id: request.id }
            : { id: request.id, shown: request.shown },
        ),
    ),
  );
