import { describe, expect, it } from "@effect/vitest";
import type { HeavySteps, ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { makeHeavyTurns, type ResizeInput } from "./heavy-turns-coordinator.ts";
import { makeMemoryKills, MemoryKills } from "./memory-kills.ts";

const A = "thread-a" as ThreadId;
const B = "thread-b" as ThreadId;
const C = "thread-c" as ThreadId;
const MACHINE = "build-box";
const MIN = 60_000;

/**
 * One shared machine: every resize is granted for 30 minutes from now, and what was asked is
 * kept. `refuse` sizes the provider refuses; `unreachable` threads a note can't be sent to.
 */
const world = (
  options: {
    readonly heavySteps?: HeavySteps;
    readonly refuse?: ReadonlyArray<string>;
    readonly unreachable?: ReadonlyArray<ThreadId>;
  } = {},
) => {
  const resized: Array<{ readonly thread: ThreadId; readonly input: ResizeInput }> = [];
  const told: Array<{ readonly thread: ThreadId; readonly text: string; readonly steer: boolean }> =
    [];
  const kills = makeMemoryKills();
  const wakes = new Map<ThreadId, number>();
  const turns = makeHeavyTurns({
    machineOf: () => Effect.succeed(MACHINE),
    charterOf: () =>
      Effect.succeed(options.heavySteps === undefined ? {} : { heavySteps: options.heavySteps }),
    resize: (thread, input) =>
      Effect.gen(function* () {
        resized.push({ thread, input });
        const now = yield* Clock.currentTimeMillis;
        if (input.size === "default")
          return { kind: "resized" as const, state: "released" as const, machine: MACHINE };
        if (options.refuse?.includes(input.size) === true)
          return {
            kind: "refused" as const,
            message: "past what the organisation allows",
            machine: MACHINE,
          };
        return {
          kind: "resized" as const,
          state: "grown" as const,
          size: input.size,
          until: now + 30 * MIN,
          machine: MACHINE,
        };
      }),
    runtimes: {
      sendNotice: (thread, _key, input, notice) =>
        options.unreachable?.includes(thread) === true
          ? Effect.die("the thread is gone")
          : Effect.sync(() => {
              told.push({ thread, text: input.text, steer: notice?.steer === true });
              return { kind: "sent" } as never;
            }),
    },
    titleOf: (thread) => Effect.succeed(`worker ${thread.slice(-1)}`),
    fallbackWake: {
      set: (thread, at) =>
        Effect.sync(() => {
          wakes.set(thread, at);
          return `wake-${thread}`;
        }),
      cancel: (thread) => Effect.sync(() => void wakes.delete(thread)),
    },
  }).pipe(Effect.provideService(MemoryKills, kills));
  return { turns, resized, told, kills, wakes };
};

const heavy = { size: "large", reason: "bun run check" };

describe("heavy steps on a shared machine", () => {
  it.effect("puts a second heavy step in line, and gives it the room when one is given back", () =>
    Effect.gen(function* () {
      const { turns: make, resized, told, wakes } = world();
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      const second = yield* turns.ask(B, heavy);
      expect(second).toMatchObject({ kind: "queued", position: 1, askAgainAt: 32 * MIN });
      // Nothing was asked of the machine for B while it waited, and a wake outlives a restart.
      expect(resized.filter((each) => each.thread === B)).toEqual([]);
      expect(wakes.get(B)).toBe(32 * MIN);

      yield* turns.ask(A, { size: "default" });
      expect(resized.at(-1)).toEqual({ thread: B, input: { ...heavy, minutes: undefined } });
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({ thread: B, steer: true });
      expect(wakes.has(B)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("doesn't extend a hold while another worker waits for the room", () =>
    Effect.gen(function* () {
      const { turns: make, resized } = world();
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      yield* turns.ask(B, heavy);
      const before = resized.length;
      const again = yield* turns.ask(A, heavy);
      expect(again).toMatchObject({ kind: "kept", until: 30 * MIN });
      expect(resized).toHaveLength(before);
    }).pipe(Effect.scoped),
  );

  it.effect("gives the room to the next in line when a hold runs out unreturned", () =>
    Effect.gen(function* () {
      const { turns: make, told } = world();
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      yield* turns.ask(B, heavy);
      yield* TestClock.adjust("30 minutes");
      yield* TestClock.adjust("30 seconds");
      expect(told.map((each) => each.thread)).toEqual([B]);
    }).pipe(Effect.scoped),
  );

  it.effect("gives back a turn whose note can't reach its worker, and moves the line on", () =>
    Effect.gen(function* () {
      const { turns: make, resized, told } = world({ unreachable: [B] });
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      yield* turns.ask(B, heavy);
      yield* turns.ask(C, heavy);
      yield* turns.ask(A, { size: "default" });
      expect(resized.filter((each) => each.thread === B).map((each) => each.input.size)).toEqual([
        "large",
        "default",
      ]);
      expect(told.map((each) => each.thread)).toEqual([C]);
    }).pipe(Effect.scoped),
  );

  it.effect("grows the machine instead, where the workspace says so", () =>
    Effect.gen(function* () {
      const { turns: make, resized } = world({ heavySteps: "grow" });
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      const second = yield* turns.ask(B, heavy);
      expect(second).toMatchObject({ kind: "resized", state: "grown", size: "xlarge" });
      expect(resized.at(-1)).toMatchObject({ thread: B, input: { size: "xlarge" } });
    }).pipe(Effect.scoped),
  );

  it.effect("takes turns, saying why, where the machine can't grow", () =>
    Effect.gen(function* () {
      const { turns: make } = world({ heavySteps: "grow", refuse: ["xlarge"] });
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      const second = yield* turns.ask(B, heavy);
      expect(second).toMatchObject({ kind: "queued" });
      expect(second.kind === "queued" ? second.said : "").toContain(
        "past what the organisation allows",
      );
    }).pipe(Effect.scoped),
  );
});

describe("a step killed for memory twice", () => {
  it.effect("grows the machine when only that worker's command ran both times, and tells it", () =>
    Effect.gen(function* () {
      const { turns: make, resized, told, kills } = world();
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      yield* TestClock.adjust("1 minute");
      yield* kills.report(MACHINE, MIN, [A]);
      expect(resized.filter((each) => each.input.size === "xlarge")).toEqual([]);
      yield* TestClock.adjust("10 minutes");
      yield* kills.report(MACHINE, 11 * MIN, [A]);
      expect(resized.at(-1)).toMatchObject({ thread: A, input: { size: "xlarge", minutes: 30 } });
      expect(told.at(-1)).toMatchObject({ thread: A, steer: true });
    }).pipe(Effect.scoped),
  );

  it.effect("doesn't grow it when another worker's command ran beside the step", () =>
    Effect.gen(function* () {
      const { turns: make, resized, kills } = world();
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      yield* TestClock.adjust("1 minute");
      yield* kills.report(MACHINE, MIN, [A, B]);
      yield* TestClock.adjust("10 minutes");
      yield* kills.report(MACHINE, 11 * MIN, [A, B]);
      expect(resized.filter((each) => each.input.size === "xlarge")).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("takes a kill reported from a clock ahead as seen now", () =>
    Effect.gen(function* () {
      const { turns: make, kills } = world();
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      yield* kills.report(MACHINE, 10 * 24 * 60 * MIN, [A]);
      // A's hold still stands: a kill from the future didn't run it out.
      expect(yield* turns.ask(B, heavy)).toMatchObject({ kind: "queued" });
      yield* TestClock.adjust("61 minutes");
      expect(yield* turns.killsOn(MACHINE)).toBeUndefined();
    }).pipe(Effect.scoped),
  );
});
