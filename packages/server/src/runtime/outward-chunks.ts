import type { GramUIMessageChunk } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { outwardStarts } from "@gram/agents";
import { handsOff, outwardResultOf, type OutwardTurnsShape } from "./outward-turns.ts";
import type { Runtime } from "./runtime-state.ts";

/** Keeps what a chunk of the open turn's tool calls starts or ends outwardly (`OutwardTurns`). */
export type NoteOutward = (
  rt: Pick<Runtime, "threadId" | "turn" | "capabilities">,
  chunk: GramUIMessageChunk,
) => Effect.Effect<void>;

/**
 * `NoteOutward` over `outward`: a tool call's start keeps its outward steps or, handing work to a
 * subagent the session doesn't stream, marks the turn blind; its end settles them. Outside a turn
 * it keeps nothing.
 */
export const makeNoteOutward =
  (outward: OutwardTurnsShape): NoteOutward =>
  (rt, chunk) =>
    Effect.gen(function* () {
      const turn = rt.turn;
      if (turn === undefined) return;
      if (chunk.type === "tool-input-available") {
        const started = outwardStarts(chunk.toolName, chunk.input);
        const blind = handsOff(chunk.toolName) && rt.capabilities?.subagentStreams !== true;
        if (started.length === 0 && !blind) return;
        const now = yield* Clock.currentTimeMillis;
        outward.toolStarted(
          rt.threadId,
          turn.id,
          { id: chunk.toolCallId, input: chunk.input, started, blind },
          now,
        );
        return;
      }
      const result = outwardResultOf(chunk);
      if (result === undefined || !("toolCallId" in chunk)) return;
      outward.toolEnded(rt.threadId, chunk.toolCallId, result, yield* Clock.currentTimeMillis);
    });

/**
 * `outward`'s turn begin and end, as a runtime's turns call them: a turn that ends while Gram is
 * stopping (`stopping`) was cut off, so its record stays for the next boot.
 */
export const whileRunning = (
  outward: Pick<OutwardTurnsShape, "begin" | "end">,
  stopping: () => boolean,
): Pick<OutwardTurnsShape, "begin" | "end"> => ({
  begin: outward.begin,
  end: (threadId, turnId) => (stopping() ? undefined : outward.end(threadId, turnId)),
});

/**
 * `kept`'s detach, which leaves this Gram's sessions running in their host as it quits, marking
 * every open turn out of Gram's sight first (`blindAll`): what they do from then on goes unseen.
 */
export const detachingOutOfSight =
  (kept: { readonly detach: () => void }, outward: Pick<OutwardTurnsShape, "blindAll">) =>
  (): void => {
    outward.blindAll();
    kept.detach();
  };
