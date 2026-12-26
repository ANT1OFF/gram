import { expect, it } from "@effect/vitest";
import type { Thread, ThreadId } from "@gram/contracts";
import type { SinkBatch, SinkEvent } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { OwnEvent } from "../events/event-hub.ts";
import { endpoint, eventually } from "./acceptance-harness.ts";
import { makeEventSink } from "./event-sink.ts";

it.live("sends what a side chat's answer used on its thread, as no turn's usage", () =>
  Effect.gen(function* () {
    const threadId = "thread-asked" as ThreadId;
    const thread = {
      id: threadId,
      title: "Review",
      model: { agent: "claude", model: "opus" },
    } as unknown as Thread;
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
      events: Stream.make<ReadonlyArray<OwnEvent>>({
        type: "sideChat.used",
        threadId,
        answerId: "answer-1",
        startedAt: 5,
        tokens: { inputTokens: 100, outputTokens: 7, cacheReadTokens: 30 },
        costUsd: 0.25,
      }),
    });
    yield* eventually(
      "the answer's use",
      Effect.sync(() => held.some((event) => event.type === "sideChat.usage")),
    );
    expect(held.filter((event) => /usage/i.test(event.type))).toEqual([
      expect.objectContaining({
        type: "sideChat.usage",
        threadId,
        data: {
          id: "answer-1",
          startedAt: 5,
          model: "opus",
          inputTokens: 100,
          outputTokens: 7,
          cacheReadTokens: 30,
          costUsd: 0.25,
        },
      }),
    ]);
  }),
);
