import { describe, expect, it } from "@effect/vitest";
import type { Thread, ThreadId } from "@gram/contracts";
import type { SinkBatch, SinkEvent } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { OwnEvent } from "../events/event-hub.ts";
import { endpoint, eventually } from "./acceptance-harness.ts";
import { makeEventSink } from "./event-sink.ts";

const threadId = "thread-back" as ThreadId;
const thread = {
  id: threadId,
  title: "Review",
  model: { agent: "claude", model: "opus" },
} as unknown as Thread;

describe("the event sink after a rewind", () => {
  it.live("names the messages it took away, many of them in several events", () =>
    Effect.gen(function* () {
      const held: Array<SinkEvent> = [];
      const to = yield* endpoint<SinkBatch>((batch) => {
        for (const event of batch.events) if (event.seq === held.length + 1) held.push(event);
        return { json: { ack: held.length } };
      });
      const ids = Array.from({ length: 501 }, (_, index) => `m-${index}`);
      yield* makeEventSink({
        endpoint: { url: to.url, token: "sink-token" },
        file: ":memory:",
        on: Effect.succeed(true),
        threads: Effect.succeed([thread]),
        events: Stream.make<ReadonlyArray<OwnEvent>>({ type: "messages.removed", threadId, ids }),
        messages: () => Effect.succeed([]),
      });
      const removed = () => held.filter((event) => event.type === "messages.removed");
      yield* eventually(
        "both events",
        Effect.sync(() => removed().length >= 2),
      );
      expect(removed().map(({ threadId: of, data }) => ({ of, data }))).toEqual([
        { of: threadId, data: { ids: ids.slice(0, 500) } },
        { of: threadId, data: { ids: ids.slice(500) } },
      ]);
    }),
  );
});
