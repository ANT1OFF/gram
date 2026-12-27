import { HostId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import type { RemoteHostsShape } from "../host/remote-hosts.ts";
import { UPKEEP_FRESH_MS } from "../host/status-check.ts";
import { parseMachineStatus, providerIncidentOf, providerWordOf } from "./signed-in-calls.ts";
import type { WorkerMachinePortShape } from "./signed-in-port.ts";

const relayedOnline = (hosts: Pick<RemoteHostsShape, "list">): ReadonlySet<string> =>
  new Set(
    hosts
      .list(undefined, UPKEEP_FRESH_MS)
      .filter(
        (machine) =>
          machine.via !== undefined &&
          machine.onDemand === "worker" &&
          machine.onlineSince !== undefined,
      )
      .map((machine) => machine.id),
  );

const askAfter = (
  port: WorkerMachinePortShape,
  hosts: Pick<RemoteHostsShape, "list" | "providerSaid" | "computeIncidentSaid">,
  afterMs: number,
  id: string,
) =>
  Effect.gen(function* () {
    const dropped = hosts.list(undefined, UPKEEP_FRESH_MS).find((each) => each.id === id);
    if (dropped?.via === undefined) return;
    const { name, via, viaAccount } = dropped;
    const run = port.knownRun?.(via, name, viaAccount);
    yield* Effect.sleep(afterMs);
    const machine = hosts.list(undefined, UPKEEP_FRESH_MS).find((each) => each.id === id);
    if (
      machine?.via !== via ||
      machine.viaAccount !== viaAccount ||
      machine.onlineSince !== undefined
    )
      return;
    const answered = yield* port.call(via, "status", { name }, { account: viaAccount });
    if (!answered.ok || answered.status >= 300) return;
    const current = hosts.list(undefined, UPKEEP_FRESH_MS).find((each) => each.id === id);
    if (current?.via !== via || current.viaAccount !== viaAccount) return;
    const incident = providerIncidentOf(answered.body, run);
    if (incident !== undefined) hosts.computeIncidentSaid?.(HostId.make(id), incident);
    if (current.onlineSince !== undefined) return;
    hosts.providerSaid?.(
      HostId.make(id),
      providerWordOf(parseMachineStatus(answered.body), Date.now()),
    );
  }).pipe(Effect.catchCause(() => Effect.void));

/** How long after a relayed machine drops its server is asked what became of it. */
export const ASK_ON_DROP_MS = 20_000;

/**
 * Asks a relayed worker machine's server what became of it, once, `ASK_ON_DROP_MS` after it
 * drops, so its mark says so (reclaimed, paused, failed) soon rather than at the next reclaimed
 * pass. A confirmed compute incident can also explain an interrupted session. Nothing is asked
 * of one already back online by then.
 */
export const askOnDrop = (
  port: WorkerMachinePortShape,
  hosts: Pick<RemoteHostsShape, "list" | "watch" | "providerSaid" | "computeIncidentSaid">,
  afterMs: number = ASK_ON_DROP_MS,
) =>
  Effect.gen(function* () {
    const run = yield* FiberSet.makeRuntime<never>();
    let online = relayedOnline(hosts);
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        hosts.watch(() => {
          const now = relayedOnline(hosts);
          for (const id of online) if (!now.has(id)) run(askAfter(port, hosts, afterMs, id));
          online = now;
        }),
      ),
      (unwatch) => Effect.sync(unwatch),
    );
  });
