import { expect, it } from "@effect/vitest";
import { HostId, HostUnavailable, ThreadId, type Thread } from "@gram/contracts";
import { HostFailed } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { EventHub } from "../events/event-hub.ts";
import { REATTACH_WITHIN_MS } from "../host/following-sessions.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { WorkerHosts, type WorkerHost } from "../host/worker-host.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { workerEventSources } from "./worker-events.ts";

const hostId = HostId.make("build");
const threadId = ThreadId.make("worker");
const root = "/checkout";
const wake = {
  id: "saved",
  threadId,
  setAt: 0,
  spec: { kind: "fileExists" as const, path: "done" },
  seen: { hostId, root, boot: "boot", disk: "disk", handle: "old", baseline: "pending" },
};
const offline = Effect.fail(new HostUnavailable({ hostId, message: "offline" }));

const recovering = (initial: "offline" | "disconnect" | "online" | "restoring" | "unsupported") =>
  Effect.gen(function* () {
    let changed: (() => void) | undefined;
    let session = initial === "disconnect" ? "old" : "new";
    const handles: string[] = [];
    const hub = yield* EventHub.pipe(Effect.provide(EventHub.layer));
    let restoring = initial === "restoring";
    const machine = (bootId: string, connected: boolean) => ({
      id: hostId,
      process: { bootId, diskId: "disk" },
      jobs: {
        observe: ({ handle }: { handle: string }) => {
          handles.push(handle);
          if (!connected) return offline;
          return handle === session
            ? Effect.succeed("matched")
            : Effect.fail(new HostFailed({ message: "stale" }));
        },
      },
    });
    let current = initial === "offline" ? undefined : machine("boot", initial !== "disconnect");
    const thread = { id: threadId, checkout: { kind: "main", path: root, hostId } } as Thread;
    const [, files] = yield* workerEventSources.pipe(
      Effect.provideService(EventHub, hub),
      Effect.provideService(ThreadStore, {
        getThread: () => Effect.succeed(thread),
      } as unknown as ThreadStore["Service"]),
      Effect.provideService(ThreadRuntimes, {
        session: () => Effect.succeed({ joinedSessionHandle: restoring ? undefined : session }),
      } as unknown as ThreadRuntimes["Service"]),
      Effect.provideService(WorkerHosts, {
        get: () =>
          current
            ? Effect.succeed(
                (initial === "unsupported"
                  ? { ...current, jobs: {} }
                  : current) as unknown as WorkerHost,
              )
            : offline,
      } as unknown as WorkerHosts["Service"]),
      Effect.provideService(RemoteHosts, {
        watch: (listener: () => void) => {
          changed = listener;
          return () => {
            changed = undefined;
          };
        },
      } as RemoteHosts["Service"]),
    );
    return {
      handles,
      watching: () => !!changed,
      look: files.look(wake),
      restore: () => {
        restoring = false;
        return hub.publish({ type: "thread.upsert", thread });
      },
      redial(boot = "boot") {
        session = "new";
        current = machine(boot, true);
        changed?.();
      },
    };
  });

it.effect.each(["offline", "disconnect"] as const)(
  "resumes a saved wake after %s on the same host with a fresh handle",
  (initial) =>
    Effect.gen(function* () {
      const host = yield* recovering(initial);
      const result = yield* Effect.forkScoped(host.look);
      yield* TestClock.adjust("12 seconds");
      expect(result.pollUnsafe()).toBeUndefined();
      expect(host.watching()).toBe(true);
      host.redial();
      expect(yield* Fiber.join(result)).toEqual({ met: true, facts: { matched: "yes" } });
      expect(host.handles.at(-1)).toBe("new");
      expect(host.watching()).toBe(false);
    }),
);

it.effect("uses the current joined session when the saved handle has expired", () =>
  Effect.gen(function* () {
    const host = yield* recovering("online");
    expect(yield* host.look).toEqual({ met: true, facts: { matched: "yes" } });
    expect(host.handles).toEqual(["new"]);
  }),
);

it.effect.each(["replaced", "expired"])("ends recovery when the original host is %s", (reason) =>
  Effect.gen(function* () {
    const host = yield* recovering("offline");
    const result = yield* Effect.forkScoped(host.look);
    yield* TestClock.adjust("1 second");
    if (reason === "replaced") host.redial("other");
    else yield* TestClock.adjust(REATTACH_WITHIN_MS);
    expect(yield* Fiber.join(result)).toEqual({ met: true, facts: { state: "lost" } });
    expect(host.handles).toEqual([]);
    expect(host.watching()).toBe(false);
  }),
);

it.effect("allows the session to rejoin after the host refuses a stale saved handle", () =>
  Effect.gen(function* () {
    const host = yield* recovering("restoring");
    const result = yield* Effect.forkScoped(host.look);
    yield* TestClock.adjust("1 second");
    expect(result.pollUnsafe()).toBeUndefined();
    yield* host.restore();
    expect(yield* Fiber.join(result)).toEqual({ met: true, facts: { matched: "yes" } });
    expect(host.handles).toEqual(["old", "new"]);
  }),
);

it.effect("ends a saved observation on a host without worker-waits", () =>
  Effect.gen(function* () {
    const host = yield* recovering("unsupported");
    expect(yield* host.look).toEqual({ met: true, facts: { state: "lost" } });
    expect(host.handles).toEqual([]);
  }),
);

it.effect("cancelling a saved wake during redial removes the listener", () =>
  Effect.gen(function* () {
    const host = yield* recovering("offline");
    const result = yield* Effect.forkScoped(host.look);
    yield* TestClock.adjust("1 second");
    expect(host.watching()).toBe(true);
    yield* Fiber.interrupt(result);
    expect(host.watching()).toBe(false);
    host.redial();
    expect(host.handles).toEqual([]);
  }),
);
