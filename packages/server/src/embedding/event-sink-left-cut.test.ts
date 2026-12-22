import { describe, expect, it } from "@effect/vitest";
import type { Thread, ThreadId, TurnId } from "@gram/contracts";
import type { SinkBatch, SinkEvent } from "@gram/contracts/server";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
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
        if (!up) return { status: 503, json: {} };
        for (const event of batch.events) if (event.seq === held.length + 1) held.push(event);
        return { json: { ack: held.length } };
      });
      let up = false;
      const sink = yield* makeEventSink({
        endpoint: { url: to.url, token: "sink-token" },
        file: ":memory:",
        on: Effect.succeed(true),
        threads: Effect.succeed([thread]),
        events: Stream.make<ReadonlyArray<OwnEvent>>({ type: "turn.leftCut", threadId }),
      });
      const cuts = [{ threadId, turnId: "turn-1" as TurnId, startedAt: 5 }];
      expect(yield* sink.turnsCut([], Duration.zero)).toBe(true);
      // Nobody has confirmed it yet, so nothing may be carried on.
      expect(yield* sink.turnsCut(cuts, Duration.millis(100))).toBe(false);
      const heard = yield* sink.turnsCut(cuts, Duration.seconds(20)).pipe(Effect.forkScoped);
      up = true;
      expect(yield* Fiber.join(heard)).toBe(true);
      yield* eventually(
        "the thread's status",
        Effect.sync(() => held.length >= 4),
      );
      const cut = { type: "turn.cut", data: { id: threadId, turnId: "turn-1", startedAt: 5 } };
      const told = held.map(({ type, data }) => ({ type, data }));
      expect(told[0]?.type).toBe("sink.started");
      expect(told.filter((event) => event.type === "turn.cut")).toEqual([cut, cut]);
      expect(told.filter((event) => event.type === "thread.status")).toEqual([
        {
          type: "thread.status",
          data: { id: threadId, status: "error", idle: false, detail: LEFT_CUT_DETAIL },
        },
      ]);
    }),
  );
});
