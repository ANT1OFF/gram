import type { HostId, HostUnavailable } from "@gram/contracts";
import type { HostJobObservation, HostJobStart } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import type { RemoteHostsShape } from "../host/remote-hosts.ts";
import type { WorkerHost } from "../host/worker-host.ts";
import { logTail, type JobEnd } from "./process.ts";

type Machine = Pick<WorkerHost, "id" | "process" | "jobs">;
type Machines = {
  get(id: HostId): Effect.Effect<Machine, HostUnavailable>;
};
type Watch = RemoteHostsShape["watch"] | undefined;
const lost: JobEnd = { state: "lost", tail: "" };

const reconnected = (hosts: Machines, before: Machine, watch: Watch) =>
  Effect.gen(function* () {
    const boot = before.process?.bootId;
    if (!boot || !before.process?.diskId || !watch) return;
    const changes = yield* Queue.sliding<void>(1);
    const stop = watch(() => Queue.offerUnsafe(changes, undefined));
    yield* Effect.addFinalizer(() => Effect.sync(stop));
    while (true) {
      const found = yield* hosts.get(before.id).pipe(Effect.option);
      if (Option.isSome(found) && found.value.jobs !== before.jobs) {
        const next = found.value;
        if (
          next.id !== before.id ||
          next.process?.bootId !== boot ||
          next.process.diskId !== before.process?.diskId
        )
          return;
        return next;
      }
      yield* Queue.take(changes);
    }
  }).pipe(
    Effect.scoped,
    Effect.timeout("8 seconds"),
    Effect.orElseSucceed(() => undefined),
  );

const remoteExit = (
  hosts: Machines,
  initial: Machine,
  watch: Watch,
  request: Pick<HostJobStart, "id" | "threadId">,
): Effect.Effect<JobEnd> =>
  Effect.gen(function* () {
    let host: Machine | undefined = initial;
    while (host?.jobs) {
      const result = yield* host.jobs
        .wait(request)
        .pipe(
          Effect.catch((error) =>
            Effect.succeed(error._tag === "HostUnavailable" ? undefined : lost),
          ),
        );
      if (result !== undefined) {
        if (result.state === "exited" && result.code === undefined && result.signal === undefined)
          return lost;
        const tail = logTail();
        for (const line of result.tail.split("\n")) tail.append(line);
        return {
          state: result.state,
          ...(result.code === undefined ? {} : { code: result.code }),
          ...(result.signal === undefined ? {} : { signal: result.signal }),
          tail: tail.text(),
        };
      }
      host = yield* reconnected(hosts, host, watch);
    }
    return lost;
  });

export const remoteProcess = (
  hosts: Machines,
  hostId: HostId,
  request: HostJobStart,
  watch: Watch,
) =>
  Effect.gen(function* () {
    const host = yield* hosts.get(hostId);
    if (host.id !== hostId || !host.jobs)
      return yield* Effect.fail(new Error("Unavailable machine"));
    const pid = yield* host.jobs.start(request).pipe(
      Effect.timeoutOrElse({ duration: "15 seconds", orElse: () => Effect.succeed(undefined) }),
      Effect.catchTag("HostUnavailable", () => Effect.succeed(undefined)),
    );
    return {
      pid,
      ended: remoteExit(hosts, host, watch, { id: request.id, threadId: request.threadId }),
    };
  });

export const remoteObservation = (
  hosts: Machines,
  initial: Machine,
  watch: Watch,
  request: HostJobObservation,
) =>
  Effect.gen(function* () {
    let machine: Machine | undefined = initial;
    while (machine?.jobs?.observe) {
      const found = yield* machine.jobs
        .observe(request)
        .pipe(Effect.catchTag("HostUnavailable", () => Effect.succeed(undefined)));
      if (found !== undefined) return found;
      machine = yield* reconnected(hosts, machine, watch);
    }
    return yield* Effect.fail(new Error("Observation unavailable"));
  });
