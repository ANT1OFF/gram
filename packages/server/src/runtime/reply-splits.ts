import { randomUUID } from "node:crypto";
import { type AgentEvent, type GramUIMessage, MessageId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { FeedWriter } from "./feed-writer.ts";
import { fullerCopy, isTopReply, storedAhead } from "./restored-cards.ts";
import type { Runtime, Turn } from "./runtime-state.ts";

/** One of the agent's replies, by its own id, as steers split it over several messages. */
export interface SplitReply {
  /** How many of its chunks came so far, across all its messages. */
  chunks: number;
  /** The message it streams into now, once split. */
  into?: MessageId;
  /**
   * The messages a Gram before this one split it into, in order: this Gram hears the whole reply
   * again, and sends each part where it went.
   */
  readonly ahead: Array<{ readonly after: number; readonly message: GramUIMessage }>;
}

const splitReply = (rt: Runtime, original: MessageId): SplitReply => {
  let reply = rt.splitReplies.get(original);
  if (reply === undefined) rt.splitReplies.set(original, (reply = { chunks: 0, ahead: [] }));
  return reply;
};

/**
 * Reads how a Gram before this one split the replies of `turn`, which the agent says again, and
 * which was its latest.
 */
export const recallSplits = (
  store: Pick<ThreadStoreShape, "turnMessages">,
  rt: Runtime,
  turn: Turn,
): Effect.Effect<void> =>
  Effect.map(store.turnMessages(rt.threadId, turn.id), (messages) => {
    for (const message of messages) {
      if (isTopReply(message)) turn.reply = MessageId.make(message.id);
      const from = message.metadata?.continues;
      if (from === undefined) continue;
      splitReply(rt, from.messageId).ahead.push({ after: from.after, message });
    }
  });

const startOf = (
  metadata: GramUIMessage["metadata"],
  continues: NonNullable<GramUIMessage["metadata"]>["continues"],
) => ({
  ...(metadata?.agent === undefined ? {} : { agent: metadata.agent }),
  ...(metadata?.agentSessionId === undefined ? {} : { agentSessionId: metadata.agentSessionId }),
  ...(metadata?.agentMessageIds === undefined ? {} : { agentMessageIds: metadata.agentMessageIds }),
  ...(continues === undefined ? {} : { continues }),
});

/**
 * Sends what the agent says after a steer to a message of its own, below the steer. The agent
 * streams on into the one reply it opened, so its events name that: they come out naming the
 * message they belong in. The new message records which reply it goes on with and from which chunk
 * (`MessageMetadata.continues`), so the next Gram splits a reply it hears again the same way.
 */
export const makeSplitAfterSteer =
  (appendChunk: FeedWriter["appendChunk"]) =>
  (rt: Runtime, sent: AgentEvent): Effect.Effect<AgentEvent> =>
    Effect.gen(function* () {
      if (!("messageId" in sent) || sent.messageId === undefined) return sent;
      const original = sent.messageId;
      const part = sent.type === "chunk" ? sent.chunk : sent;
      const owner = () => {
        const current = rt.splitReplies.get(original)?.into;
        const latest = current === undefined ? undefined : rt.open.get(current);
        if (latest?.accumulator.updates(part)) return latest;
        for (const lane of rt.open.values()) {
          if (lane.messageId !== original && lane.splitFrom !== original) continue;
          if (lane.accumulator.updates(part)) return lane;
        }
        return undefined;
      };
      if (sent.type !== "chunk") {
        const into = owner()?.messageId ?? rt.splitReplies.get(original)?.into;
        return into === undefined ? sent : { ...sent, messageId: into };
      }
      const { chunk } = sent;
      const whole = splitReply(rt, original);
      const after = whole.chunks++;
      const goOnIn = (next: MessageId, metadata: GramUIMessage["metadata"]) =>
        Effect.gen(function* () {
          whole.into = next;
          yield* appendChunk(rt, next, {
            type: "start",
            messageMetadata: startOf(metadata, { messageId: original, after }),
          });
          const lane = rt.open.get(next);
          if (lane !== undefined) lane.splitFrom = original;
          if (chunk.type !== "start-step") yield* appendChunk(rt, next, { type: "start-step" });
          return { ...sent, messageId: next };
        });
      if (whole.ahead[0]?.after === after) {
        const { message } = whole.ahead.shift()!;
        return yield* goOnIn(MessageId.make(message.id), message.metadata);
      }
      const updating = whole.into !== undefined || "toolCallId" in chunk ? owner() : undefined;
      if (updating !== undefined) {
        if (updating.finished && whole.into === undefined) whole.into = updating.messageId;
        return { ...sent, messageId: updating.messageId };
      }
      const event = whole.into === undefined ? sent : { ...sent, messageId: whole.into };
      if (chunk.type === "finish" || chunk.type === "abort") rt.splitReplies.delete(original);
      const split = rt.steerSplit;
      if (split === undefined) return event;
      const reply = rt.open.get(split.reply);
      if (split.turnId === rt.turn?.id && storedAhead(rt) === split.reply) return event;
      if (split.turnId !== rt.turn?.id || reply === undefined || reply.finished) {
        rt.steerSplit = undefined;
        return event;
      }
      if (event.messageId !== split.reply || fullerCopy(rt, reply) !== undefined) return event;
      const startsPart =
        chunk.type === "start-step" ||
        chunk.type === "text-start" ||
        chunk.type === "reasoning-start" ||
        ((chunk.type === "tool-input-start" || chunk.type === "tool-input-available") &&
          reply.accumulator.toolPart(chunk.toolCallId) === undefined);
      if (!startsPart) return event;
      rt.steerSplit = undefined;
      const said = reply.accumulator.snapshot().metadata;
      if (chunk.type !== "start-step")
        yield* appendChunk(rt, reply.messageId, { type: "finish-step" });
      if (reply.accumulator.settled()) {
        yield* appendChunk(rt, reply.messageId, { type: "finish" });
        rt.toolTimes.delete(reply.messageId);
      }
      return yield* goOnIn(MessageId.make(`reply-${randomUUID()}`), said);
    });
