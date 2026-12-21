import { describe, expect, it } from "@effect/vitest";
import type { Thread, ThreadId, TurnId } from "@gram/contracts";
import type { SinkBatch, SinkEvent } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { OwnEvent } from "../events/event-hub.ts";
import { endpoint, eventually } from "./acceptance-harness.ts";
import { LEFT_CUT_DETAIL, makeEventSink } from "./event-sink.ts";

const threadId = "thread-cut" as ThreadId;
const thread = {
  id: threadId,
  title: "Review",
  model: { agent: "claude", model: "opus" },
} as unknown as Thread;

describe("the event sink after a restart", () => {
  it.live("tells of a cut turn, and says one that nothing carries on no longer runs", () =>
    Effect.gen(function* () {
      const held: Array<SinkEvent> = [];
      const to = yield* endpoint<SinkBatch>((batch) => {
        for (const event of batch.events) if (event.seq === held.length + 1) held.push(event);
        return { json: { ack: held.length } };
      });
      yield* makeEventSink({
        endpoint: { url: to.url, token: "sink-token" },
        file: ":memory:",
        on: Effect.succeed(true),
        threads: Effect.succeed([thread]),
        events: Stream.make<ReadonlyArray<OwnEvent>>(
          { type: "turn.cut", threadId, turnId: "turn-1" as TurnId, startedAt: 5 },
          { type: "turn.leftCut", threadId },
        ),
      });
      yield* eventually(
        "the thread's status",
        Effect.sync(() => held.length >= 3),
      );
      expect(held.map(({ type, data }) => ({ type, data }))).toEqual([
        expect.objectContaining({ type: "sink.started" }),
        { type: "turn.cut", data: { id: threadId, turnId: "turn-1", startedAt: 5 } },
        {
          type: "thread.status",
          data: { id: threadId, status: "error", idle: false, detail: LEFT_CUT_DETAIL },
        },
      ]);
    }),
  );
});
