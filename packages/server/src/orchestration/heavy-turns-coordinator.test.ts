import { describe, expect, it } from "@effect/vitest";
import type { HeavySteps, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { makeHeavyTurns, type ResizeInput } from "./heavy-turns-coordinator.ts";
import { makeMemoryKills, MemoryKills } from "./memory-kills.ts";

const A = "thread-a" as ThreadId;
const B = "thread-b" as ThreadId;
const C = "thread-c" as ThreadId;
const MACHINE = "build-box";

/** One shared machine: every resize is granted for 30 minutes, and what was asked is kept. */
const world = (heavySteps?: HeavySteps) => {
  const resized: Array<{ readonly thread: ThreadId; readonly input: ResizeInput }> = [];
  const told: Array<{ readonly thread: ThreadId; readonly text: string; readonly steer: boolean }> =
    [];
  const kills = makeMemoryKills();
  const turns = makeHeavyTurns({
    machineOf: () => Effect.succeed(MACHINE),
    charterOf: () => Effect.succeed(heavySteps === undefined ? {} : { heavySteps }),
    resize: (thread, input) =>
      Effect.sync(() => {
        resized.push({ thread, input });
        return input.size === "default"
          ? { kind: "resized" as const, state: "released" as const, machine: MACHINE }
          : {
              kind: "resized" as const,
              state: "grown" as const,
              size: input.size,
              until: 30 * 60_000,
              machine: MACHINE,
            };
      }),
    runtimes: {
      sendNotice: (thread, _key, input, options) =>
        Effect.sync(() => {
          told.push({ thread, text: input.text, steer: options?.steer === true });
          return { kind: "sent" } as never;
        }),
    },
    titleOf: (thread) => Effect.succeed(`worker ${thread.slice(-1)}`),
  }).pipe(Effect.provideService(MemoryKills, kills));
  return { turns, resized, told, kills };
};

const heavy = { size: "large", reason: "bun run check" };

describe("heavy steps on a shared machine", () => {
  it.effect("puts a third heavy step in line, and gives it the room when one is given back", () =>
    Effect.gen(function* () {
      const { turns: make, resized, told } = world();
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      yield* turns.ask(B, heavy);
      const third = yield* turns.ask(C, heavy);
      expect(third).toMatchObject({ kind: "queued", position: 1 });
      // Nothing was asked of the machine for C while it waited.
      expect(resized.filter((each) => each.thread === C)).toEqual([]);

      yield* turns.ask(A, { size: "default" });
      expect(resized.at(-1)).toEqual({ thread: C, input: { ...heavy, minutes: undefined } });
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({ thread: C, steer: true });
    }).pipe(Effect.scoped),
  );

  it.effect("grows the machine instead, where the workspace says so", () =>
    Effect.gen(function* () {
      const { turns: make, resized } = world("grow");
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      yield* turns.ask(B, heavy);
      const third = yield* turns.ask(C, heavy);
      expect(third).toMatchObject({ kind: "resized", state: "grown", size: "xlarge" });
      expect(resized.at(-1)).toMatchObject({ thread: C, input: { size: "xlarge" } });
    }).pipe(Effect.scoped),
  );

  it.effect("grows a worker killed twice for memory while it ran alone, and tells it", () =>
    Effect.gen(function* () {
      const { turns: make, resized, told, kills } = world();
      const turns = yield* make;
      yield* turns.ask(A, heavy);
      yield* kills.report(MACHINE, 1_000);
      expect(resized.filter((each) => each.input.size === "xlarge")).toEqual([]);
      yield* kills.report(MACHINE, 10 * 60_000);
      expect(resized.at(-1)).toMatchObject({
        thread: A,
        input: { size: "xlarge", minutes: 30 },
      });
      expect(told.at(-1)).toMatchObject({ thread: A, steer: true });
    }).pipe(Effect.scoped),
  );
});
