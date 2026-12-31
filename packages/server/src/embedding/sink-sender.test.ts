import { describe, expect, it } from "@effect/vitest";
import { CAN_WAIT_HEADER, type SinkBatch, type SinkEvent } from "@gram/contracts/server";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { eventually } from "./acceptance-harness.ts";
import { makeEventSink, type SinkRecord } from "./event-sink.ts";

/**
 * A receiver behind a front that holds calls while it sleeps: a POST that can wait is dropped, and
 * any other wakes it.
 */
const sleeper = Effect.gen(function* () {
  const state = { asleep: false, wakes: 0, dropped: 0, takes: undefined as string[] | undefined };
  const held: Array<SinkEvent> = [];
  const { url } = yield* Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ url: string; close: () => void }>((resolve) => {
          const server = createServer((request, response) => {
            if (state.asleep && request.headers[CAN_WAIT_HEADER] === "1") {
              state.dropped += 1;
              request.socket.destroy();
              return;
            }
            if (state.asleep) state.wakes += 1;
            state.asleep = false;
            const chunks: Array<Buffer> = [];
            request.on("data", (chunk: Buffer) => chunks.push(chunk));
            request.on("end", () => {
              const batch = JSON.parse(Buffer.concat(chunks).toString("utf8")) as SinkBatch;
              for (const event of batch.events) if (event.seq === held.length + 1) held.push(event);
              response.writeHead(200, { "content-type": "application/json" });
              response.end(JSON.stringify({ ack: held.length, takes: state.takes }));
            });
          });
          server.listen(0, "127.0.0.1", () =>
            resolve({
              url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
              close: () => {
                server.closeAllConnections();
                server.close();
              },
            }),
          );
        }),
    ),
    ({ close }) => Effect.sync(close),
  );
  return { state, held, url };
});

const started = (options: { retryMax: Duration.Duration; batchSize?: number }) =>
  Effect.gen(function* () {
    const to = yield* sleeper;
    const sink = yield* makeEventSink({
      endpoint: { url: to.url, token: "sink-token" },
      file: ":memory:",
      on: Effect.succeed(true),
      threads: Effect.succeed([]),
      retryBase: options.retryMax,
      recheck: Duration.millis(5),
      ...options,
    });
    yield* eventually(
      "the opening",
      Effect.sync(() => to.held.length === 1),
    );
    const told = () => to.held.slice(1).map(({ type }) => type);
    return { ...to, sink, told };
  });

const came: SinkRecord = { type: "device.connected", data: { deviceId: "d-1" } };
const went: SinkRecord = { type: "device.disconnected", data: { deviceId: "d-1" } };
const card: SinkRecord = { type: "featureCard.upsert", data: { id: "w1/login", version: 2 } };
const work: SinkRecord = { type: "decision", data: { id: "c-1" } };
const ever = Duration.minutes(10);

describe("what the event sink sends to a receiver that is asleep", () => {
  it.live("wakes it for nothing that happened with nobody at work, and tells it all after", () =>
    Effect.gen(function* () {
      const { state, sink, told } = yield* started({ retryMax: Duration.millis(20) });
      state.asleep = true;
      yield* sink.record(went);
      yield* sink.record(card);
      yield* sink.record(came);
      yield* eventually(
        "a few tries",
        Effect.sync(() => state.dropped > 3),
      );
      expect(state).toMatchObject({ asleep: true, wakes: 0 });
      expect(told()).toEqual([]);
      state.asleep = false;
      yield* eventually(
        "what waited",
        Effect.sync(() => told().length === 3),
      );
      expect(told()).toEqual([went.type, card.type, came.type]);
      expect(state.wakes).toBe(0);
    }),
  );

  it.live("wakes it at once for work, which takes along what waited, in order", () =>
    Effect.gen(function* () {
      const { state, sink, told } = yield* started({ retryMax: ever });
      state.asleep = true;
      yield* sink.record(went);
      yield* eventually(
        "the first try",
        Effect.sync(() => state.dropped > 0),
      );
      yield* sink.record(work);
      yield* sink.record(came);
      yield* eventually(
        "the work",
        Effect.sync(() => told().length === 3),
      );
      expect(told()).toEqual([went.type, work.type, came.type]);
      expect(state.wakes).toBe(1);
    }),
  );

  it.live("wakes it for work that a whole batch of the rest stands before", () =>
    Effect.gen(function* () {
      const { state, sink, told } = yield* started({ retryMax: ever, batchSize: 2 });
      state.asleep = true;
      for (const event of [went, came, went, work]) yield* sink.record(event);
      yield* eventually(
        "the work",
        Effect.sync(() => told().length === 4),
      );
      expect(told()).toEqual([went.type, came.type, went.type, work.type]);
      expect(state.wakes).toBe(1);
    }),
  );

  it.live("tells an awake one at once that a computer came or went", () =>
    Effect.gen(function* () {
      const { sink, told } = yield* started({ retryMax: ever });
      yield* sink.record(came);
      yield* eventually(
        "the computer",
        Effect.sync(() => told().length === 1),
      );
      expect(told()).toEqual([came.type]);
    }),
  );
});

describe("whether the receiver takes descriptions", () => {
  it.live("goes by its last answer, and tells each change of it once", () =>
    Effect.gen(function* () {
      const { state, sink, told } = yield* started({ retryMax: ever });
      const heard: Array<boolean> = [];
      const stop = sink.onDescriptionsTaken((taken) => void heard.push(taken));
      const answers = (takes: string[] | undefined) =>
        Effect.gen(function* () {
          state.takes = takes;
          const before = told().length;
          yield* sink.record(work);
          yield* sink.record(work);
          yield* eventually(
            "the answer",
            Effect.sync(() => told().length === before + 2),
          );
          yield* Effect.sleep("50 millis");
        });
      yield* answers(["something.else"]);
      expect(heard).toEqual([false]);
      yield* answers(["workspace.described"]);
      expect(heard).toEqual([false, true]);
      yield* answers(undefined);
      expect(heard).toEqual([false, true, false]);
      stop();
      yield* answers(["workspace.described"]);
      expect(heard).toEqual([false, true, false]);
    }),
  );
});
