import { describe, expect, it } from "@effect/vitest";
import type { Thread, ThreadId } from "@gram/contracts";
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
  it.live("says a cut turn that nothing carries on was cut off, not that it still runs", () =>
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
        events: Stream.make<ReadonlyArray<OwnEvent>>({ type: "turn.leftCut", threadId }),
      });
      yield* eventually(
        "the thread's status",
        Effect.sync(() => held.length >= 2),
      );
      expect(held.map(({ type, data }) => ({ type, data }))).toEqual([
        expect.objectContaining({ type: "sink.started" }),
        {
          type: "thread.status",
          data: { id: threadId, status: "error", idle: false, detail: LEFT_CUT_DETAIL },
        },
      ]);
    }),
  );
});
