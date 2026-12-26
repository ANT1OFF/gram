import type { Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { WorkerMachinePortShape } from "./signed-in-port.ts";
import { ReleaseRateLimited, tellSignedInRelease } from "./signed-in-calls.ts";
import { parseProvidedMachines, type ProvidedWorkerMachine } from "./worker-seats.ts";

/**
 * How often the server's list of the person's machines is held against what is registered here, at
 * most: only while something else here uses that server, since asking alone would keep it up.
 */
export const RECONCILE_EVERY_MS = 30 * 60_000;
/** The most releases one reconcile sends, a gap apart, so a backlog is cleared over a few. */
export const RECONCILE_MOST = 8;
/** How long a release a reconcile told is trusted before the same machine is told again. */
export const RECONCILE_TOLD_FOR_MS = 6 * 60 * 60_000;

/**
 * The machines of the server's list (`listed`) to release though nothing here registers them
 * (`registered`, by name): a machine this app once joined and then forgot, which the release pass
 * never looks at again, so it would hold its room, or its disk, for good. Only one a thread here
 * was placed on (`spawnedBy.placement`), every such thread over (`over`: archived or finished and
 * nothing going on in it), not released there already and with no worker seated there.
 */
export const forgottenMachines = <T extends Pick<Thread, "id" | "spawnedBy">>(
  listed: ReadonlyArray<ProvidedWorkerMachine>,
  registered: ReadonlySet<string>,
  threads: ReadonlyArray<T>,
  over: (thread: T) => boolean,
): ReadonlyArray<ProvidedWorkerMachine> =>
  listed.filter((machine) => {
    if (registered.has(machine.name) || machine.released === true || machine.workers.length > 0)
      return false;
    const placed = threads.filter(
      (thread) => thread.spawnedBy?.placement?.machine === machine.name,
    );
    return placed.length > 0 && placed.every(over);
  });

/**
 * The person's machines on a signed-in server, every one it keeps (`all`) where it knows the field,
 * else those it lists by default. Undefined: it answered none.
 */
export const listedThere = (
  port: Pick<WorkerMachinePortShape, "call">,
  origin: string,
  account: string | undefined,
): Effect.Effect<ReadonlyArray<ProvidedWorkerMachine> | undefined> =>
  Effect.gen(function* () {
    const all = yield* port.call(origin, "machines", { all: true }, { account, ifHeld: true });
    const answered =
      all.ok && all.status === 400
        ? yield* port.call(origin, "machines", {}, { account, ifHeld: true })
        : all;
    return answered.ok ? parseProvidedMachines(answered.status, answered.body) : undefined;
  });

/**
 * Releases the machines of a signed-in server's list that this app forgot (`forgottenMachines`),
 * at most `RECONCILE_MOST`, `gapMs` apart, each not told again within `RECONCILE_TOLD_FOR_MS`
 * (`told`, by name). A release is the release pass's own: refused there while a worker is seated.
 * A `429` ends it. Whether the server answered its list: if not, it is worth asking again soon.
 */
export const releaseForgotten = <T extends Pick<Thread, "id" | "spawnedBy">>(
  port: WorkerMachinePortShape,
  server: { readonly origin: string; readonly account?: string | undefined },
  found: {
    readonly registered: ReadonlySet<string>;
    readonly threads: ReadonlyArray<T>;
    readonly over: (thread: T) => boolean;
  },
  told: Map<string, number>,
  options: { readonly now?: () => number; readonly gapMs?: number } = {},
) =>
  Effect.gen(function* () {
    const now = options.now ?? Date.now;
    const listed = yield* listedThere(port, server.origin, server.account);
    if (listed === undefined) return false;
    for (const [name, at] of told) if (now() - at >= RECONCILE_TOLD_FOR_MS) told.delete(name);
    const due = forgottenMachines(listed, found.registered, found.threads, found.over)
      .filter((machine) => !told.has(machine.name))
      .slice(0, RECONCILE_MOST);
    for (const [index, machine] of due.entries()) {
      if (index > 0) yield* Effect.sleep(options.gapMs ?? 1_000);
      const sent = yield* tellSignedInRelease(
        port,
        { name: machine.name, via: server.origin, account: server.account },
        true,
      ).pipe(Effect.result);
      if (sent._tag === "Success") {
        told.set(machine.name, now());
        yield* Effect.logInfo("released a worker machine nothing here registers").pipe(
          Effect.annotateLogs({ machine: machine.name, running: machine.running }),
        );
        continue;
      }
      yield* Effect.logWarning("a forgotten worker machine's release could not be told").pipe(
        Effect.annotateLogs({ machine: machine.name, reason: sent.failure.message }),
      );
      if (sent.failure instanceof ReleaseRateLimited) return true;
    }
    return true;
  });
