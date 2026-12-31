import type { LiveTurn } from "./thread-runtimes-shape.ts";
import type { Runtime } from "./runtime-state.ts";

/** The turns under way in `runtimes`, each with its own messages still open. Nothing is copied. */
export const liveTurnsIn = (runtimes: Iterable<Runtime>): ReadonlyArray<LiveTurn> =>
  [...runtimes].flatMap((rt) =>
    rt.turn === undefined
      ? []
      : [
          {
            threadId: rt.threadId,
            turnId: rt.turn.id,
            seq: rt.seq,
            messages: [...rt.open.values()]
              .filter((inFlight) => !inFlight.nested)
              .map(({ messageId, accumulator }) => ({
                id: messageId,
                metadata: accumulator.about,
                parts: accumulator.said,
              })),
          },
        ],
  );
