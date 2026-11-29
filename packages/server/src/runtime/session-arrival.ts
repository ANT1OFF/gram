import type { AgentKind, SessionRestartData, Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { randomUUID } from "node:crypto";
import type { ThreadStore } from "../persistence/thread-store.ts";
import { relocatedText } from "./relocated-note.ts";
import type { Runtime } from "./runtime-state.ts";

export interface SessionArrivalDeps {
  readonly store: Pick<ThreadStore["Service"], "updateThread">;
  readonly publishUpsert: (thread: Thread) => Effect.Effect<void>;
  /** The thread's recent turns as an agent reads them; `movedFrom` names the Gram it came from. */
  readonly seed: (
    rt: Runtime,
    agent: AgentKind,
    movedFrom?: string,
  ) => Effect.Effect<string | undefined>;
}

/** What a session that opened where its thread arrived reads first, and the transcript's mark. */
export interface SessionArrival {
  readonly lost: string | undefined;
  readonly marker?: NonNullable<SessionRestartData["relocated"]>;
}

/**
 * What a session just opened reads ahead of its next input because its thread came from somewhere
 * else, said once each: from another Gram (`Thread.transferredFrom`), the recent turns; from
 * another machine (`Thread.relocated`), Gram's note of the move, with the recent turns when the
 * agent's own conversation didn't come with it. `lost` is what the open already found it must
 * read. Each is marked as said on the thread as it is taken.
 */
export const makeSessionArrival =
  ({ store, publishUpsert, seed }: SessionArrivalDeps) =>
  (rt: Runtime, thread: Thread, lost: string | undefined): Effect.Effect<SessionArrival> =>
    Effect.gen(function* () {
      const agent = thread.model.agent;
      let reads = lost;
      const moved = thread.transferredFrom;
      if (moved !== undefined && moved.seeded !== true && reads === undefined) {
        reads = yield* seed(rt, agent, moved.name);
        yield* publishUpsert(
          yield* store
            .updateThread(rt.threadId, (t) =>
              t.transferredFrom === undefined
                ? t
                : { ...t, transferredFrom: { ...t.transferredFrom, seeded: true } },
            )
            .pipe(Effect.orDie),
        );
      }
      const relocated = thread.relocated;
      if (relocated === undefined || relocated.told === true) return { lost: reads };
      const turns =
        relocated.session === "rebuilt" && reads === undefined ? yield* seed(rt, agent) : reads;
      yield* publishUpsert(
        yield* store
          .updateThread(rt.threadId, (t) =>
            t.relocated === undefined || t.relocated.at !== relocated.at
              ? t
              : { ...t, relocated: { ...t.relocated, told: true } },
          )
          .pipe(Effect.orDie),
      );
      return {
        lost: [relocatedText(relocated, thread.checkout.path), turns]
          .filter((part) => part !== undefined)
          .join("\n\n"),
        marker: { from: relocated.from, to: relocated.to, session: relocated.session },
      };
    });

/** The transcript's mark of a thread that moved to another machine, where its session opened. */
export const sessionMovedPart = (marker: NonNullable<SessionArrival["marker"]>, at: number) => ({
  type: "data-session-restart" as const,
  id: randomUUID(),
  data: { at, relocated: marker },
});
