import { describe, expect, it } from "@effect/vitest";
import { HostId, ThreadId } from "@gram/contracts/core";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { granted, memoryKilled, NO_TURNS } from "../orchestration/heavy-turns.ts";
import { makeMemoryKills, MemoryKills } from "../orchestration/memory-kills.ts";
import type { HostMemorySample } from "./memory-events.ts";
import { memoryReports, type MachineMemoryKill } from "./memory-reports.ts";

describe("reported memory kills", () => {
  it.effect("feeds solo failures to the growth rule and excludes a window with a neighbour", () => {
    const kills = makeMemoryKills();
    return Effect.gen(function* () {
      const host = HostId.make("m-shared");
      const holder = ThreadId.make("t-holder");
      const neighbour = ThreadId.make("t-neighbour");
      const now = yield* Clock.currentTimeMillis;
      let turns = granted(
        NO_TURNS,
        { thread: holder, size: "large", until: now + 30 * 60_000 },
        now,
      );
      const grow: ThreadId[] = [];
      let oomKills = 0;
      let busy: ReadonlyArray<ThreadId> = [holder];
      const connection = { memoryEvents: Effect.sync(() => ({ counterId: "1:2", oomKills })) };
      yield* kills.listen((_machine, at, worked) =>
        Effect.sync(() => {
          const next = memoryKilled(turns, at, worked);
          turns = next.turns;
          if (next.escalate !== undefined) grow.push(next.escalate);
        }),
      );
      const scan = yield* memoryReports(
        {
          machines: { list: () => [{ id: host, name: "worker-shared", onDemand: "worker" }] },
          connection: () => Effect.succeed(connection),
        },
        () => Effect.sync(() => busy),
        () => Effect.void,
      );
      const kill = TestClock.adjust("5 seconds").pipe(
        Effect.andThen(Effect.sync(() => void (oomKills += 1))),
        Effect.andThen(scan),
      );

      yield* scan;
      yield* kill;
      expect(grow).toEqual([]);
      yield* TestClock.adjust("3 minutes");
      yield* scan;
      busy = [holder, neighbour];
      yield* kill;
      expect(grow).toEqual([]);
      yield* TestClock.adjust("3 minutes");
      yield* scan;
      busy = [holder];
      yield* kill;
      expect(grow).toEqual([holder]);
    }).pipe(Effect.provideService(MemoryKills, kills));
  });

  it.effect("reports one incident per fresh increase and traces the full number of deaths", () => {
    const kills = makeMemoryKills();
    return Effect.gen(function* () {
      const id = HostId.make("m-memory");
      const name = "worker-memory";
      const notified: MachineMemoryKill[] = [];
      const admitted: string[] = [];
      const busy = [ThreadId.make("t-holder"), ThreadId.make("t-neighbour")];
      const admittedBusy: Array<ReadonlyArray<ThreadId> | undefined> = [];
      const windows: Array<{ host: HostId; since: number }> = [];
      let sample: HostMemorySample = { counterId: "1:2", oomKills: 10 };
      let kind: "worker" | "personal" | undefined = "worker";
      let available = true;
      const memoryEvents = Effect.sync(() => (available ? sample : undefined));
      let connection = { memoryEvents };
      yield* kills.listen((machine, _at, worked) =>
        Effect.sync(() => {
          admitted.push(machine);
          admittedBusy.push(worked);
        }),
      );
      const scan = yield* memoryReports(
        {
          machines: {
            list: () => [{ id, name, ...(kind === undefined ? {} : { onDemand: kind }) }],
          },
          connection: () => Effect.sync(() => connection),
        },
        (host, since) =>
          Effect.sync(() => {
            windows.push({ host, since });
            return busy;
          }),
        (note) => Effect.sync(() => void notified.push(note)),
      );
      const baselineAt = yield* Clock.currentTimeMillis;
      yield* scan;
      expect(notified).toEqual([]);
      yield* TestClock.adjust("5 seconds");
      available = false;
      yield* scan;
      yield* TestClock.adjust("5 seconds");
      available = true;
      sample = { ...sample, oomKills: 13 };
      yield* scan;
      yield* scan;
      expect(windows).toEqual([{ host: id, since: baselineAt }]);
      expect(notified).toMatchObject([{ id, machine: name, count: 3, busy }]);
      expect(admitted).toEqual([name]);
      expect(admittedBusy).toEqual([busy]);
      connection = { memoryEvents };
      sample = { ...sample, oomKills: 18 };
      yield* scan;
      sample = { counterId: "1:3", oomKills: 25 };
      yield* scan;
      expect(notified).toHaveLength(1);
      sample = { ...sample, oomKills: 26 };
      yield* scan;
      expect(notified.map((each) => each.count)).toEqual([3, 1]);
      expect(admitted).toEqual([name, name]);
      yield* TestClock.adjust("60 seconds");
      sample = { ...sample, oomKills: 27 };
      yield* scan;
      expect(notified.map((each) => each.count)).toEqual([3, 1, 1]);
      expect(admitted).toEqual([name, name, name]);
      yield* TestClock.adjust("61 seconds");
      sample = { ...sample, oomKills: 28 };
      yield* scan;
      expect(notified).toHaveLength(4);
      expect(notified.at(-1)?.fresh).toBe(false);
      expect(admitted).toEqual([name, name, name]);
      kind = undefined;
      sample = { ...sample, oomKills: 29 };
      yield* scan;
      expect(notified).toHaveLength(5);
      expect(admitted).toEqual([name, name, name]);
      // An orchestrator's hosted machine takes turns too, so its kills count as well.
      kind = "personal";
      sample = { ...sample, oomKills: 30 };
      yield* scan;
      expect(admitted).toEqual([name, name, name, name]);
    }).pipe(Effect.provideService(MemoryKills, kills));
  });
});
