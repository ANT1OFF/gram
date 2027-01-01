import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { describe, expect, it } from "@effect/vitest";
import {
  type AgentEvent,
  HOST_PROTOCOL_VERSION,
  HostId,
  HostUnavailable,
  MessageId,
  type Thread,
  type ThreadId,
  type ThreadStatus,
} from "@gram/contracts";
import type { MachineComputeIncident } from "@gram/contracts/host";
import { Proc, ProcLive, Worktrees, WorktreesLive } from "@gram/git";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { followingSessions } from "../host/following-sessions.ts";
import { attachmentsOnHost, fileReadsOn } from "../host/file-reads.ts";
import { filesOn } from "../host/files.ts";
import { gitOn } from "../host/git.ts";
import {
  connectHost,
  HOST_CAPABILITIES,
  HOST_FEATURES,
  type HostConnection,
  serveHost,
} from "../host/protocol.ts";
import { reposOn } from "../host/repos.ts";
import { sessionsOnHost } from "../host/sessions.ts";
import { watchedSocket } from "../host/socket-end.ts";
import { terminalsOnHost } from "../host/terminals.ts";
import { streamPair } from "../host/test-stream.ts";
import { clonedTestStore } from "../persistence/test-database.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { AgentHosts } from "./agent-hosts.ts";
import { FakeAgentAdapter, FakeAgentControl, type FakeSession } from "./fake-agent.ts";
import { agentHostOnMachine } from "./host-agent-sessions.ts";
import { computeLossReason, computeRecoveryNote } from "./machine-lost.ts";
import {
  afterMachineRestart,
  MACHINE_RESTART_CONTINUATIONS,
  MACHINE_RESTART_WINDOW_MS,
  machineBackgroundText,
  machineMovedText,
  machineRestartText,
  machineRestartToolText,
  type RestartFacts,
} from "./machine-restart.ts";
import type { Runtime } from "./runtime-state.ts";
import { leftArchived } from "./session-continuations.ts";
import { makeRuntimeTestLayer, replyStart } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const MACHINE = HostId.make("m-cachyos");
const NAME = "cachyos";
const REPOS = "/nonexistent/gram-host-repos";
const REPLY = (id: string) => MessageId.make(id);
const OOM = { kind: "oom-killed", at: 1, generation: 1 } as const;

/**
 * A joined machine's `gram-host`, which dials this Gram as `dialOnce` does: its service is built
 * once and served over the dial's stream, and this side watches that stream as `RemoteHosts` does.
 * `stop` ends the process the way a restart does (the dial's server first, then its stream, then
 * the sessions it kept), and `start` runs a new one, with none of the old one's sessions.
 * `current` is the machine's connection now, failing while it is offline.
 */
const fakeMachine = (computeIncident?: MachineComputeIncident) => {
  let live:
    | {
        readonly connection: HostConnection;
        readonly service: Scope.Closeable;
        readonly dial: Scope.Closeable;
        readonly serving: Fiber.Fiber<unknown, unknown>;
        readonly hostEnd: { readonly end: () => void };
      }
    | undefined;
  let pid = 100;
  let diskId = "fixture-disk";
  let redial: Effect.Effect<void, HostUnavailable, Scope.Scope> = Effect.void;
  /** The threads of the sessions its hosts opened, in order. */
  const opened: Array<string> = [];
  /** The fake agent the host runs its sessions on, once the runtime's layer is built. */
  const agents: { fake?: AgentHosts["Service"] } = {};
  const current = Effect.suspend(() =>
    live === undefined || live.connection.gone()
      ? Effect.fail(new HostUnavailable({ hostId: MACHINE, message: "That machine is offline." }))
      : Effect.succeed(live.connection),
  );
  /** Starts the host process on the fake agent's sessions there, and dials this Gram. */
  const start = Effect.gen(function* () {
    const fake = agents.fake;
    if (fake === undefined) return yield* Effect.die(new Error("no runtime yet"));
    const proc = yield* Proc;
    const serviceScope = yield* Scope.make();
    const service = yield* Effect.gen(function* () {
      return {
        hello: {
          protocol: HOST_PROTOCOL_VERSION,
          hostId: MACHINE,
          capabilities: HOST_CAPABILITIES,
          features: HOST_FEATURES,
          platform: "linux",
          diskId,
          pid: pid++,
        },
        files: filesOn(proc),
        reads: fileReadsOn(proc),
        attachments: yield* attachmentsOnHost(mkdtempSync(join(tmpdir(), "gram-host-attached-"))),
        repos: reposOn(proc, REPOS),
        worktrees: yield* Worktrees,
        git: gitOn(proc),
        terminals: yield* terminalsOnHost,
        sessions: yield* sessionsOnHost(
          (kind) =>
            Effect.map(fake.get(kind), (agent) => ({
              ...agent,
              open: (options) =>
                Effect.andThen(
                  Effect.sync(() => void opened.push(options.threadId)),
                  agent.open(options),
                ),
            })),
          () => Effect.die(new Error("no app tools in this test")),
        ),
        scan: Effect.succeed({ listening: new Map(), children: new Map() }),
      };
    }).pipe(Scope.provide(serviceScope));
    redial = Effect.gen(function* () {
      const dial = yield* Scope.make();
      const { host: hostEnd, control } = yield* streamPair.pipe(Scope.provide(dial));
      yield* Scope.addFinalizer(
        dial,
        Effect.sync(() => hostEnd.destroy()),
      );
      const serving = yield* Effect.forkIn(
        Effect.flatMap(NodeSocket.fromDuplex(Effect.succeed(hostEnd)), (socket) =>
          serveHost(socket, service),
        ),
        dial,
      );
      // This side, as `RemoteHosts` holds a dial: its stream's end is the machine gone.
      const ended = yield* Deferred.make<never, HostUnavailable>();
      const socket = yield* NodeSocket.fromDuplex(Effect.succeed(control));
      const connection = yield* connectHost(
        watchedSocket(
          socket,
          Deferred.fail(
            ended,
            new HostUnavailable({ hostId: MACHINE, message: "The machine's connection closed." }),
          ).pipe(Effect.asVoid),
        ),
        { hostId: MACHINE, gone: Deferred.await(ended) },
      );
      live = { connection, service: serviceScope, dial, serving, hostEnd };
    });
    yield* redial;
  });
  const disconnect = Effect.suspend(() => {
    const ending = live;
    if (ending === undefined) return Effect.void;
    return Fiber.interrupt(ending.serving).pipe(
      Effect.andThen(Scope.close(ending.dial, Exit.void)),
    );
  });
  /** The host process ends as a restart ends it, taking its sessions with it. */
  const stop = Effect.suspend(() => {
    const ending = live;
    if (ending === undefined) return Effect.void;
    return Effect.gen(function* () {
      yield* Fiber.interrupt(ending.serving);
      yield* Scope.close(ending.dial, Exit.void);
      yield* Scope.close(ending.service, Exit.void);
    });
  });
  /**
   * The host process stops in order, as on SIGTERM (`systemctl restart`, an update, an installer
   * rerun): its dial ends (the RPC server, then a stream that flushes what was written to it),
   * then the sessions it kept.
   */
  const stopInOrder = Effect.suspend(() => {
    const ending = live;
    if (ending === undefined) return Effect.void;
    return Effect.gen(function* () {
      yield* Fiber.interrupt(ending.serving);
      ending.hostEnd.end();
      yield* TestClock.adjust("50 millis");
      yield* Scope.close(ending.dial, Exit.void);
      yield* Scope.close(ending.service, Exit.void);
    });
  });
  return {
    current,
    computeIncident,
    start,
    stop,
    stopInOrder,
    opened,
    agents,
    disconnect,
    redial: Effect.suspend(() => redial),
    newDisk: Effect.sync(() => {
      diskId = "replacement-disk";
    }),
  };
};

/**
 * The runtime with Claude's sessions on `machine`, as a worker placed there has them: opened on its
 * host, and nothing here when it can't. The fake agent runs on the machine's side of the wire.
 */
const onMachine = (
  machine: ReturnType<typeof fakeMachine>,
  reattachMs = 5_000,
  moving?: () => number | undefined,
  wanting?: <A, E>(wait: Effect.Effect<A, E>) => Effect.Effect<A, E>,
) => {
  const agents = Layer.effectContext(
    Effect.gen(function* () {
      const fake = yield* AgentHosts;
      machine.agents.fake = fake;
      const control = yield* FakeAgentControl;
      const sessions = followingSessions(machine.current, {
        reattachMs,
        callMs: 2_000,
        ...(machine.computeIncident === undefined
          ? {}
          : { computeIncident: () => machine.computeIncident }),
        ...(moving === undefined ? {} : { moving }),
        ...(wanting === undefined ? {} : { wanting }),
      });
      return Context.make(
        AgentHosts,
        AgentHosts.of({
          get: (kind) =>
            Effect.map(fake.get(kind), (agent) => {
              const there = agentHostOnMachine(
                sessions,
                () => false,
                agent,
                NAME,
                () => "http://gram.test",
              );
              // No app tools: this runtime has no MCP endpoint for the machine to reach them at.
              return {
                ...there,
                open: (options) => {
                  const { appTools: _, ...rest } = options;
                  return there.open(rest);
                },
              };
            }),
        }),
      ).pipe(Context.add(FakeAgentControl, control));
    }),
  ).pipe(Layer.provide(FakeAgentAdapter));
  return makeRuntimeTestLayer(undefined, undefined, undefined, agents, clonedTestStore).pipe(
    Layer.provideMerge(WorktreesLive.pipe(Layer.provideMerge(ProcLive))),
  );
};

const eventually = <A, E, R>(label: string, check: Effect.Effect<A | undefined | false, E, R>) =>
  Effect.gen(function* () {
    for (let i = 0; i < 500; i++) {
      const value = yield* check;
      if (value !== undefined && value !== false) return value;
      // Give the real host stream and store one turn before advancing retries.
      yield* TestClock.withLive(Effect.sleep("5 millis"));
      yield* TestClock.adjust("20 millis");
    }
    return yield* Effect.die(new Error(`timed out waiting for ${label}`));
  });

/** The newest session the fake agent opened for the thread, once there are `count`. */
const nthSession = (threadId: ThreadId, count: number) =>
  Effect.gen(function* () {
    const fake = yield* FakeAgentControl;
    return yield* eventually(
      `session ${count}`,
      Effect.sync(() => {
        const mine = fake.sessions.filter((s) => s.options.threadId === threadId);
        return mine.length >= count ? mine[count - 1] : undefined;
      }),
    );
  });

const statusIs = (threadId: ThreadId, status: ThreadStatus) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    return yield* eventually(
      status,
      runtimes.status(threadId).pipe(Effect.map((now) => now === status)),
    );
  });

/** A worker on the machine, mid-turn on its first message, with its Claude session id recorded. */
const midTurn = (machine: ReturnType<typeof fakeMachine>) =>
  Effect.gen(function* () {
    yield* machine.start;
    const runtimes = yield* ThreadRuntimes;
    const thread = yield* runtimes.create({
      projectRoot: "/srv/work/repo",
      checkout: { kind: "worktree", path: "/srv/work/repo-wt", branch: "w", hostId: MACHINE },
      input: { text: "build the feature" },
    } as never);
    const first = yield* nthSession(thread.id, 1);
    yield* eventually(
      "the first send",
      Effect.sync(() => first.sent.length === 1),
    );
    yield* first.emit({ type: "chunk", messageId: REPLY("reply-1"), chunk: replyStart("reply-1") });
    yield* statusIs(thread.id, "running");
    const store = yield* ThreadStore;
    yield* eventually(
      "the Claude session id",
      store.getThread(thread.id).pipe(Effect.map((t) => t.agentSessionId !== undefined)),
    );
    return { thread, first };
  });

/** The host restarts: its process ends with every session on it, and a new one dials in. */
const restart = (machine: ReturnType<typeof fakeMachine>, first: FakeSession) =>
  Effect.gen(function* () {
    yield* machine.stop;
    yield* eventually(
      "the old session closed",
      Effect.sync(() => first.closed),
    );
    yield* TestClock.adjust("100 millis");
    yield* machine.start;
  });

const sessionRestarts = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const messages = yield* store.listMessages(threadId);
    return messages.flatMap((m) =>
      m.parts.flatMap((part) => (part.type === "data-session-restart" ? [part.data] : [])),
    );
  });

/** The `bash-1` tool part among `messages`, as the thread has it. */
const bashOf = (messages: ReadonlyArray<{ readonly parts: ReadonlyArray<unknown> }>) =>
  messages
    .flatMap((m) => m.parts as ReadonlyArray<Record<string, unknown>>)
    .find((part) => part["toolCallId"] === "bash-1");

describe("command activity on a worker host", () => {
  it.effect("retains a command's machine and finish time after the turn closes", () => {
    const machine = fakeMachine();
    return Effect.gen(function* () {
      const { thread, first } = yield* midTurn(machine);
      const runtimes = yield* ThreadRuntimes;
      const since = yield* Clock.currentTimeMillis;
      const reply = REPLY("reply-1");
      yield* first.emit({
        type: "chunk",
        messageId: reply,
        chunk: {
          type: "tool-input-available",
          toolCallId: "bash-1",
          toolName: "Bash",
          input: { command: "build" },
        },
      });
      yield* eventually(
        "the running command",
        runtimes
          .commandThreadsOn(MACHINE, since)
          .pipe(Effect.map((threads) => threads.includes(thread.id))),
      );
      yield* first.emit({
        type: "chunk",
        messageId: reply,
        chunk: { type: "tool-output-error", toolCallId: "bash-1", errorText: "exit 137" },
      });
      yield* first.emit({ type: "chunk", messageId: reply, chunk: { type: "finish" } });
      yield* first.emit({ type: "turnEnd", reason: "completed" });
      yield* first.emit({ type: "status", status: "idle" });
      yield* statusIs(thread.id, "idle");
      expect(yield* runtimes.liveMessages(thread.id)).toEqual([]);
      expect(yield* runtimes.commandThreadsOn(MACHINE, since)).toEqual([thread.id]);
      expect(
        yield* runtimes.commandThreadsOn(MACHINE, (yield* Clock.currentTimeMillis) + 1_000),
      ).toEqual([]);
    }).pipe(Effect.ensuring(machine.stop), Effect.scoped, Effect.provide(onMachine(machine)));
  });
});

describe("a joined machine whose host restarts mid-turn", () => {
  it.effect(
    "resumes the same Claude session and tells it the confirmed compute loss",
    () => {
      const machine = fakeMachine(OOM);
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        const store = yield* ThreadStore;
        const sessionId = (yield* store.getThread(thread.id)).agentSessionId;
        yield* restart(machine, first);

        // Before this change the thread failed here with "no longer has the session".
        const second = yield* nthSession(thread.id, 2);
        expect(second.options.resumeId).toBe(sessionId);
        expect(second.options.fork).not.toBe(true);
        expect(second.options.cwd).toBe("/srv/work/repo-wt");
        expect(second.agentSessionId).toBe(sessionId);
        // Both on the machine: nothing opened here instead.
        expect(machine.opened).toEqual([thread.id, thread.id]);
        // It continues once the resumed session is idle, with a note of what happened.
        yield* second.emit({ type: "status", status: "idle" });
        yield* eventually(
          "the continuation",
          Effect.sync(() => second.sent.length === 1),
        );
        expect(second.sent[0]).toMatchObject({
          text: machineRestartText(NAME) + computeRecoveryNote(OOM),
        });
        expect(yield* sessionRestarts(thread.id)).toEqual([
          expect.objectContaining({ machineRestart: { machine: NAME, continued: "turn" } }),
        ]);
        const kept = yield* store.getThread(thread.id);
        expect(kept.lastError).toBeUndefined();
      }).pipe(Effect.ensuring(machine.stop), Effect.scoped, Effect.provide(onMachine(machine)));
    },
    30_000,
  );

  it.effect(
    "resumes and continues it after a host that stopped in order, its running shell cut off",
    () => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        const store = yield* ThreadStore;
        const sessionId = (yield* store.getThread(thread.id)).agentSessionId;
        // A foreground shell command runs as the service restarts.
        yield* first.emit({
          type: "chunk",
          messageId: REPLY("reply-1"),
          chunk: {
            type: "tool-input-available",
            toolCallId: "bash-1",
            toolName: "Bash",
            input: { command: "bunx vitest run" },
          },
        });
        const runtimes = yield* ThreadRuntimes;
        yield* eventually(
          "the shell running",
          runtimes
            .liveMessages(thread.id)
            .pipe(Effect.map((all) => bashOf(all)?.["state"] === "input-available")),
        );
        yield* machine.stopInOrder;
        yield* TestClock.adjust("100 millis");
        yield* machine.start;

        // Before this change the thread failed here with the host's InterruptError.
        const second = yield* nthSession(thread.id, 2);
        expect(second.options.resumeId).toBe(sessionId);
        yield* second.emit({ type: "status", status: "idle" });
        yield* eventually(
          "the continuation",
          Effect.sync(() => second.sent.length === 1),
        );
        // The agent is told its turn was cut and its shells stopped, not left to guess.
        expect(second.sent[0]).toMatchObject({ text: machineRestartText(NAME) });
        expect((yield* store.getThread(thread.id)).lastError).toBeUndefined();
        // The shell the restart killed reads as stopped, not running, and claims no exit code.
        // Before this change it stayed `input-available`, which the thread shows as Running.
        expect(bashOf(yield* store.listMessages(thread.id))).toMatchObject({
          state: "output-error",
          errorText: machineRestartToolText(NAME),
        });
      }).pipe(Effect.ensuring(machine.stop), Effect.scoped, Effect.provide(onMachine(machine)));
    },
    30_000,
  );

  it.effect(
    "doesn't continue a turn waiting on the user's approval",
    () => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        yield* first.emit({
          type: "request",
          request: { kind: "question", id: "q-1" as never, questions: [] },
        });
        yield* statusIs(thread.id, "needsInput");
        yield* restart(machine, first);
        yield* statusIs(thread.id, "error");
        const fake = yield* FakeAgentControl;
        expect(fake.sessions.filter((s) => s.options.threadId === thread.id)).toHaveLength(1);
        const kept = yield* (yield* ThreadStore).getThread(thread.id);
        expect(kept.lastError?.text ?? "").toContain(`${NAME} restarted while this turn waited`);
      }).pipe(Effect.ensuring(machine.stop), Effect.scoped, Effect.provide(onMachine(machine)));
    },
    30_000,
  );

  it.effect(
    "doesn't continue a turn the user stopped",
    () => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        const fake = yield* FakeAgentControl;
        // The interrupt reaches an agent that never ends its turn: the host restarts under it.
        yield* fake.setInterruptBehavior("hang");
        const runtimes = yield* ThreadRuntimes;
        yield* Effect.forkScoped(runtimes.interrupt(thread.id).pipe(Effect.ignore));
        yield* eventually(
          "the interrupt",
          Effect.sync(() => first.interrupts === 1),
        );
        yield* restart(machine, first);
        yield* statusIs(thread.id, "cold");
        yield* TestClock.adjust("300 millis");
        expect(fake.sessions.filter((s) => s.options.threadId === thread.id)).toHaveLength(1);
        expect((yield* (yield* ThreadStore).getThread(thread.id)).lastError).toBeUndefined();
      }).pipe(Effect.ensuring(machine.stop), Effect.scoped, Effect.provide(onMachine(machine)));
    },
    30_000,
  );

  it.effect(
    "continues at most three times an hour, then waits for the user",
    () => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        let cut = first;
        for (let n = 2; n <= 4; n++) {
          yield* restart(machine, cut);
          cut = yield* nthSession(thread.id, n);
          yield* cut.emit({ type: "status", status: "idle" });
          yield* eventually(
            `continuation ${n - 1}`,
            Effect.sync(() => cut.sent.length === 1),
          );
          yield* cut.emit({
            type: "chunk",
            messageId: REPLY(`reply-${n}`),
            chunk: replyStart(`reply-${n}`),
          });
          yield* statusIs(thread.id, "running");
        }
        yield* restart(machine, cut);
        yield* statusIs(thread.id, "error");
        expect(machine.opened).toHaveLength(4);
        const kept = yield* (yield* ThreadStore).getThread(thread.id);
        expect(kept.lastError?.text ?? "").toContain("3 times in the last hour");
      }).pipe(Effect.ensuring(machine.stop), Effect.scoped, Effect.provide(onMachine(machine)));
    },
    60_000,
  );

  it.effect(
    "keeps the confirmed compute cause when the machine doesn't come back in time",
    () => {
      const machine = fakeMachine(OOM);
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        yield* machine.stop;
        yield* statusIs(thread.id, "error");
        const kept = yield* (yield* ThreadStore).getThread(thread.id);
        expect(kept.lastError?.text ?? "").toContain(`${NAME} stopped or restarted`);
        expect(kept.lastError?.text).toContain(computeLossReason(OOM).trim());
        const fake = yield* FakeAgentControl;
        expect(fake.sessions.filter((s) => s.options.threadId === thread.id)).toEqual([first]);
      }).pipe(
        Effect.ensuring(machine.stop),
        Effect.scoped,
        Effect.provide(onMachine(machine, 1_000)),
      );
    },
    30_000,
  );

  it.effect.each([false, true])(
    "continues a failed turn when the host comes back late on the same disk",
    (stillRunning) => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        const store = yield* ThreadStore;
        const id = (yield* store.getThread(thread.id)).agentSessionId;
        yield* stillRunning ? machine.disconnect : machine.stop;
        yield* statusIs(thread.id, "error");
        expect((yield* store.getThread(thread.id)).machineIncident?.state).toBe("lost");
        expect(first.closed).toBe(!stillRunning);
        yield* stillRunning ? machine.redial : machine.start;
        const continued = yield* nthSession(thread.id, 2);
        expect(first.closed).toBe(true);
        expect(continued.options.resumeId).toBe(id);
        yield* continued.emit({ type: "status", status: "idle" });
        yield* eventually(
          "the continuation",
          Effect.sync(() => continued.sent.length === 1),
        );
        expect(continued.sent[0]?.text).not.toBe("build the feature");
      }).pipe(
        Effect.ensuring(machine.stop),
        Effect.scoped,
        Effect.provide(onMachine(machine, 1_000)),
      );
    },
    30_000,
  );

  it.effect.each(["different disk", "user answer"] as const)(
    "keeps a late reconnect on hold for %s",
    (reason) => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        if (reason === "user answer") {
          yield* first.emit({
            type: "request",
            request: { kind: "question", id: "q-1" as never, questions: [] },
          });
          yield* statusIs(thread.id, "needsInput");
        }
        yield* machine.stop;
        yield* statusIs(thread.id, "error");
        if (reason === "different disk") yield* machine.newDisk;
        yield* machine.start;
        yield* TestClock.adjust("2.5 seconds");
        const fake = yield* FakeAgentControl;
        expect(fake.sessions.filter((s) => s.options.threadId === thread.id)).toEqual([first]);
      }).pipe(
        Effect.ensuring(machine.stop),
        Effect.scoped,
        Effect.provide(onMachine(machine, 1_000)),
      );
    },
    30_000,
  );
});

const archive = (threadId: ThreadId, parked: boolean) =>
  Effect.gen(function* () {
    yield* (yield* ThreadRuntimes).updateThread(threadId, (t) => ({ ...t, parked }));
  });

describe("an archived thread on a joined machine", () => {
  it.effect(
    "rests when the machine restarts under its turn, however often, and fails nowhere",
    () => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        yield* archive(thread.id, true);
        yield* restart(machine, first);
        yield* statusIs(thread.id, "cold");
        yield* TestClock.adjust("300 millis");
        const kept = yield* (yield* ThreadStore).getThread(thread.id);
        expect(kept.parked).toBe(true);
        expect(kept.lastError).toBeUndefined();
        expect(machine.opened).toEqual([thread.id]);
        expect(yield* (yield* ThreadStore).listQueue(thread.id)).toEqual([]);
        // Brought back, it takes a message as any thread at rest does.
        yield* archive(thread.id, false);
        yield* (yield* ThreadRuntimes).send(thread.id, { text: "carry on" });
        const second = yield* nthSession(thread.id, 2);
        yield* second.emit({ type: "status", status: "idle" });
        yield* eventually(
          "the message",
          Effect.sync(() => second.sent.length === 1),
        );
        expect(second.sent[0]).toMatchObject({ text: "carry on" });
      }).pipe(Effect.ensuring(machine.stop), Effect.scoped, Effect.provide(onMachine(machine)));
    },
    30_000,
  );

  it.effect(
    "isn't opened again for a note of Gram's its queue still holds",
    () => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        const store = yield* ThreadStore;
        const note = { text: "run 9 finished" };
        yield* (yield* ThreadRuntimes).sendNotice(thread.id, "run:o/r#9", note, {
          steer: false,
        });
        yield* archive(thread.id, true);
        yield* first.completeTurn();
        yield* statusIs(thread.id, "idle");
        const held = () =>
          Effect.map(store.listQueue(thread.id), (q) => q.map((i) => i.input.text));
        expect(yield* held()).toEqual([note.text]);
        yield* restart(machine, first);
        yield* statusIs(thread.id, "cold");
        yield* TestClock.adjust("300 millis");
        expect(machine.opened).toEqual([thread.id]);
        expect((yield* store.getThread(thread.id)).lastError).toBeUndefined();
        expect(yield* held()).toEqual([note.text]);
        // What it held is still there for whoever brings it back.
        yield* archive(thread.id, false);
        const second = yield* nthSession(thread.id, 2);
        yield* second.emit({ type: "status", status: "idle" });
        yield* eventually(
          "the held note",
          Effect.sync(() => second.sent.length === 1),
        );
        expect(second.sent[0]).toMatchObject(note);
      }).pipe(Effect.ensuring(machine.stop), Effect.scoped, Effect.provide(onMachine(machine)));
    },
    30_000,
  );
});

/** What the agent's process ends with when the host's shutdown kills it (SIGTERM). */
const KILLED: AgentEvent = {
  type: "ended",
  reason: "error: Claude Code process exited with code 143",
};
const CLI_KILLED: AgentEvent = {
  type: "ended",
  reason: "Claude Code was killed by SIGKILL.",
  killed: true,
};

describe("a joined machine replaced mid-turn", () => {
  it.effect(
    "waits for it with a notice, not an error, wanting it, and carries the turn on once it is back",
    () => {
      const machine = fakeMachine();
      let wanted = 0;
      const wanting = <A, E>(wait: Effect.Effect<A, E>) =>
        Effect.acquireUseRelease(
          Effect.sync(() => (wanted += 1)),
          () => wait,
          () => Effect.sync(() => (wanted -= 1)),
        );
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        const store = yield* ThreadStore;
        const sessionId = (yield* store.getThread(thread.id)).agentSessionId;
        // The host's shutdown kills its agent first, and passes the agent's end on before it goes.
        yield* first.end(KILLED);
        yield* TestClock.adjust("300 millis");
        yield* machine.stopInOrder;
        // Before this change the thread failed here: "agent session ended: error: … code 143".
        const moving = yield* eventually(
          "the move's notice",
          store.getThread(thread.id).pipe(Effect.map((t) => t.machineMove)),
        );
        expect(moving.machine).toBe(NAME);
        // Whoever runs the machine is told a thread wants it, so a stopped one is started again.
        yield* eventually(
          "the machine wanted",
          Effect.sync(() => wanted > 0),
        );
        const runtimes = yield* ThreadRuntimes;
        expect(yield* runtimes.status(thread.id)).toBe("running");
        expect((yield* store.getThread(thread.id)).lastError).toBeUndefined();

        yield* machine.start;
        const second = yield* nthSession(thread.id, 2);
        expect(second.options.resumeId).toBe(sessionId);
        yield* second.emit({ type: "status", status: "idle" });
        yield* eventually(
          "the continuation",
          Effect.sync(() => second.sent.length === 1),
        );
        expect(second.sent[0]).toMatchObject({ text: machineMovedText(NAME) });
        expect(yield* sessionRestarts(thread.id)).toEqual([
          expect.objectContaining({
            machineRestart: { machine: NAME, continued: "turn", moved: true },
          }),
        ]);
        const kept = yield* store.getThread(thread.id);
        expect(kept.lastError).toBeUndefined();
        expect(kept.machineMove).toBeUndefined();
        expect(kept.machineIncident).toBeUndefined();
        expect(wanted).toBe(0);
      }).pipe(
        Effect.ensuring(machine.stop),
        Effect.scoped,
        Effect.provide(onMachine(machine, 1_000, () => 10_000, wanting)),
      );
    },
    30_000,
  );

  it.effect(
    "asks a thread at rest to go on when the move stopped what it had left running",
    () => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        const store = yield* ThreadStore;
        yield* first.emit({
          type: "backgroundTasks",
          tasks: [{ taskId: "b1", kind: "shell", description: "count to thirty", startedAt: 1 }],
        });
        yield* first.completeTurn();
        yield* statusIs(thread.id, "idle");
        yield* first.end(KILLED);
        yield* TestClock.adjust("300 millis");
        yield* machine.stopInOrder;
        yield* eventually(
          "the move's notice",
          store.getThread(thread.id).pipe(Effect.map((t) => t.machineMove)),
        );
        yield* machine.start;
        const second = yield* nthSession(thread.id, 2);
        yield* second.emit({ type: "status", status: "idle" });
        yield* eventually(
          "the continuation",
          Effect.sync(() => second.sent.length === 1),
        );
        expect(second.sent[0]).toMatchObject({ text: machineBackgroundText(NAME, true) });
        expect((yield* store.getThread(thread.id)).lastError).toBeUndefined();
      }).pipe(
        Effect.ensuring(machine.stop),
        Effect.scoped,
        Effect.provide(onMachine(machine, 1_000, () => 10_000)),
      );
    },
    30_000,
  );

  it.effect(
    "asks it so too when the machine only restarted, before a move was heard of",
    () => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        yield* first.emit({
          type: "backgroundTasks",
          tasks: [{ taskId: "b1", kind: "shell", description: "count to thirty", startedAt: 1 }],
        });
        yield* first.completeTurn();
        yield* statusIs(thread.id, "idle");
        yield* restart(machine, first);
        const second = yield* nthSession(thread.id, 2);
        yield* second.emit({ type: "status", status: "idle" });
        yield* eventually(
          "the continuation",
          Effect.sync(() => second.sent.length === 1),
        );
        expect(second.sent[0]).toMatchObject({ text: machineBackgroundText(NAME) });
      }).pipe(Effect.ensuring(machine.stop), Effect.scoped, Effect.provide(onMachine(machine)));
    },
    30_000,
  );

  it.effect(
    "leaves a thread at rest that had nothing running",
    () => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        const store = yield* ThreadStore;
        yield* first.completeTurn();
        yield* statusIs(thread.id, "idle");
        yield* first.end(KILLED);
        yield* TestClock.adjust("300 millis");
        yield* machine.stopInOrder;
        yield* machine.start;
        yield* statusIs(thread.id, "cold");
        yield* TestClock.adjust("300 millis");
        expect(machine.opened).toEqual([thread.id]);
        expect(yield* store.listQueue(thread.id)).toEqual([]);
      }).pipe(
        Effect.ensuring(machine.stop),
        Effect.scoped,
        Effect.provide(onMachine(machine, 1_000, () => 10_000)),
      );
    },
    30_000,
  );

  it.effect(
    "fails as a lost machine, saying so, when it isn't back within the move's time",
    () => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        yield* first.end(KILLED);
        yield* TestClock.adjust("300 millis");
        yield* machine.stopInOrder;
        yield* statusIs(thread.id, "error");
        const kept = yield* (yield* ThreadStore).getThread(thread.id);
        expect(kept.lastError?.text ?? "").toContain(`${NAME} was stopped or replaced`);
        expect(kept.lastError?.machineLost?.machine).toBe(NAME);
        expect(kept.machineMove).toBeUndefined();
        const fake = yield* FakeAgentControl;
        expect(fake.sessions.filter((s) => s.options.threadId === thread.id)).toEqual([first]);
      }).pipe(
        Effect.ensuring(machine.stop),
        Effect.scoped,
        Effect.provide(onMachine(machine, 1_000, () => 1_500)),
      );
    },
    30_000,
  );
});

describe("an agent that ends on a joined machine", () => {
  it.effect(
    "carries on after a CLI kill while its host stays, then holds a repeat kill",
    () => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        const store = yield* ThreadStore;
        const sessionId = (yield* store.getThread(thread.id)).agentSessionId;
        yield* first.emit({
          type: "chunk",
          messageId: REPLY("reply-1"),
          chunk: {
            type: "tool-input-available",
            toolCallId: "bash-1",
            toolName: "Bash",
            input: { command: "bunx vitest run" },
          },
        });
        yield* first.end(CLI_KILLED);
        const second = yield* nthSession(thread.id, 2);
        expect(second.options.resumeId).toBe(sessionId);
        yield* second.emit({ type: "status", status: "idle" });
        yield* eventually(
          "the continuation",
          Effect.sync(() => second.sent.length === 1),
        );
        expect(second.sent[0]?.text).not.toBe("build the feature");
        expect(bashOf(yield* store.listMessages(thread.id))).toMatchObject({
          state: "output-error",
        });
        yield* second.emit({
          type: "chunk",
          messageId: REPLY("reply-2"),
          chunk: replyStart("reply-2"),
        });
        yield* statusIs(thread.id, "running");
        yield* second.end(CLI_KILLED);
        yield* statusIs(thread.id, "error");
        const after = yield* store.getThread(thread.id);
        expect(after.lastError).toBeDefined();
        expect(after.lastError?.machineLost).toBeUndefined();
        const fake = yield* FakeAgentControl;
        expect(fake.sessions.filter((s) => s.options.threadId === thread.id)).toEqual([
          first,
          second,
        ]);
      }).pipe(Effect.ensuring(machine.stop), Effect.scoped, Effect.provide(onMachine(machine)));
    },
    30_000,
  );

  it.effect(
    "doesn't continue a CLI kill while the thread waits for the user",
    () => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        yield* first.emit({
          type: "request",
          request: { kind: "question", id: "q-1" as never, questions: [] },
        });
        yield* statusIs(thread.id, "needsInput");
        yield* first.end(CLI_KILLED);
        yield* statusIs(thread.id, "error");
        const kept = yield* (yield* ThreadStore).getThread(thread.id);
        expect(kept.lastError).toBeDefined();
        const fake = yield* FakeAgentControl;
        expect(fake.sessions.filter((s) => s.options.threadId === thread.id)).toEqual([first]);
      }).pipe(Effect.ensuring(machine.stop), Effect.scoped, Effect.provide(onMachine(machine)));
    },
    30_000,
  );

  it.effect(
    "carries on as after a restart when its host went with it",
    () => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        // A service restart that signals the whole process group: the agent dies first, and its
        // end reaches this side before the host's connection closes.
        yield* first.end(KILLED);
        yield* TestClock.adjust("300 millis");
        yield* machine.stopInOrder;
        yield* TestClock.adjust("100 millis");
        yield* machine.start;
        const second = yield* nthSession(thread.id, 2);
        yield* second.emit({ type: "status", status: "idle" });
        yield* eventually(
          "the continuation",
          Effect.sync(() => second.sent.length === 1),
        );
        expect(second.sent[0]).toMatchObject({ text: machineRestartText(NAME) });
        expect((yield* (yield* ThreadStore).getThread(thread.id)).lastError).toBeUndefined();
      }).pipe(Effect.ensuring(machine.stop), Effect.scoped, Effect.provide(onMachine(machine)));
    },
    30_000,
  );

  it.effect(
    "fails as it did when its host stays",
    () => {
      const machine = fakeMachine();
      return Effect.gen(function* () {
        const { thread, first } = yield* midTurn(machine);
        yield* first.end(KILLED);
        yield* statusIs(thread.id, "error");
        const kept = yield* (yield* ThreadStore).getThread(thread.id);
        expect(kept.lastError?.text ?? "").toContain("code 143");
        expect(kept.lastError?.machineLost).toBeUndefined();
      }).pipe(Effect.ensuring(machine.stop), Effect.scoped, Effect.provide(onMachine(machine)));
    },
    30_000,
  );
});

const facts = (over: Partial<RestartFacts> = {}): RestartFacts => ({
  machine: NAME,
  turnCut: true,
  turnOpen: true,
  stopAsked: false,
  queued: false,
  waitingOnUser: false,
  archived: false,
  recent: [],
  now: 10 * MACHINE_RESTART_WINDOW_MS,
  ...over,
});

const left = (parked: boolean, over: Partial<Runtime>) =>
  Effect.runPromise(
    leftArchived({ getThread: () => Effect.succeed({ parked } as Thread) }, {
      threadId: "t",
      queue: [],
      deliveries: new Map(),
      noticeKeys: new Map([["note", "run:9"]]),
      launch: undefined,
      ...over,
    } as unknown as Runtime),
  );
const queued = (id: string) => ({ queue: [{ id, input: { text: "x" } }] as never });

describe("leftArchived", () => {
  it("is an archived thread with nothing but Gram's own notices to send", async () => {
    expect(await left(true, {})).toBe(true);
    expect(await left(true, queued("note"))).toBe(true);
    expect(await left(false, queued("note"))).toBe(false);
  });

  it("isn't one somebody sent something to", async () => {
    expect(await left(true, queued("message"))).toBe(false);
    expect(await left(true, { launch: { id: "m" } as never })).toBe(false);
    expect(await left(true, { deliveries: new Map([["k", {} as never]]) })).toBe(false);
  });
});

describe("what a machine restart leaves a thread to do", () => {
  it("continues a cut turn, or only the queue when the turn's input never got there", () => {
    expect(afterMachineRestart(facts()).next).toEqual({
      kind: "continue",
      machine: NAME,
      continued: "turn",
    });
    expect(afterMachineRestart(facts({ turnCut: false })).next).toMatchObject({
      kind: "continue",
      continued: "queue",
    });
    expect(
      afterMachineRestart(facts({ turnOpen: false, turnCut: false, queued: true })).next,
    ).toMatchObject({ kind: "continue", continued: "queue" });
  });

  it("lets an idle thread, or a turn the user stopped, rest", () => {
    expect(afterMachineRestart(facts({ turnOpen: false, turnCut: false })).next.kind).toBe("rest");
    expect(afterMachineRestart(facts({ stopAsked: true })).next.kind).toBe("rest");
    expect(afterMachineRestart(facts({ stopAsked: true, queued: true })).next.kind).toBe("rest");
  });

  it("goes on for background work it stopped, though no turn was open", () => {
    const idle = { turnOpen: false, turnCut: false, moved: true, backgroundCut: true };
    expect(afterMachineRestart(facts(idle)).next).toMatchObject({
      kind: "continue",
      background: true,
    });
    expect(afterMachineRestart(facts({ ...idle, archived: true })).next.kind).toBe("rest");
    const waits = { ...idle, moved: false, waitingOnUser: true };
    expect(afterMachineRestart(facts(waits)).next.kind).toBe("rest");
    const spent = [1, 2, 3].map((minutes) => facts().now - minutes * 60_000);
    expect(afterMachineRestart(facts({ ...idle, recent: spent })).next.kind).toBe("fail");
  });

  it("lets an archived thread rest, whatever was going on and however often it was continued", () => {
    const spent = [1, 2, 3].map((minutes) => facts().now - minutes * 60_000);
    for (const over of [
      {},
      { queued: true },
      { turnOpen: false, turnCut: false, queued: true },
      { waitingOnUser: true },
      { recent: spent },
    ]) {
      const { next, recent } = afterMachineRestart(facts({ ...over, archived: true }));
      expect(next).toEqual({ kind: "rest", machine: NAME });
      expect(recent).toEqual("recent" in over ? spent : []);
    }
  });

  it("never continues a turn waiting on the user", () => {
    const { next } = afterMachineRestart(facts({ waitingOnUser: true }));
    expect(next).toMatchObject({ kind: "fail" });
    expect(next.kind === "fail" && next.reason).toContain("waited on you");
  });

  it(`continues at most ${MACHINE_RESTART_CONTINUATIONS} times an hour`, () => {
    let recent: ReadonlyArray<number> = [];
    const at = (now: number) => {
      const decided = afterMachineRestart(facts({ recent, now }));
      recent = decided.recent;
      return decided.next.kind;
    };
    const start = 10 * MACHINE_RESTART_WINDOW_MS;
    expect([at(start), at(start + 1), at(start + 2), at(start + 3)]).toEqual([
      "continue",
      "continue",
      "continue",
      "fail",
    ]);
    // The first falls out of the hour, which makes room for one more.
    expect(at(start + MACHINE_RESTART_WINDOW_MS)).toBe("continue");
    expect(at(start + MACHINE_RESTART_WINDOW_MS)).toBe("fail");
  });
});
