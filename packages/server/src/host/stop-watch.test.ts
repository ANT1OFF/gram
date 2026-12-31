import { expect, it } from "@effect/vitest";
import { HostId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { makeStopMarks } from "./stop-marks.ts";
import { watchStopStatus } from "./stop-watch.ts";

const ID = HostId.make("host-1");

const machine = () => {
  const watchers = new Set<() => void>();
  const tell = () => {
    for (const watcher of watchers) watcher();
  };
  const stops = makeStopMarks(undefined, undefined, tell);
  const deps = {
    store: { listThreads: Effect.succeed([]) } as never,
    hosts: {
      machines: { list: () => [{ id: ID, name: "box", confirmedAt: 1 }] },
      connection: () => Effect.succeed({}),
      stops,
      watch: (listener: () => void) => {
        watchers.add(listener);
        return () => watchers.delete(listener);
      },
    } as never,
  };
  return { deps, stops, tell, watchers };
};

it.effect("answers at once without a version, and with one that is no longer so", () =>
  Effect.gen(function* () {
    const { deps, stops } = machine();
    const first = yield* watchStopStatus(deps, { waitMs: 20_000 });
    expect(first.machines).toMatchObject([{ id: ID, online: true }]);
    stops.stopped(ID, []);
    const next = yield* watchStopStatus(deps, { seen: first.version, waitMs: 20_000 });
    expect(next.version).not.toBe(first.version);
    expect(next.machines[0]?.stoppedAt).toBeDefined();
  }),
);

it.effect("holds the call until something in the list changes, and not for anything else", () =>
  Effect.gen(function* () {
    const { deps, stops, tell, watchers } = machine();
    const { version } = yield* watchStopStatus(deps, { waitMs: 0 });
    const held = yield* Effect.forkScoped(
      watchStopStatus(deps, { seen: version, waitMs: 20_000 }),
      { startImmediately: true },
    );
    tell();
    yield* TestClock.adjust("5 seconds");
    expect(held.pollUnsafe()).toBeUndefined();
    // A thread that waits for the machine is heard of at once.
    yield* Effect.forkScoped(stops.wanting(ID, Effect.never), { startImmediately: true });
    yield* TestClock.adjust("30 millis");
    const wanted = yield* Fiber.join(held);
    expect(wanted.machines[0]?.wanted).toBe(true);
    expect(watchers.size).toBe(0);

    // What nobody announces is found within a second or so.
    const next = yield* Effect.forkScoped(
      watchStopStatus(deps, { seen: wanted.version, waitMs: 20_000 }),
      { startImmediately: true },
    );
    stops.stopped(ID, []);
    yield* TestClock.adjust("1100 millis");
    expect((yield* Fiber.join(next)).machines[0]?.stoppedAt).toBeDefined();
  }),
);

it.effect("answers what it was given once the wait is over", () =>
  Effect.gen(function* () {
    const { deps, watchers } = machine();
    const { version } = yield* watchStopStatus(deps);
    const held = yield* Effect.forkScoped(
      watchStopStatus(deps, { seen: version, waitMs: 60_000 }),
      { startImmediately: true },
    );
    yield* TestClock.adjust("24 seconds");
    expect(held.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("2 seconds");
    expect((yield* Fiber.join(held)).version).toBe(version);
    expect(watchers.size).toBe(0);
  }),
);
