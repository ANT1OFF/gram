import { describe, expect, it } from "@effect/vitest";
import type { Thread, ThreadId, TurnId } from "@gram/contracts";
import type { SinkBatch, SinkEvent } from "@gram/contracts/server";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { OwnEvent } from "../events/event-hub.ts";
import { makeEventSink } from "./event-sink.ts";

/** A JSON endpoint on loopback that keeps the sink's events in order. */
const receiver = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{ server: Server; url: string; held: Array<SinkEvent> }>((resolve) => {
        const held: Array<SinkEvent> = [];
        const server = createServer((request, response) => {
          const chunks: Array<Buffer> = [];
          request.on("data", (chunk: Buffer) => chunks.push(chunk));
          request.on("end", () => {
            const batch = JSON.parse(Buffer.concat(chunks).toString("utf8")) as SinkBatch;
            for (const event of batch.events) if (event.seq === held.length + 1) held.push(event);
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ ack: held.length }));
          });
        });
        server.listen(0, "127.0.0.1", () =>
          resolve({
            server,
            url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
            held,
          }),
        );
      }),
  ),
  ({ server }) =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
);

const eventually = <A>(label: string, check: Effect.Effect<A | undefined | false>) =>
  Effect.gen(function* () {
    for (let i = 0; i < 1000; i++) {
      const value = yield* check;
      if (value !== undefined && value !== false) return value;
      yield* Effect.sleep("5 millis");
    }
    return yield* Effect.die(new Error(`timed out waiting for ${label}`));
  });

const threadId = "thread-c" as ThreadId;
const thread = {
  id: threadId,
  title: "orchestrator",
  role: "orchestrator",
  model: { agent: "claude", model: "opus" },
} as unknown as Thread;

// Synthetic usage on an invented thread; no agent or provider.
describe("the event sink's usage", () => {
  it.live(
    "carries the context used and when the cache can expire, and nothing of the thread's text",
    () =>
      Effect.gen(function* () {
        const to = yield* receiver;
        const events = yield* Queue.unbounded<OwnEvent>();
        yield* makeEventSink({
          endpoint: { url: to.url, token: "sink-token" },
          file: ":memory:",
          on: Effect.succeed(true),
          threads: Effect.succeed([thread]),
          events: Stream.fromQueue(events),
          retryBase: Duration.millis(5),
          retryMax: Duration.millis(20),
          recheck: Duration.millis(5),
        });
        const tokens = {
          inputTokens: 4,
          outputTokens: 900,
          cacheReadTokens: 400_000,
          cacheWriteTokens: 3_000,
        };
        // A reading while the turn runs, then the turn's last, as stored when it ended.
        yield* Queue.offer(events, {
          type: "thread.usage",
          threadId,
          turnId: "turn-1" as TurnId,
          usage: { tokens, contextTokens: 403_004, contextWindow: 1_000_000 },
        } as never);
        yield* Queue.offer(events, {
          type: "thread.usage",
          threadId,
          turnId: "turn-1" as TurnId,
          usage: {
            tokens,
            contextTokens: 403_004,
            contextWindow: 1_000_000,
            cacheWrites: { fiveMinute: 0, oneHour: 3_000 },
            lastRequestAt: 1_000_000,
          },
        } as never);
        const usage = () => to.held.filter((event) => event.type === "usage");
        const [running, last] = yield* eventually(
          "both readings",
          Effect.sync(() => usage().length >= 2 && usage()),
        );
        expect(running!.data).toEqual({
          turnId: "turn-1",
          model: "opus",
          ...tokens,
          contextTokens: 403_004,
          contextWindow: 1_000_000,
        });
        expect(last!.data).toEqual({
          turnId: "turn-1",
          model: "opus",
          ...tokens,
          contextTokens: 403_004,
          contextWindow: 1_000_000,
          cacheExpiresAt: 1_000_000 + 60 * 60_000,
        });
      }),
  );
});
