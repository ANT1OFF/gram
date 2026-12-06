import type { GramUIMessageChunk } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import {
  handsOff,
  outwardResultOf,
  outwardStarts,
  type OutwardTurnsShape,
} from "./outward-turns.ts";
import type { Runtime } from "./runtime-state.ts";

/** Keeps what a chunk of the open turn's tool calls starts or ends outwardly (`OutwardTurns`). */
export type NoteOutward = (
  rt: Pick<Runtime, "threadId" | "turn" | "capabilities">,
  chunk: GramUIMessageChunk,
) => Effect.Effect<void>;

/**
 * `NoteOutward` over `outward`: a tool call's start keeps its outward steps (a push with the
 * branch of the thread's checkout) or, handing work to a subagent the session doesn't stream,
 * marks the turn blind; its end settles them. Outside a turn it keeps nothing.
 */
export const makeNoteOutward =
  (store: Pick<ThreadStoreShape, "getThread">, outward: OutwardTurnsShape): NoteOutward =>
  (rt, chunk) =>
    Effect.gen(function* () {
      const turn = rt.turn;
      if (turn === undefined) return;
      if (chunk.type === "tool-input-available") {
        const started = outwardStarts(chunk.toolName, chunk.input);
        const blind = handsOff(chunk.toolName) && rt.capabilities?.subagentStreams !== true;
        if (started.length === 0 && !blind) return;
        const branch = started.some((step) => step.doing === "push")
          ? Option.getOrUndefined(yield* store.getThread(rt.threadId).pipe(Effect.option))?.checkout
              .branch
          : undefined;
        const now = yield* Clock.currentTimeMillis;
        outward.toolStarted(
          rt.threadId,
          turn.id,
          { id: chunk.toolCallId, input: chunk.input, started, blind, branch },
          now,
        );
        return;
      }
      const result = outwardResultOf(chunk);
      if (result === undefined || !("toolCallId" in chunk)) return;
      outward.toolEnded(rt.threadId, chunk.toolCallId, result, yield* Clock.currentTimeMillis);
    });
