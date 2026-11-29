import type { HostId, HostMemorySample, HostUnavailable } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { MemoryKills } from "../orchestration/memory-kills.ts";
import type { PairedMachine } from "./paired-machines.ts";
import type { HostConnection } from "./protocol.ts";

const EVERY = "5 seconds";
const FRESH_WITHIN_MS = 15_000;

type MemoryConnection = Pick<HostConnection, "memoryEvents">;
type MemoryHosts = {
  readonly machines: {
    readonly list: () => ReadonlyArray<Pick<PairedMachine, "id" | "name" | "onDemand">>;
  };
  readonly connection: (id: HostId) => Effect.Effect<MemoryConnection, HostUnavailable>;
};

type Reading = {
  readonly connection: MemoryConnection;
  readonly sample: HostMemorySample;
  readonly at: number;
};

export type MachineMemoryKill = {
  readonly id: HostId;
  readonly machine: string;
  readonly count: number;
  readonly at: number;
};

/** Looks for increases on one confirmed connection and cgroup. Rejoins start from a baseline. */
export const memoryReports = (
  hosts: MemoryHosts,
  notice: (kill: MachineMemoryKill) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const kills = yield* MemoryKills;
    const latest = new Map<HostId, Reading>();
    return Effect.suspend(() => {
      const machines = hosts.machines.list();
      const known = new Set(machines.map((machine) => machine.id));
      for (const id of latest.keys()) if (!known.has(id)) latest.delete(id);
      return Effect.forEach(
        machines,
        (machine) =>
          Effect.gen(function* () {
            const { id, name } = machine;
            const connection = yield* hosts
              .connection(id)
              .pipe(Effect.orElseSucceed(() => undefined));
            const sample = yield* connection?.memoryEvents ?? Effect.succeed(undefined);
            if (connection === undefined || sample === undefined) {
              latest.delete(id);
              return;
            }
            const at = yield* Clock.currentTimeMillis;
            const before = latest.get(id);
            latest.set(id, { connection, sample, at });
            if (before?.connection !== connection || before.sample.counterId !== sample.counterId)
              return;
            const count = sample.oomKills - before.sample.oomKills;
            if (count <= 0) return;
            const fresh = at - before.at <= FRESH_WITHIN_MS;
            yield* Effect.logWarning("a machine's cgroup reported memory kills").pipe(
              Effect.annotateLogs({ hostId: id, machine: name, count, fresh }),
            );
            if (!fresh) return;
            yield* notice({ id, machine: name, count, at });
            if (machine.onDemand === "worker") yield* kills.report(name, at);
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("couldn't report a machine's memory kills", cause),
            ),
          ),
        { concurrency: 4, discard: true },
      );
    });
  });

export const startMemoryReports = (
  hosts: MemoryHosts,
  notice: (kill: MachineMemoryKill) => Effect.Effect<void>,
) =>
  memoryReports(hosts, notice).pipe(
    Effect.flatMap((scan) => Effect.forkScoped(Effect.repeat(scan, Schedule.spaced(EVERY)))),
    Effect.asVoid,
  );
