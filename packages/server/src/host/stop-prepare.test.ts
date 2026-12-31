import { describe, expect, it } from "@effect/vitest";
import { HostUnavailable } from "@gram/contracts";
import { HostFailed } from "@gram/contracts/host";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { SHARED_FLUSH_MS } from "./budgets.ts";
import { makeStopMarks } from "./stop-marks.ts";
import { prepareStop, type StopResumeDeps } from "./stop-prepare.ts";
import { MACHINE, THREADS } from "./stop-resume-test-fixtures.ts";

const IDLE = { turns: 0, terminals: 0, clones: 0, checks: 0 };

/**
 * A machine whose host answers each prepare with `answer`, and whose shared folder's last flush
 * runs `flush`: what was taken back, and the stop marks, as a stop is readied there.
 */
const world = (options: {
  readonly answer?: Effect.Effect<{ idle: boolean }, HostFailed | HostUnavailable>;
  readonly flush?: Effect.Effect<number | undefined>;
  /** What its host names in its hello; one that counts what runs detached on it when left out. */
  readonly features?: ReadonlyArray<string>;
  /** Whether a spawn holds a seat there. */
  readonly spawning?: boolean;
}) => {
  const stops = makeStopMarks();
  const cancelled: string[] = [];
  const asked: string[] = [];
  const deps = {
    hosts: {
      connection: () =>
        Effect.succeed({
          hello: { capabilities: [], features: options.features ?? ["stop-detached"] },
          stop: {
            cancel: Effect.sync(() => void cancelled.push("cancel")),
            prepare: () => {
              asked.push("prepare");
              return Effect.map(options.answer ?? Effect.succeed({ idle: true }), (said) => ({
                ...said,
                busy: IDLE,
                kept: [],
              }));
            },
          },
        }),
      stops,
    },
    store: { listThreads: Effect.succeed(THREADS) },
    runtimes: { restSession: () => Effect.succeed("rested") },
    ...(options.flush === undefined ? {} : { sharedFlush: () => options.flush! }),
    ...(options.spawning === undefined ? {} : { spawning: () => options.spawning! }),
  } as unknown as StopResumeDeps;
  return { deps, stops, cancelled, asked };
};

describe("readying a machine to stop, not forced", () => {
  it.effect("is no idle while its shared folder's last flush left a file unsent", () =>
    Effect.gen(function* () {
      const { deps, stops, cancelled } = world({ flush: Effect.succeed(1) });
      const prepared = yield* prepareStop(deps, MACHINE);
      expect(prepared.idle).toBe(false);
      expect(cancelled).toEqual(["cancel"]);
      expect(stops.holding(MACHINE)).toBe(false);
    }),
  );

  it.effect("is no idle when its shared folder's flush couldn't say, or ran out of time", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const unknown = world({ flush: Effect.succeed(undefined) });
        expect((yield* prepareStop(unknown.deps, MACHINE)).idle).toBe(false);
        expect(unknown.stops.holding(MACHINE)).toBe(false);
        const late = world({ flush: Effect.never });
        const fiber = yield* Effect.forkScoped(prepareStop(late.deps, MACHINE));
        yield* TestClock.adjust(SHARED_FLUSH_MS + 1);
        expect((yield* Fiber.join(fiber)).idle).toBe(false);
        expect(late.stops.holding(MACHINE)).toBe(false);
      }),
    ),
  );

  it.effect("is no idle when the stop is taken back while its shared folder is flushed", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const flushing = yield* Deferred.make<number | undefined>();
        const { deps, stops } = world({ flush: Deferred.await(flushing) });
        const fiber = yield* Effect.forkScoped(prepareStop(deps, MACHINE));
        yield* Effect.yieldNow;
        stops.cancel(MACHINE);
        yield* Deferred.succeed(flushing, 0);
        const prepared = yield* Fiber.join(fiber);
        expect(prepared.idle).toBe(false);
        expect(prepared.note).toContain("taken back");
        expect(stops.holding(MACHINE)).toBe(false);
      }),
    ),
  );

  it.effect(
    "is idle, checked, and held stopped, once its host and its shared folder are done",
    () =>
      Effect.gen(function* () {
        const { deps, stops } = world({ flush: Effect.succeed(0) });
        expect(yield* prepareStop(deps, MACHINE)).toMatchObject({ idle: true, idleChecked: true });
        expect(stops.holding(MACHINE)).toBe(true);
      }),
  );

  it.effect("is no idle while a worker is on its way to it, and its host isn't asked", () =>
    Effect.gen(function* () {
      const { deps, stops, asked } = world({ flush: Effect.succeed(0), spawning: true });
      expect(yield* prepareStop(deps, MACHINE)).toMatchObject({
        idle: false,
        note: "A worker is on its way to it.",
      });
      expect(asked).toEqual([]);
      expect(stops.holding(MACHINE)).toBe(false);
      // A forced stop goes on whatever comes.
      expect((yield* prepareStop(deps, MACHINE, { force: true })).idle).toBe(true);
    }),
  );

  it.effect("says nothing checked of a host that can't count what runs detached on it", () =>
    Effect.gen(function* () {
      const { deps } = world({ flush: Effect.succeed(0), features: [] });
      const prepared = yield* prepareStop(deps, MACHINE);
      expect(prepared.idle).toBe(true);
      expect(prepared.idleChecked).toBeUndefined();
    }),
  );
});

describe("readying a machine to stop", () => {
  it.effect("holds it as stopping from before its host is asked, so a session waits for it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const answer = yield* Deferred.make<{ idle: boolean }>();
        const { deps, stops } = world({ answer: Deferred.await(answer) });
        const fiber = yield* Effect.forkScoped(prepareStop(deps, MACHINE));
        yield* Effect.yieldNow;
        expect(stops.holding(MACHINE)).toBe(true);
        yield* Deferred.succeed(answer, { idle: false });
        expect((yield* Fiber.join(fiber)).idle).toBe(false);
        // Not stopping after all: its sessions open on it again.
        expect(stops.holding(MACHINE)).toBe(false);
      }),
    ),
  );

  it.effect("lets go of that hold when its host can't be asked", () =>
    Effect.gen(function* () {
      for (const error of [
        new HostFailed({ message: "It refused." }),
        new HostUnavailable({ hostId: MACHINE, message: "That machine is offline." }),
      ]) {
        const { deps, stops } = world({ answer: Effect.fail(error) });
        yield* prepareStop(deps, MACHINE).pipe(Effect.ignore);
        expect(stops.holding(MACHINE)).toBe(false);
      }
    }),
  );

  it.effect("still stops a forced one whose shared folder left a file unsent, unchecked", () =>
    Effect.gen(function* () {
      const { deps, stops } = world({ flush: Effect.succeed(2) });
      const prepared = yield* prepareStop(deps, MACHINE, { force: true });
      expect(prepared.idle).toBe(true);
      expect(prepared.idleChecked).toBeUndefined();
      expect(stops.holding(MACHINE)).toBe(true);
    }),
  );

  it.effect("owes nothing for a connection lost and made while it was only being readied", () =>
    Effect.scoped(
      Effect.gen(function* () {
        // A relay that redials mid-prepare, as a drain asks, while the host turns out to be at
        // work: the machine was never stopped, so nothing waits on a resume of it.
        const answer = yield* Deferred.make<{ idle: boolean }>();
        const { deps, stops } = world({ answer: Deferred.await(answer) });
        const fiber = yield* Effect.forkScoped(prepareStop(deps, MACHINE));
        yield* Effect.yieldNow;
        stops.away(MACHINE);
        stops.arrive(MACHINE, {});
        yield* Deferred.succeed(answer, { idle: false });
        expect((yield* Fiber.join(fiber)).idle).toBe(false);
        expect(stops.owes(MACHINE)).toBe(false);
        expect(stops.resuming(MACHINE)).toBe(false);
        expect(stops.holding(MACHINE)).toBe(false);
        expect(stops.stoppedAt(MACHINE)).toBeUndefined();
      }),
    ),
  );

  it.effect(
    "owes nothing for a redial from the same boot, and a take-back leaves nothing owed",
    () =>
      Effect.gen(function* () {
        // Readied, idle and checked, and the relay redials on the same boot before the provider
        // decides; it then keeps the machine and takes the stop back.
        const { deps, stops } = world({ flush: Effect.succeed(0) });
        stops.arrive(MACHINE, { diskId: "disk-1", bootId: "boot-1" });
        expect((yield* prepareStop(deps, MACHINE)).idle).toBe(true);
        stops.away(MACHINE);
        expect(stops.arrive(MACHINE, { diskId: "disk-1", bootId: "boot-1" })).toEqual({
          kind: "redial",
        });
        expect(stops.owes(MACHINE)).toBe(false);
        expect(stops.holding(MACHINE)).toBe(true);
        stops.cancel(MACHINE);
        expect(stops.owes(MACHINE)).toBe(false);
        expect(stops.resuming(MACHINE)).toBe(false);
        expect(stops.holding(MACHINE)).toBe(false);
      }),
  );

  it.effect("owes a resume once the readied machine really stopped and a new boot dials in", () =>
    Effect.gen(function* () {
      const { deps, stops } = world({ flush: Effect.succeed(0) });
      stops.arrive(MACHINE, { diskId: "disk-1", bootId: "boot-1" });
      yield* prepareStop(deps, MACHINE);
      stops.away(MACHINE);
      stops.arrive(MACHINE, { diskId: "disk-1", bootId: "boot-1" });
      stops.away(MACHINE);
      expect(stops.arrive(MACHINE, { diskId: "disk-1", bootId: "boot-2" })).toEqual({
        kind: "restarted",
      });
      expect(stops.owes(MACHINE)).toBe(true);
    }),
  );

  it.effect("lets go of its hold however it ends, a defect too", () =>
    Effect.gen(function* () {
      const { deps, stops } = world({ answer: Effect.die(new Error("a bug")) });
      yield* prepareStop(deps, MACHINE).pipe(Effect.exit);
      expect(stops.holding(MACHINE)).toBe(false);
    }),
  );
});

const stopWith = (presence?: (cwd: string) => Effect.Effect<boolean | undefined>) => {
  const { stops } = world({});
  const blocked = THREADS.filter((thread) => ["t-worker", "t-here"].includes(thread.id));
  for (const thread of blocked) stops.block(MACHINE, thread.id, "Nothing was kept of it.");
  const deps = {
    hosts: {
      connection: () =>
        Effect.succeed({
          ...(presence === undefined ? {} : { git: { presence } }),
          hello: { capabilities: [], features: ["stop-detached"] },
          stop: {
            cancel: Effect.void,
            prepare: () => Effect.succeed({ idle: true, busy: IDLE, kept: [] }),
          },
        }),
      stops,
    },
    store: { listThreads: Effect.succeed(blocked) },
    runtimes: { restSession: () => Effect.succeed("none") },
  } as unknown as StopResumeDeps;
  return Effect.map(prepareStop(deps, MACHINE), (prepared) =>
    prepared.kept.map(({ threadId, pushed }) => ({ threadId, pushed })),
  );
};
describe("a folder that wasn't put back at the last resume", () => {
  const worker = { threadId: "t-worker", pushed: false };
  const here = { threadId: "t-here", pushed: false };

  it.effect("isn't named as unsafe when the machine says it isn't there", () =>
    Effect.gen(function* () {
      expect(yield* stopWith(() => Effect.succeed(false))).toEqual([]);
      expect(yield* stopWith((cwd) => Effect.succeed(cwd.endsWith("/here")))).toEqual([here]);
    }),
  );

  it.effect("is unsafe when it is there, or the machine couldn't say", () =>
    Effect.scoped(
      Effect.gen(function* () {
        for (const presence of [
          () => Effect.succeed(true),
          () => Effect.succeed(undefined),
          undefined,
        ])
          expect(yield* stopWith(presence)).toEqual([worker, here]);
        const late = yield* Effect.forkScoped(stopWith(() => Effect.never));
        yield* TestClock.adjust("11 seconds");
        expect(yield* Fiber.join(late)).toEqual([worker, here]);
      }),
    ),
  );
});
