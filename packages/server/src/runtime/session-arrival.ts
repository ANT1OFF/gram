import type {
  AgentKind,
  SessionRestartData,
  Thread,
  ThreadId,
  ThreadRelocated,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { randomUUID } from "node:crypto";
import type { ThreadStore } from "../persistence/thread-store.ts";
import { AGENT_NAMES } from "./agent-names.ts";
import { relocatedText } from "./relocated-note.ts";
import type { Runtime } from "./runtime-state.ts";
import { isRestartMarker } from "./session-restarts.ts";

export interface SessionArrivalDeps {
  readonly store: Pick<ThreadStore["Service"], "getThread" | "updateThread" | "lastMessages">;
  readonly publishUpsert: (thread: Thread) => Effect.Effect<void>;
  /** The thread's recent turns as an agent reads them; `movedFrom` names the Gram it came from. */
  readonly seed: (
    rt: Runtime,
    agent: AgentKind,
    movedFrom?: string,
  ) => Effect.Effect<string | undefined>;
  /** The same turns, for the new session of a branch or a rewind (`SessionRestartData.retold`). */
  readonly retell: (rt: Runtime, agent: AgentKind) => Effect.Effect<string | undefined>;
}

const NOT_FOUND_THERE =
  "its files were placed on the new machine, and the agent there didn't find the conversation";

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
 * read because the agent's own conversation wasn't found: a move that carried one is then
 * recorded as not having, so nothing calls it the same conversation and the machine the thread
 * left keeps the files. So is one whose open fell back to a new session with no turns to give it
 * (`lost` absent, its conversation marked unused). Each is marked as said on the
 * thread as it is taken. A session whose turns never reached it reads them again:
 * they wait in memory for the first input, so a Gram that restarted before one lost them. The new
 * session of a branch or a rewind is given its turns the same way, at its first open too.
 */
export const makeSessionArrival =
  ({ store, publishUpsert, seed, retell }: SessionArrivalDeps) =>
  (rt: Runtime, thread: Thread, lost: string | undefined): Effect.Effect<SessionArrival> =>
    Effect.gen(function* () {
      const agent = thread.model.agent;
      let reads = lost;
      if (
        reads === undefined &&
        (thread.agentSessionUnused === true || thread.agentSessionId === undefined)
      ) {
        const owed = yield* turnsStillOwed(store, rt.threadId);
        if (owed !== undefined) reads = yield* (owed === "retold" ? retell : seed)(rt, agent);
      }
      const cameFrom = thread.transferredFrom;
      if (cameFrom !== undefined && cameFrom.seeded !== true && reads === undefined) {
        reads = yield* seed(rt, agent, cameFrom.name);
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
      const moved = thread.relocated;
      if (moved === undefined || moved.told === true) return { lost: reads };
      const opened = yield* store.getThread(rt.threadId).pipe(Effect.orElseSucceed(() => thread));
      const notFound =
        moved.session === "carried" && (lost !== undefined || opened.agentSessionUnused === true);
      const relocated: ThreadRelocated = notFound
        ? { ...moved, session: "rebuilt", sessionNote: NOT_FOUND_THERE }
        : moved;
      const turns =
        relocated.session === "rebuilt" && reads === undefined ? yield* seed(rt, agent) : reads;
      yield* publishUpsert(
        yield* store
          .updateThread(rt.threadId, (t) =>
            t.relocated === undefined || t.relocated.at !== moved.at
              ? t
              : {
                  ...t,
                  relocated: {
                    ...t.relocated,
                    session: relocated.session,
                    ...(relocated.sessionNote === undefined
                      ? {}
                      : { sessionNote: relocated.sessionNote }),
                    told: true,
                  },
                },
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

/** Whether a session opened because the agent's own conversation wasn't found was given its turns. */
export type ConversationLost = NonNullable<SessionRestartData["conversationLost"]>;

/** The notice that a thread's agent conversation wasn't found, for whoever has it open. */
export const conversationLostNotice = (
  agent: AgentKind,
  threadId: ThreadId,
  conversationLost: ConversationLost,
) => ({
  type: "notify" as const,
  kind: "info" as const,
  title: `The previous ${agent === "claude" ? "Claude" : AGENT_NAMES[agent]} conversation couldn't be found, so this thread continues in a ${conversationLost === "empty" ? "fresh session" : "new session given its recent turns"}.`,
  threadId,
});

/**
 * The transcript's marks where a session opened, taking the restarts `rt` was waiting to mark: that
 * the thread moved to another machine, which says itself whether the conversation came; that the
 * agent's own conversation wasn't found; and that it restarted. A restart's mark says the
 * conversation is the same one, so there is none where it wasn't found. None at all where the
 * session is the same conversation in the same place.
 */
export const takeSessionMarks = (
  rt: Pick<Runtime, "machineRestart" | "restartMarker">,
  opened: Pick<SessionArrival, "marker"> & {
    readonly conversationLost: ConversationLost | undefined;
  },
  at: number,
) => {
  const { machineRestart, restartMarker } = rt;
  rt.machineRestart = undefined;
  rt.restartMarker = undefined;
  const { marker: relocated, conversationLost } = opened;
  const marks: Array<SessionRestartData> = [];
  if (relocated !== undefined) marks.push({ at, relocated });
  else if (conversationLost !== undefined) marks.push({ at, conversationLost });
  if (conversationLost === undefined) {
    if (machineRestart !== undefined) marks.push({ at, machineRestart });
    if (restartMarker !== undefined)
      marks.push(restartMarker === "asked" ? { at } : { at, reason: restartMarker });
  }
  return marks.map((data) => ({ type: "data-session-restart" as const, id: randomUUID(), data }));
};

const turnsStillOwed = (store: SessionArrivalDeps["store"], threadId: ThreadId) =>
  Effect.map(store.lastMessages(threadId, 16), (messages): "lost" | "retold" | undefined => {
    const marks = messages.map((message) =>
      message.parts.flatMap((part) =>
        part.type !== "data-session-restart"
          ? []
          : part.data.retold !== undefined
            ? ["retold" as const]
            : part.data.conversationLost === "rebuilt"
              ? ["lost" as const]
              : [],
      ),
    );
    const at = marks.findLastIndex((mark) => mark.length > 0);
    return messages
      .slice(at + 1)
      .every((message) => message.role === "user" || isRestartMarker(message))
      ? marks[at]?.at(-1)
      : undefined;
  });
