// A send to a thread whose machine was stopped with its disk kept: the session waits for the
// machine (`awaitedMachines`), and the send's turn starts as soon as the machine is back, whether
// the session's wait was still on or had given up and the machine's joining sent the queue
// (`sendQueuedOnJoin`). A delay here is what a slow first turn after a cold wake would come from.
import { describe, expect, it } from "@effect/vitest";
import {
  HostId,
  HostUnavailable,
  type MachineState,
  type ThreadId,
  WorkspaceId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sendQueuedOnJoin } from "../host/machine-events.ts";
import { makeStopMarks } from "../host/stop-marks.ts";
import { awaitedMachines, type WorkerHost, WorkerHosts } from "../host/worker-host.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { sharedOnHost } from "../shared/host-shared.ts";
import { makeSharedFolders, SharedFolders } from "../shared/shared-folders.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import { makeRuntimeTestLayer } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const MACHINE = HostId.make("m-000000000000000000000042");
/** How long a session waits for the machine before it gives up, as a relayed worker's does. */
const WAIT_MS = 1_000;
/** The most a send's turn may take to start once its machine is back. */
const PROMPT_MS = 3_000;

/** A joined machine stopped with its disk kept, which `back` starts again. */
const stoppedMachine = () => {
  let online = false;
  const stops = makeStopMarks();
  stops.stopped(MACHINE, []);
  stops.away(MACHINE);
  const listeners = new Set<() => void>();
  const state = (): MachineState => ({
    id: MACHINE,
    name: "worker",
    kind: "provisioned",
    ...(online ? { onlineSince: Date.now() } : {}),
  });
  return {
    stops,
    online: () => online,
    hosts: {
      states: () => [state()],
      watch: (listener: () => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      stops,
    },
    /** It dials in again, on its own disk, and its resume finds its threads' folders there. */
    back: () => {
      online = true;
      stops.back(MACHINE);
      for (const listener of listeners) listener();
      stops.resumed(MACHINE, stops.resumeStarted(MACHINE));
    },
  };
};

/** The runtime with its sessions on `machine`, waited for as a joined worker's are. */
const onStoppedMachine = (machine: ReturnType<typeof stoppedMachine>) => {
  const hosts = Layer.effect(
    WorkerHosts,
    Effect.gen(function* () {
      const local = (yield* WorkerHosts).local;
      const store = yield* ThreadStore;
      // Its folders are there: what the session and the queue ask of its git before opening.
      const there = {
        ...local,
        id: MACHINE,
        git: { present: () => Effect.succeed(true) } as never,
      };
      const get = (id: HostId) =>
        Effect.suspend(() =>
          machine.online()
            ? Effect.succeed(there)
            : Effect.fail(new HostUnavailable({ hostId: id, message: "That machine is offline." })),
        );
      return WorkerHosts.fromHosts(
        local,
        [],
        get,
        store,
        () => true,
        undefined,
        awaitedMachines(
          get,
          {
            machines: { get: () => ({ confirmedAt: 1, name: "worker", via: "relay" }) } as never,
            stops: machine.stops,
          },
          { getSettings: Effect.succeed({ hosting: { enabled: true } } as never) },
          WAIT_MS,
        ),
      );
    }),
  ).pipe(Layer.provide(WorkerHosts.layerLocalForTests));
  return makeRuntimeTestLayer(undefined, undefined, undefined, undefined, undefined, hosts);
};

const eventually = <A, E, R>(label: string, check: Effect.Effect<A | undefined | false, E, R>) =>
  Effect.gen(function* () {
    for (let i = 0; i < 250; i++) {
      const value = yield* check;
      if (value !== undefined && value !== false) return value;
      yield* Effect.sleep("20 millis");
    }
    return yield* Effect.die(new Error(`timed out waiting for ${label}`));
  });

const sentTo = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const fake = yield* FakeAgentControl;
    return fake.sessions
      .filter((session) => session.options.threadId === threadId)
      .flatMap((session) => session.sent.map((input) => input.text));
  });

const statusOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    return yield* runtimes.status(threadId);
  });

const sendWhileAway = (extra: { readonly workspaceId?: WorkspaceId } = {}) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const thread = yield* runtimes.create({
      projectRoot: "/srv/work/repo",
      checkout: { kind: "main", path: "/srv/work/repo", hostId: MACHINE },
      input: { text: "answer" },
      ...extra,
    } as never);
    return thread.id;
  });

describe("a send to a thread on a stopped machine", () => {
  it.live("starts its turn as soon as the machine is back", () => {
    const machine = stoppedMachine();
    return Effect.gen(function* () {
      const threadId = yield* sendWhileAway();
      yield* Effect.sleep("300 millis");
      expect(machine.stops.wanted(MACHINE)).toBe(true);
      expect(yield* sentTo(threadId)).toEqual([]);

      const backAt = Date.now();
      machine.back();
      yield* eventually(
        "the turn",
        Effect.map(sentTo(threadId), (sent) => sent.length === 1),
      );
      expect(Date.now() - backAt).toBeLessThan(PROMPT_MS);
    }).pipe(Effect.scoped, Effect.provide(onStoppedMachine(machine)));
  });

  it.live("starts it as soon as the machine joins, after the session's wait gave up", () => {
    const machine = stoppedMachine();
    return Effect.gen(function* () {
      yield* sendQueuedOnJoin(yield* ThreadRuntimes, machine.hosts);
      const threadId = yield* sendWhileAway();
      yield* eventually(
        "the wait to give up",
        Effect.map(statusOf(threadId), (status) => status === "error"),
      );
      expect(machine.stops.wanted(MACHINE)).toBe(false);
      const runtimes = yield* ThreadRuntimes;
      const [kept] = yield* runtimes.snapshot;
      expect(kept?.queue.map((item) => item.input.text)).toEqual(["answer"]);

      const backAt = Date.now();
      machine.back();
      yield* eventually(
        "the turn",
        Effect.map(sentTo(threadId), (sent) => sent.length === 1),
      );
      expect(Date.now() - backAt).toBeLessThan(PROMPT_MS);
    }).pipe(Effect.scoped, Effect.provide(onStoppedMachine(machine)));
  });

  it.live("wakes it for a session saved on a model family's name", () => {
    const machine = stoppedMachine();
    return Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.updateSettings(
        (settings) => ({ ...settings, hosting: { ...settings.hosting, enabled: true } }),
        [["hosting", "enabled"]],
      );
      const runtimes = yield* ThreadRuntimes;
      const thread = yield* runtimes.create({
        projectRoot: "/srv/work/repo",
        checkout: { kind: "main", path: "/srv/work/repo", hostId: MACHINE },
        model: { agent: "claude", model: "opus" },
        resumeSessionId: "session-from-before",
      } as never);
      yield* runtimes.send(thread.id, { text: "carry on" });
      yield* eventually(
        "the machine to be asked for",
        Effect.sync(() => machine.stops.wanted(MACHINE)),
      );

      machine.back();
      yield* eventually(
        "the turn",
        Effect.map(sentTo(thread.id), (sent) => sent.length === 1),
      );
    }).pipe(Effect.scoped, Effect.provide(onStoppedMachine(machine)));
  });

  it.live("gives its session the shared folder on the machine it had to wait for", () => {
    const machine = stoppedMachine();
    const dir = mkdtempSync(join(tmpdir(), "gram-stopped-shared-"));
    const shared = sharedOnHost(join(dir, "host"));
    const folders = Layer.effect(
      SharedFolders,
      makeSharedFolders(join(dir, "data"), {
        get: (id) =>
          Effect.suspend(() =>
            machine.online()
              ? Effect.succeed({ id, shared } as unknown as WorkerHost)
              : Effect.fail(new HostUnavailable({ hostId: id, message: "away" })),
          ),
      }),
    );
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 })),
      );
      const workspaceId = WorkspaceId.make("ws-1");
      const threadId = yield* sendWhileAway({ workspaceId });
      yield* eventually(
        "the machine to be asked for",
        Effect.sync(() => machine.stops.wanted(MACHINE)),
      );
      machine.back();
      yield* eventually(
        "the turn",
        Effect.map(sentTo(threadId), (sent) => sent.length === 1),
      );
      const { sessions } = yield* FakeAgentControl;
      expect(sessions.map(({ options }) => options.additionalDirectories)).toEqual([
        [join(dir, "host", workspaceId)],
      ]);
    }).pipe(Effect.scoped, Effect.provide(onStoppedMachine(machine).pipe(Layer.provide(folders))));
  });
});
