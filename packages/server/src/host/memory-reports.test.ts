import { describe, expect, it } from "@effect/vitest";
import { HostId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { makeMemoryKills, MemoryKills } from "../orchestration/memory-kills.ts";
import type { HostMemorySample } from "./memory-events.ts";
import { memoryReports, type MachineMemoryKill } from "./memory-reports.ts";

describe("reported memory kills", () => {
  it.effect("reports one incident per fresh increase and traces the full number of deaths", () => {
    const kills = makeMemoryKills();
    return Effect.gen(function* () {
      const id = HostId.make("m-memory");
      const name = "worker-memory";
      const notified: MachineMemoryKill[] = [];
      const admitted: string[] = [];
      let sample: HostMemorySample = { counterId: "1:2", oomKills: 10 };
      let provisioned = true;
      let available = true;
      const memoryEvents = Effect.sync(() => (available ? sample : undefined));
      let connection = { memoryEvents };
      yield* kills.listen((machine) => Effect.sync(() => void admitted.push(machine)));
      const scan = yield* memoryReports(
        {
          machines: {
            list: () => [{ id, name, ...(provisioned ? { onDemand: "worker" as const } : {}) }],
          },
          connection: () => Effect.sync(() => connection),
        },
        (note) => Effect.sync(() => void notified.push(note)),
      );
      yield* scan;
      expect(notified).toEqual([]);
      available = false;
      yield* scan;
      available = true;
      sample = { ...sample, oomKills: 13 };
      yield* scan;
      yield* scan;
      expect(notified).toMatchObject([{ id, machine: name, count: 3 }]);
      expect(admitted).toEqual([name]);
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
      provisioned = false;
      sample = { ...sample, oomKills: 29 };
      yield* scan;
      expect(notified).toHaveLength(5);
      expect(admitted).toEqual([name, name, name]);
    }).pipe(Effect.provideService(MemoryKills, kills));
  });
});
