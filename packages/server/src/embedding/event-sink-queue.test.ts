import { expect, it } from "@effect/vitest";
import type { SinkEvent } from "@gram/contracts/server";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { EventHub, isOwnEvent } from "../events/event-hub.ts";
import { hasGit } from "../git/test-repo.ts";
import { OrchestrationMemory } from "../orchestration/memory.ts";
import {
  completeTurn,
  makeWorld,
  openOrchestrator,
  settle,
  waitReal,
  waitSent,
  waitStatus,
  withServer,
} from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { makeEventSink, recorded } from "./event-sink.ts";
import { storeSinkReaders } from "./sink-readers.ts";

/** A sink over the server's own events, and what its receiver took. */
const receiver = (destination?: () => string, enabled = () => true) =>
  Effect.gen(function* () {
    const held: Array<SinkEvent> = [];
    const store = yield* ThreadStore;
    const hub = yield* EventHub;
    let current: string | undefined;
    yield* makeEventSink({
      ...(destination ? { destination } : {}),
      endpoint: ({ source, events }) =>
        Effect.sync(() => {
          if (current !== source) held.length = 0;
          current = source;
          for (const event of events) if (event.seq === held.length + 1) held.push(event);
          return { ack: held.length };
        }),
      file: ":memory:",
      on: Effect.sync(enabled),
      threads: store.listThreads,
      ...storeSinkReaders(store, yield* OrchestrationMemory),
      events: hub.ownEvents((event) => !isOwnEvent(event) && recorded(event), "test sink"),
      retryBase: Duration.millis(5),
      retryMax: Duration.millis(20),
      recheck: Duration.millis(5),
    });
    return held;
  });

const sunk = receiver();

const task = (taskId: string) =>
  ({ taskId, kind: "shell", description: "Run the tests", startedAt: 1 }) as const;

it.live.skipIf(!hasGit)("reports unchanged live tasks in the replacement source's opening", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    yield* withServer(
      world,
      Effect.gen(function* () {
        const { thread } = yield* openOrchestrator(world);
        const hub = yield* EventHub;
        let destination = "first";
        const held = yield* receiver(() => destination);
        yield* settle;
        yield* hub.publish({ type: "thread.background", threadId: thread.id, tasks: [task("a")] });
        yield* waitReal(
          "the live task",
          Effect.sync(() => held.some(({ type }) => type === "thread.background")),
        );
        const first = held[0];
        destination = "second";
        yield* waitReal(
          "a replacement source",
          Effect.sync(() => held.length > 0 && held[0] !== first),
        );
        expect(held[0]?.data["restarted"]).toBeUndefined();
        expect(held[0]?.data["threads"]).toContainEqual(
          expect.objectContaining({ id: thread.id, background: 1 }),
        );
      }),
    );
  }),
);

it.live.skipIf(!hasGit)("includes work that began while the event sink was off", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    yield* withServer(
      world,
      Effect.gen(function* () {
        const { thread } = yield* openOrchestrator(world);
        const hub = yield* EventHub;
        let on = false;
        const held = yield* receiver(undefined, () => on);
        yield* hub.publish({ type: "thread.background", threadId: thread.id, tasks: [task("a")] });
        yield* settle;
        on = true;
        yield* waitReal(
          "the opening",
          Effect.sync(() => held.length > 0),
        );
        expect(held[0]?.data["threads"]).toContainEqual(
          expect.objectContaining({ id: thread.id, background: 1 }),
        );
      }),
    );
  }),
);

it.live.skipIf(!hasGit)("sends how many background tasks run only when that changes", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    yield* withServer(
      world,
      Effect.gen(function* () {
        const { thread } = yield* openOrchestrator(world);
        const hub = yield* EventHub;
        const held = yield* sunk;
        yield* settle;
        const running = () =>
          held.flatMap(({ type, data }) => (type === "thread.background" ? [data["running"]] : []));
        for (const tasks of [[], [task("a")], [task("b")], [task("a"), task("b")], []])
          yield* hub.publish({ type: "thread.background", threadId: thread.id, tasks });
        yield* waitReal(
          "the last task's end",
          Effect.sync(() => running().at(-1) === 0),
        );
        expect(running()).toEqual([1, 2, 0]);
      }),
    );
  }),
);

it.live.skipIf(!hasGit)(
  "sends how many messages wait only when that changes, so a turn with none waiting sends nothing",
  () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { thread, session } = yield* openOrchestrator(world);
          const runtimes = yield* ThreadRuntimes;
          const held = yield* sunk;
          yield* settle;
          const counts = () =>
            held.flatMap(({ type, data }) => (type === "thread.queue" ? [data["queued"]] : []));

          yield* runtimes.send(thread.id, { text: "one" });
          yield* waitSent(thread.id, 2);
          yield* waitStatus(thread.id, "running");
          yield* completeTurn(session);
          yield* settle;
          yield* waitReal(
            "the turn's end",
            Effect.sync(() => held.some(({ data }) => data["status"] === "running")),
          );
          expect(counts()).toEqual([]);

          yield* runtimes.send(thread.id, { text: "two" });
          yield* waitSent(thread.id, 3);
          yield* waitStatus(thread.id, "running");
          yield* runtimes.send(thread.id, { text: "three" });
          yield* waitReal(
            "the waiting message",
            Effect.sync(() => counts().length === 1),
          );
          expect(counts()).toEqual([1]);

          const later = yield* sunk;
          yield* waitReal(
            "a new receiver's opening",
            Effect.sync(() => later.length > 0),
          );
          const threads = later[0]!.data["threads"] as ReadonlyArray<Record<string, unknown>>;
          expect(threads.find(({ id }) => id === thread.id)).toMatchObject({ queued: 1 });

          yield* session.completeTurn();
          yield* waitSent(thread.id, 4);
          yield* waitReal(
            "the empty queue",
            Effect.sync(() => counts().length === 2 && later.at(-1)),
          );
          expect(counts()).toEqual([1, 0]);
        }),
      );
    }),
);
