import { describe, expect, it } from "@effect/vitest";
import { AppToolError, type HeavySteps, type ThreadId } from "@gram/contracts";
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
 * One shared machine: each resize lasts the minutes asked (default 30), and what was asked is
 * kept. `refuse` sizes the provider refuses; `unreachable` threads a note can't be sent to.
 */
const world = (
  options: {
    readonly heavySteps?: HeavySteps;
    readonly refuse?: ReadonlyArray<string>;
    readonly unreachable?: ReadonlyArray<ThreadId>;
    /** How long the provider says it holds a size, overriding the minutes asked. */
    readonly providerHolds?: number;
    /** Sizes the provider answers `waiting` for. */
    readonly waitingFor?: ReadonlyArray<string>;
    /** The provider's answer to a give-back fails. */
    readonly failGiveBack?: boolean;
    /** The machine keeps the size it has (an orchestrator's own). */
    readonly fixed?: boolean;
  } = {},
) => {
  const resized: Array<{ readonly thread: ThreadId; readonly input: ResizeInput }> = [];
  const told: Array<{ readonly thread: ThreadId; readonly text: string; readonly steer: boolean }> =
    [];
  const kills = makeMemoryKills();
  const wakes = new Map<ThreadId, number>();
  const turns = makeHeavyTurns({
    machineOf: () => Effect.succeed({ name: MACHINE, fixed: options.fixed === true }),
    charterOf: () =>
      Effect.succeed(options.heavySteps === undefined ? {} : { heavySteps: options.heavySteps }),
    resize: (thread, input) =>
      Effect.gen(function* () {
        resized.push({ thread, input });
        const now = yield* Clock.currentTimeMillis;
        if (input.size === "default")
          return options.failGiveBack === true
            ? yield* new AppToolError({ tool: "request_resources", message: "unreachable" })
            : { kind: "resized" as const, state: "released" as const, machine: MACHINE };
        if (options.waitingFor?.includes(input.size) === true)
          return { kind: "resized" as const, state: "waiting" as const, machine: MACHINE };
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
          until: now + (options.providerHolds ?? input.minutes ?? 30) * MIN,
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
      expect(again).toMatchObject({ kind: "notExtended", until: 30 * MIN });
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

describe("the room's turn, whatever the provider answers", () => {
  it.effect("ends at the minutes asked, though the provider keeps the size longer", () =>
    Effect.gen(function* () {
      const { turns: make, told } = world({ providerHolds: 90 });
      const turns = yield* make;
      yield* turns.ask(A, { ...heavy, minutes: 20 });
      expect(yield* turns.ask(B, heavy)).toMatchObject({ askAgainAt: 22 * MIN });
      yield* TestClock.adjust("20 minutes");
      yield* TestClock.adjust("30 seconds");
      expect(told.map((each) => each.thread)).toEqual([B]);
    }).pipe(Effect.scoped),
  );

  it.effect("frees the room when the provider's answer to a give-back fails", () =>
    Effect.gen(function* () {
      const { turns: make, told } = world({ failGiveBack: true });
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      yield* turns.ask(B, heavy);
      const gaveBack = yield* Effect.flip(turns.ask(A, { size: "default" }));
      expect(gaveBack.message).toBe("unreachable");
      expect(told.map((each) => each.thread)).toEqual([B]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps one in turn when the provider refuses the size, not the whole line", () =>
    Effect.gen(function* () {
      const { turns: make, told } = world({ refuse: ["large"] });
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      yield* turns.ask(B, heavy);
      yield* turns.ask(C, heavy);
      yield* turns.ask(A, { size: "default" });
      expect(told.map((each) => each.thread)).toEqual([B]);
    }).pipe(Effect.scoped),
  );

  it.effect("grows once, not past two at once", () =>
    Effect.gen(function* () {
      const { turns: make } = world({ heavySteps: "grow" });
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      expect(yield* turns.ask(B, heavy)).toMatchObject({ state: "grown", size: "xlarge" });
      expect(yield* turns.ask(C, heavy)).toMatchObject({ kind: "queued" });
    }).pipe(Effect.scoped),
  );

  it.effect("takes turns while the larger size only waits for room on its node", () =>
    Effect.gen(function* () {
      const { turns: make } = world({ heavySteps: "grow", waitingFor: ["xlarge"] });
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      expect(yield* turns.ask(B, heavy)).toMatchObject({ kind: "queued" });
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

  it.effect("takes turns on a machine of a fixed size, asking its provider nothing", () =>
    Effect.gen(function* () {
      const { turns: make, resized, told } = world({ fixed: true, heavySteps: "grow" });
      const turns = yield* make;
      const first = yield* turns.ask(A, heavy);
      expect(first).toMatchObject({ kind: "turn", machine: MACHINE, until: 30 * MIN });
      expect(yield* turns.ask(B, heavy)).toMatchObject({ kind: "queued", position: 1 });

      const back = yield* turns.ask(A, { size: "default" });
      expect(back).toMatchObject({ kind: "turn", machine: MACHINE });
      expect(back).not.toHaveProperty("until");
      expect(told.map((each) => each.thread)).toEqual([B]);
      expect(told[0]?.text).toContain("run it at the size it has");
      expect(resized).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("tells a worker killed twice on a machine of a fixed size that it can't grow", () =>
    Effect.gen(function* () {
      const { turns: make, resized, told } = world({ fixed: true });
      const turns = yield* make;
      yield* turns.ask(A, { ...heavy, minutes: 60 });
      yield* turns.memoryKilled(MACHINE, 0, [A]);
      yield* TestClock.adjust("5 minutes");
      yield* turns.memoryKilled(MACHINE, 5 * MIN, [A]);
      expect(told.map((each) => each.thread)).toEqual([A]);
      expect(told[0]?.text).toContain("its size is fixed");
      expect(resized).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

describe("turns taken for jobs", () => {
  it.effect("holds the machine's room for the full turn of a job that starts at once", () =>
    Effect.gen(function* () {
      const { turns: make, resized } = world();
      const turns = yield* make;
      expect(yield* turns.jobs.take(A, "job", "lint")).toEqual({ kind: "run" });
      expect(resized.at(-1)).toMatchObject({ thread: A, input: { size: "large", minutes: 120 } });
      yield* TestClock.adjust("45 minutes");
      yield* turns.jobs.ended(A, "job");
      expect(resized.at(-1)).toMatchObject({ thread: A, input: { size: "default" } });
    }).pipe(Effect.scoped),
  );

  it.effect("renews a short manual hold at its requested size when the job starts", () =>
    Effect.gen(function* () {
      const { turns: make, resized } = world();
      const turns = yield* make;
      yield* turns.ask(A, { ...heavy, size: "xlarge", minutes: 10 });
      yield* TestClock.adjust("3 minutes");
      expect(yield* turns.jobs.take(A, "job", "lint")).toEqual({ kind: "run" });
      expect(resized.at(-1)).toMatchObject({ thread: A, input: { size: "xlarge", minutes: 120 } });
      yield* turns.jobs.ended(A, "job");
      expect(resized.at(-1)).toMatchObject({ thread: A, input: { size: "default" } });
    }).pipe(Effect.scoped),
  );

  it.effect("renews the room when a job starts after waiting in line", () =>
    Effect.gen(function* () {
      const { turns: make, resized } = world();
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      expect(yield* turns.jobs.take(B, "queued", "lint")).toMatchObject({ kind: "queued" });
      yield* turns.ask(C, heavy);
      yield* turns.ask(A, { size: "default" });
      yield* TestClock.adjust("4 minutes");
      expect(yield* turns.jobs.take(B, "job", "lint")).toEqual({ kind: "run" });
      expect(resized.at(-1)).toMatchObject({ thread: B, input: { size: "large", minutes: 120 } });
      yield* turns.jobs.ended(B, "job");
      expect(resized.at(-2)).toMatchObject({ thread: B, input: { size: "default" } });
      expect(resized.at(-1)).toMatchObject({ thread: C, input: { size: "large" } });
    }).pipe(Effect.scoped),
  );

  it.effect("drops pending growth when a job still has to wait in line", () =>
    Effect.gen(function* () {
      const { turns: make, resized } = world({ heavySteps: "grow", waitingFor: ["xlarge"] });
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      expect(yield* turns.jobs.take(B, "queued", "lint")).toMatchObject({ kind: "queued" });
      expect(resized.at(-1)).toMatchObject({ thread: B, input: { size: "default" } });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the remaining minutes of a running job when a memory kill grows its machine",
    () =>
      Effect.gen(function* () {
        const { turns: make, resized } = world();
        const turns = yield* make;
        yield* turns.jobs.take(A, "job", "lint");
        yield* turns.memoryKilled(MACHINE, 0, [A]);
        yield* TestClock.adjust("10 minutes");
        yield* turns.memoryKilled(MACHINE, 10 * MIN, [A]);
        expect(resized.at(-1)).toMatchObject({
          thread: A,
          input: { size: "xlarge", minutes: 110 },
        });
        yield* turns.jobs.ended(A, "job");
        expect(resized.at(-1)).toMatchObject({ thread: A, input: { size: "default" } });
      }).pipe(Effect.scoped),
  );

  it.effect("holds a job's turn until the job ends, however long it runs", () =>
    Effect.gen(function* () {
      // Even if the provider caps the resize, don't admit another job beside one still running.
      const { turns: make, told } = world({ providerHolds: 30 });
      const turns = yield* make;
      expect(yield* turns.jobs.take(A, "job-1", "lint")).toEqual({ kind: "run" });
      expect(yield* turns.ask(B, heavy)).toMatchObject({ kind: "queued" });
      yield* TestClock.adjust("45 minutes");
      expect(told).toEqual([]);
      // Neither another ask nor a give-back by hand ends it, and another job's end doesn't.
      expect(yield* turns.ask(A, heavy)).toMatchObject({ kind: "notExtended" });
      expect(yield* turns.ask(A, { size: "default" })).toMatchObject({ kind: "notExtended" });
      expect(yield* turns.jobs.take(A, "job-2", "tests")).toMatchObject({ kind: "refused" });
      yield* turns.jobs.ended(A, "job-2");
      expect(told).toEqual([]);

      yield* turns.jobs.ended(A, "job-1");
      expect(told.map((each) => each.thread)).toEqual([B]);
    }).pipe(Effect.scoped),
  );

  it.effect("passes on a turn that came for a job nobody started within five minutes", () =>
    Effect.gen(function* () {
      const { turns: make, told, resized } = world();
      const turns = yield* make;
      yield* turns.jobs.take(A, "job-1", "lint");
      expect(yield* turns.jobs.take(B, "job-2", "tests")).toMatchObject({ kind: "queued" });
      yield* turns.ask(C, heavy);
      yield* turns.jobs.ended(A, "job-1");
      expect(told.map((each) => each.thread)).toEqual([B]);
      expect(told[0]?.text).toContain("start_job with heavy again");
      expect(resized.at(-1)).toMatchObject({ thread: B, input: { size: "large", minutes: 5 } });
      yield* TestClock.adjust("6 minutes");
      expect(told.map((each) => each.thread)).toEqual([B, C]);
      expect(yield* turns.jobs.take(B, "job-3", "tests")).toMatchObject({ kind: "queued" });
    }).pipe(Effect.scoped),
  );

  it.effect("starts a job in the turn its worker already has, and gives that back at its end", () =>
    Effect.gen(function* () {
      const { turns: make, told } = world({ fixed: true });
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      yield* turns.ask(B, heavy);
      expect(yield* turns.jobs.take(A, "job-1", "lint")).toEqual({ kind: "run" });
      yield* turns.jobs.ended(A, "job-1");
      expect(told.map((each) => each.thread)).toEqual([B]);
    }).pipe(Effect.scoped),
  );
});
