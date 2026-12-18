import type { HostId, HostUnavailable } from "@gram/contracts";
import type { HostJobObservation, HostJobStart } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import { CALL_WAIT_MS, REATTACH_WITHIN_MS } from "../host/following-sessions.ts";
import type { RemoteHostsShape } from "../host/remote-hosts.ts";
import type { WorkerHost } from "../host/worker-host.ts";
import { withLiveTail, type PublishTail } from "./live-tail.ts";
import * as Stream from "effect/Stream";
import { logTail, type JobEnd } from "./process.ts";

type Machine = Pick<WorkerHost, "id" | "process" | "jobs" | "name">;
type Machines = {
  get(id: HostId): Effect.Effect<Machine, HostUnavailable>;
};
type Watch = RemoteHostsShape["watch"] | undefined;

const reconnected = (
  hosts: Machines,
  before: Pick<Machine, "id" | "jobs">,
  watch: Watch,
  boot: string | undefined,
  disk: string | undefined,
  timeoutMs: number,
) =>
  Effect.gen(function* () {
    if (!boot || !disk || !watch) return;
    const changes = yield* Queue.sliding<void>(1);
    const stop = watch(() => Queue.offerUnsafe(changes, undefined));
    yield* Effect.addFinalizer(() => Effect.sync(stop));
    while (true) {
      const found = yield* hosts.get(before.id).pipe(Effect.option);
      if (Option.isSome(found) && (!before.jobs || found.value.jobs !== before.jobs)) {
        const next = found.value;
        if (next.id !== before.id || next.process?.bootId !== boot || next.process.diskId !== disk)
          return;
        return next;
      }
      yield* Queue.take(changes);
    }
  }).pipe(
    Effect.scoped,
    Effect.timeout(timeoutMs),
    Effect.orElseSucceed(() => undefined),
  );

const checkedTail = (text: string) => {
  const tail = logTail();
  for (const line of text.split("\n")) tail.append(line);
  return tail.text();
};

const remoteExit = (
  hosts: Machines,
  initial: Machine,
  watch: Watch,
  request: Pick<HostJobStart, "id" | "threadId">,
  publish?: PublishTail,
): Effect.Effect<JobEnd> =>
  Effect.gen(function* () {
    let host: Machine | undefined = initial;
    let lastTail = "";
    const lost = (): JobEnd => ({ state: "lost", tail: lastTail });
    while (host?.jobs) {
      const result = yield* withLiveTail(
        host.jobs.wait(request),
        host.jobs.tail?.(request).pipe(
          Stream.map(checkedTail),
          Stream.filter((tail) => tail.length > 0),
        ),
        publish &&
          ((tail) => {
            lastTail = tail;
            return publish(tail);
          }),
      ).pipe(
        Effect.catch((error) =>
          Effect.succeed(error._tag === "HostUnavailable" ? undefined : lost()),
        ),
      );
      if (result !== undefined) {
        if (result.state === "lost" && !result.tail) return lost();
        if (result.state === "exited" && result.code === undefined && result.signal === undefined)
          return lost();
        return {
          state: result.state,
          ...(result.code === undefined ? {} : { code: result.code }),
          ...(result.signal === undefined ? {} : { signal: result.signal }),
          tail: checkedTail(result.tail),
        };
      }
      host = yield* reconnected(
        hosts,
        host,
        watch,
        host.process?.bootId,
        host.process?.diskId,
        8000,
      );
    }
    return lost();
  });

export const remoteProcess = (
  hosts: Machines,
  hostId: HostId,
  request: HostJobStart,
  watch: Watch,
  publish?: PublishTail,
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
      ended: remoteExit(
        hosts,
        host,
        watch,
        { id: request.id, threadId: request.threadId },
        publish,
      ),
    };
  });

const unavailable = () => Effect.fail(new Error("Observation unavailable"));

export const remoteObservation = (
  hosts: Machines,
  hostId: HostId,
  watch: Watch,
  request: Omit<HostJobObservation, "handle">,
  session: {
    current: Effect.Effect<string | undefined>;
    restored: Effect.Effect<string | undefined>;
  },
  seen?: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    let machine = yield* hosts
      .get(hostId)
      .pipe(
        Effect.catchTag("HostUnavailable", () =>
          seen
            ? reconnected(hosts, { id: hostId }, watch, seen.boot, seen.disk, REATTACH_WITHIN_MS)
            : unavailable(),
        ),
      );
    const boot = machine?.process?.bootId;
    const disk = machine?.process?.diskId;
    const alias = request.target.host;
    if (
      !machine ||
      machine.id !== hostId ||
      !boot ||
      !disk ||
      (seen && (seen.boot !== boot || seen.disk !== disk)) ||
      (alias !== undefined && alias !== hostId && alias !== machine.name)
    )
      return yield* unavailable();
    while (machine?.jobs?.observe) {
      const live = yield* session.current;
      let handle = live ?? seen?.handle;
      if (!handle) return yield* unavailable();
      const observe = machine.jobs.observe;
      const baseline = yield* observe({ ...request, handle }).pipe(
        Effect.catchTag("HostFailed", (error) =>
          live || !seen
            ? Effect.fail(error)
            : session.restored.pipe(
                Effect.timeout(CALL_WAIT_MS),
                Effect.flatMap((fresh) => {
                  if (!fresh || fresh === handle) return Effect.fail(error);
                  handle = fresh;
                  return observe({ ...request, handle });
                }),
              ),
        ),
        Effect.catchTag("HostUnavailable", () => Effect.succeed(undefined)),
      );
      if (baseline !== undefined)
        return { hostId, root: request.root, boot, disk, handle, baseline };
      machine = yield* reconnected(hosts, machine, watch, boot, disk, REATTACH_WITHIN_MS);
    }
    return yield* unavailable();
  });
