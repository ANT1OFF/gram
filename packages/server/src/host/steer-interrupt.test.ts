import { describe, expect, it } from "@effect/vitest";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { isSteerUnconfirmed } from "@gram/agents";
import { AcpError, makeAntigravityHost } from "@gram/agents/antigravity";
import {
  type AgentEvent,
  AgentUnavailable,
  HOST_PROTOCOL_VERSION,
  LOCAL_HOST_ID,
  MessageId,
} from "@gram/contracts";
import { Proc, Worktrees } from "@gram/git";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Semaphore from "effect/Semaphore";
import * as TestClock from "effect/testing/TestClock";
import * as Stream from "effect/Stream";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentHostOnMachine } from "../runtime/host-agent-sessions.ts";
import type { Runtime } from "../runtime/runtime-state.ts";
import { STEER_WAIT, steerLanded } from "../runtime/steer-landed.ts";
import { attachmentsOnHost, fileReadsOn } from "./file-reads.ts";
import { filesOn } from "./files.ts";
import { gitOn } from "./git.ts";
import {
  connectHost,
  HOST_CAPABILITIES,
  HOST_FEATURES,
  type HostSessionsConnection,
  serveHost,
} from "./protocol.ts";
import { reposOn } from "./repos.ts";
import { sessionsOnHost } from "./sessions.ts";
import { layer, LISTED, MACHINE, REPOS, THREAD } from "./sessions.testing.ts";
import { terminalsOnHost } from "./terminals.ts";
import { streamPair } from "./test-stream.ts";

interface PromptEntry {
  readonly text: string;
  readonly resolve: (result: Record<string, unknown>) => void;
}

const fakeAntigravityHost = (version: string) => {
  const prompts: Array<PromptEntry> = [];
  const notifies: Array<string> = [];
  const waiters = new Map<number, PromiseWithResolvers<void>>();
  const cancelled = Promise.withResolvers<void>();
  let active: PromptEntry | undefined;
  /** The next concurrent prompt takes the turn over, then fails: Gram can't tell if it ran. */
  const control = { failNextSteer: false, holdNextSteer: false };
  const promptSent = (index: number): Promise<void> => {
    if (prompts.length > index) return Promise.resolve();
    let waiter = waiters.get(index);
    if (waiter === undefined) {
      waiter = Promise.withResolvers<void>();
      waiters.set(index, waiter);
    }
    return waiter.promise;
  };
  const host = makeAntigravityHost({
    binary: Effect.succeed("synthetic-agy"),
    env: Effect.succeed({}),
    args: Effect.succeed([]),
    start: ({ handlers }) => ({
      request: async (method, params) => {
        if (method === "initialize") {
          return { agentInfo: { name: "Antigravity ACP Server", version }, agentCapabilities: {} };
        }
        if (method === "session/new") {
          return {
            sessionId: "hosted-agy",
            configOptions: [
              {
                id: "model",
                currentValue: "gemini-4-neon",
                options: [{ value: "gemini-4-neon", name: "Gemini Neon" }],
              },
            ],
          };
        }
        if (method === "session/prompt") {
          const blocks = (params["prompt"] ?? []) as ReadonlyArray<{ readonly text?: string }>;
          const text = blocks.map((b) => b.text ?? "").join("\n");
          const deferred = Promise.withResolvers<Record<string, unknown>>();
          deferred.promise.catch(() => {});
          const entry: PromptEntry = { text, resolve: deferred.resolve };
          const prev = active;
          active = entry;
          const index = prompts.length;
          prompts.push(entry);
          waiters.get(index)?.resolve();
          if (prev !== undefined) {
            prev.resolve({ stopReason: "end_turn" });
            const failing = control.failNextSteer;
            const holding = control.holdNextSteer;
            control.failNextSteer = false;
            control.holdNextSteer = false;
            if (holding) return deferred.promise;
            if (failing) {
              active = undefined;
              setImmediate(() => deferred.reject(new AcpError(-32603, "Connection refused")));
            } else
              setImmediate(() =>
                handlers.notification("session/update", {
                  sessionId: "hosted-agy",
                  update: {
                    sessionUpdate: "agent_thought_chunk",
                    content: { type: "text", text: "Taking it." },
                  },
                }),
              );
          }
          return deferred.promise;
        }
        return {};
      },
      notify: (method) => {
        notifies.push(method);
        if (method === "session/cancel") {
          cancelled.resolve();
          const current = active;
          active = undefined;
          current?.resolve({ stopReason: "cancelled" });
        }
      },
      ended: new Promise(() => {}),
      pid: 1,
      stop: async () => {},
    }),
    newMessageId: () => MessageId.make(crypto.randomUUID()),
  });
  return { host, prompts, notifies, promptSent, control, cancelled: cancelled.promise };
};

/** A served host with one Antigravity session, opened through the server's adapter. */
const servedAntigravity = () =>
  Effect.gen(function* () {
    const peer = fakeAntigravityHost("1.6.1");
    const onHost = yield* peer.host;
    const inServer = yield* fakeAntigravityHost("1.6.1").host;
    const { host: hostEnd, control } = yield* streamPair;
    const hostSocket = yield* NodeSocket.fromDuplex(Effect.succeed(hostEnd));
    yield* Effect.forkScoped(
      serveHost(hostSocket, {
        hello: {
          protocol: HOST_PROTOCOL_VERSION,
          hostId: LOCAL_HOST_ID,
          capabilities: HOST_CAPABILITIES,
          features: HOST_FEATURES,
          platform: process.platform,
          pid: 1,
        },
        files: filesOn(yield* Proc),
        reads: fileReadsOn(yield* Proc),
        attachments: yield* attachmentsOnHost(
          mkdtempSync(join(tmpdir(), "gram-host-unconfirmed-")),
        ),
        repos: reposOn(yield* Proc, REPOS),
        worktrees: yield* Worktrees,
        git: gitOn(yield* Proc),
        terminals: yield* terminalsOnHost,
        sessions: yield* sessionsOnHost(
          (agent) =>
            agent === "antigravity"
              ? Effect.succeed(onHost)
              : Effect.fail(new AgentUnavailable({ agent, message: "not here" })),
          () => Effect.succeed(LISTED),
        ),
        scan: Effect.succeed({ listening: new Map(), children: new Map() }),
      }),
    );
    const connection = yield* connectHost(yield* NodeSocket.fromDuplex(Effect.succeed(control)));
    const agent = agentHostOnMachine(
      connection.sessions,
      connection.gone,
      inServer,
      MACHINE,
      () => "http://127.0.0.1:1",
    );
    const session = yield* agent.open({
      threadId: THREAD,
      cwd: "/work",
      permissionMode: "bypassPermissions",
    });
    return { peer, connection, control, session };
  });

describe("hosted Antigravity steering and interrupt forwarding", () => {
  it.effect("forwards interrupt on host.sessions.steer and propagates session capabilities", () =>
    Effect.gen(function* () {
      const peer = fakeAntigravityHost("1.6.1");
      const onHost = yield* peer.host;
      const inServer = yield* fakeAntigravityHost("1.6.1").host;
      const { host: hostEnd, control } = yield* streamPair;
      const hostSocket = yield* NodeSocket.fromDuplex(Effect.succeed(hostEnd));
      yield* Effect.forkScoped(
        serveHost(hostSocket, {
          hello: {
            protocol: HOST_PROTOCOL_VERSION,
            hostId: LOCAL_HOST_ID,
            capabilities: HOST_CAPABILITIES,
            features: HOST_FEATURES,
            platform: process.platform,
            pid: 1,
          },
          files: filesOn(yield* Proc),
          reads: fileReadsOn(yield* Proc),
          attachments: yield* attachmentsOnHost(mkdtempSync(join(tmpdir(), "gram-host-steer-"))),
          repos: reposOn(yield* Proc, REPOS),
          worktrees: yield* Worktrees,
          git: gitOn(yield* Proc),
          terminals: yield* terminalsOnHost,
          sessions: yield* sessionsOnHost(
            (agent) =>
              agent === "antigravity"
                ? Effect.succeed(onHost)
                : Effect.fail(new AgentUnavailable({ agent, message: "not here" })),
            () => Effect.succeed(LISTED),
          ),
          scan: Effect.succeed({ listening: new Map(), children: new Map() }),
        }),
      );
      const connection = yield* connectHost(yield* NodeSocket.fromDuplex(Effect.succeed(control)));
      const agent = agentHostOnMachine(
        connection.sessions,
        connection.gone,
        inServer,
        MACHINE,
        () => "http://127.0.0.1:1",
      );
      const session = yield* agent.open({
        threadId: THREAD,
        cwd: "/work",
        permissionMode: "bypassPermissions",
      });
      expect(session.capabilities?.steer).toBe(true);
      expect(session.capabilities?.steerInterrupt).toBe(true);

      const events: Array<AgentEvent> = [];
      let ends = 0;
      const secondEnd = yield* Deferred.make<void>();
      const fiber = yield* Stream.runForEach(session.events, (event) =>
        Effect.gen(function* () {
          events.push(event);
          if (event.type === "turnEnd") {
            ends += 1;
            if (ends === 2) yield* Deferred.succeed(secondEnd, undefined);
          }
        }),
      ).pipe(Effect.forkScoped);

      yield* session.send({ text: "first" });
      yield* Effect.promise(() => peer.promptSent(0));

      yield* session.steer({ text: "ordinary-steer" });
      expect(peer.prompts.map((p) => p.text)).toEqual(["first", "ordinary-steer"]);
      expect(peer.notifies).not.toContain("session/cancel");

      yield* session.steer({ text: "stop-and-switch" }, { interrupt: true });
      yield* Effect.promise(() => peer.cancelled);
      expect(peer.notifies).toContain("session/cancel");
      yield* Effect.promise(() => peer.promptSent(2));
      expect(peer.prompts[2]!.text).toContain("stop-and-switch");
      peer.prompts[2]!.resolve({ stopReason: "end_turn" });

      yield* Deferred.await(secondEnd);
      yield* Fiber.interrupt(fiber);
      expect(events.filter((e) => e.type === "turnEnd")).toEqual([
        { type: "turnEnd", reason: "interrupted" },
        { type: "turnEnd", reason: "completed" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "suppresses steerInterrupt on older hosts and propagates narrowed steer: false from older agy",
    () =>
      Effect.gen(function* () {
        // 1. Older host omits steerInterrupt in HostSessionOpened -> suppressed, never sent as ordinary steer.
        const inServer = yield* fakeAntigravityHost("1.6.1").host;
        const steerCalls: Array<{ readonly text: string; readonly interrupt?: boolean }> = [];
        const legacyHost: HostSessionsConnection = {
          open: () =>
            Effect.succeed({
              closeToolGate: false,
              stopBackgroundTasks: false,
              stopTask: false,
              addDirectories: false,
              processId: true,
            }),
          events: () => Stream.never,
          ack: () => Effect.void,
          connectorsSeen: () => Stream.empty,
          send: () => Effect.void,
          steer: (_handle, input, options) =>
            Effect.sync(() => {
              steerCalls.push({
                text: input.text,
                ...(options?.interrupt === undefined ? {} : { interrupt: options.interrupt }),
              });
            }),
          interrupt: () => Effect.void,
          closeToolGate: () => Effect.void,
          stopBackgroundTasks: () => Effect.succeed(0),
          stopTask: () => Effect.succeed(false),
          respond: () => Effect.void,
          setMode: () => Effect.void,
          setModel: () => Effect.void,
          addDirectories: () => Effect.succeed(false),
          processId: () => Effect.succeed(1),
          connectors: {
            status: () => Effect.succeed([]),
            reconnect: () => Effect.void,
            setEnabled: () => Effect.succeed("applied"),
            authenticate: () => Effect.succeed("started"),
          },
          close: () => Effect.void,
          reload: () => Effect.void,
        };
        const legacyAgent = agentHostOnMachine(
          legacyHost,
          () => false,
          inServer,
          MACHINE,
          () => "http://127.0.0.1:1",
        );
        const legacySession = yield* legacyAgent.open({
          threadId: THREAD,
          cwd: "/work",
          permissionMode: "bypassPermissions",
        });
        expect(legacySession.capabilities?.steer).toBe(false);
        expect(legacySession.capabilities?.steerInterrupt).toBe(false);
        const refusedOrdinary = yield* Effect.exit(
          legacySession.steer({ text: "must-not-interrupt-legacy-host" }),
        );
        expect(Exit.isFailure(refusedOrdinary)).toBe(true);
        const refusedInterrupt = yield* Effect.exit(
          legacySession.steer({ text: "must-not-downgrade" }, { interrupt: true }),
        );
        expect(Exit.isFailure(refusedInterrupt)).toBe(true);
        expect(steerCalls).toEqual([]);

        // 2. Current host running an older agy (< 1.5.0) narrows capabilities.steer to false.
        const olderPeer = fakeAntigravityHost("1.4.9");
        const olderOnHost = yield* olderPeer.host;
        const { host: hostEnd, control } = yield* streamPair;
        const hostSocket = yield* NodeSocket.fromDuplex(Effect.succeed(hostEnd));
        yield* Effect.forkScoped(
          serveHost(hostSocket, {
            hello: {
              protocol: HOST_PROTOCOL_VERSION,
              hostId: LOCAL_HOST_ID,
              capabilities: HOST_CAPABILITIES,
              features: HOST_FEATURES,
              platform: process.platform,
              pid: 1,
            },
            files: filesOn(yield* Proc),
            reads: fileReadsOn(yield* Proc),
            attachments: yield* attachmentsOnHost(
              mkdtempSync(join(tmpdir(), "gram-host-older-agy-")),
            ),
            repos: reposOn(yield* Proc, REPOS),
            worktrees: yield* Worktrees,
            git: gitOn(yield* Proc),
            terminals: yield* terminalsOnHost,
            sessions: yield* sessionsOnHost(
              (agent) =>
                agent === "antigravity"
                  ? Effect.succeed(olderOnHost)
                  : Effect.fail(new AgentUnavailable({ agent, message: "not here" })),
              () => Effect.succeed(LISTED),
            ),
            scan: Effect.succeed({ listening: new Map(), children: new Map() }),
          }),
        );
        const connection = yield* connectHost(
          yield* NodeSocket.fromDuplex(Effect.succeed(control)),
        );
        const hostedOlder = agentHostOnMachine(
          connection.sessions,
          connection.gone,
          inServer,
          MACHINE,
          () => "http://127.0.0.1:1",
        );
        const olderSession = yield* hostedOlder.open({
          threadId: THREAD,
          cwd: "/work",
          permissionMode: "bypassPermissions",
        });
        expect(olderSession.capabilities?.steer).toBe(false);
        expect(olderSession.capabilities?.steerInterrupt).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "preserves legacy cancel-and-restart on a new host when a legacy server omits interrupt on Antigravity",
    () =>
      Effect.gen(function* () {
        const peer = fakeAntigravityHost("1.6.1");
        const onHost = yield* peer.host;
        const { host: hostEnd, control } = yield* streamPair;
        const hostSocket = yield* NodeSocket.fromDuplex(Effect.succeed(hostEnd));
        yield* Effect.forkScoped(
          serveHost(hostSocket, {
            hello: {
              protocol: HOST_PROTOCOL_VERSION,
              hostId: LOCAL_HOST_ID,
              capabilities: HOST_CAPABILITIES,
              features: HOST_FEATURES,
              platform: process.platform,
              pid: 1,
            },
            files: filesOn(yield* Proc),
            reads: fileReadsOn(yield* Proc),
            attachments: yield* attachmentsOnHost(
              mkdtempSync(join(tmpdir(), "gram-host-legacy-server-")),
            ),
            repos: reposOn(yield* Proc, REPOS),
            worktrees: yield* Worktrees,
            git: gitOn(yield* Proc),
            terminals: yield* terminalsOnHost,
            sessions: yield* sessionsOnHost(
              (agent) =>
                agent === "antigravity"
                  ? Effect.succeed(onHost)
                  : Effect.fail(new AgentUnavailable({ agent, message: "not here" })),
              () => Effect.succeed(LISTED),
            ),
            scan: Effect.succeed({ listening: new Map(), children: new Map() }),
          }),
        );
        const connection = yield* connectHost(
          yield* NodeSocket.fromDuplex(Effect.succeed(control)),
        );
        const handle = "legacy-server-agy";
        yield* connection.sessions.open({
          handle,
          agent: "antigravity",
          threadId: THREAD,
          cwd: "/work",
          permissionMode: "bypassPermissions",
        });

        const events: Array<AgentEvent> = [];
        let ends = 0;
        const secondEnd = yield* Deferred.make<void>();
        const fiber = yield* Stream.runForEach(connection.sessions.events(handle, 0), ({ event }) =>
          Effect.gen(function* () {
            events.push(event);
            if (event.type === "turnEnd") {
              ends += 1;
              if (ends === 2) yield* Deferred.succeed(secondEnd, undefined);
            }
          }),
        ).pipe(Effect.forkScoped);

        yield* connection.sessions.send(handle, { text: "first" }, { deliveryId: "d1" });
        yield* Effect.promise(() => peer.promptSent(0));

        // Legacy server calls host.sessions.steer with interrupt omitted (undefined).
        yield* connection.sessions.steer(
          handle,
          { text: "legacy-interrupt" },
          { deliveryId: "d2" },
        );
        yield* Effect.promise(() => peer.cancelled);
        expect(peer.notifies).toContain("session/cancel");
        yield* Effect.promise(() => peer.promptSent(1));
        expect(peer.prompts[1]!.text).toContain("legacy-interrupt");
        peer.prompts[1]!.resolve({ stopReason: "end_turn" });

        yield* Deferred.await(secondEnd);
        yield* Fiber.interrupt(fiber);
        expect(events.filter((e) => e.type === "turnEnd")).toEqual([
          { type: "turnEnd", reason: "interrupted" },
          { type: "turnEnd", reason: "completed" },
        ]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );
  it.effect(
    "carries a steer the agent may have taken back as unconfirmed, and never steers it again on a repeat",
    () =>
      Effect.gen(function* () {
        const { peer, connection, session } = yield* servedAntigravity();
        const handle = session.joinedSessionHandle;
        if (handle === undefined) throw new Error("no host handle");
        const firstEnd = yield* Deferred.make<void>();
        const fiber = yield* Stream.runForEach(session.events, (event) =>
          event.type === "turnEnd" ? Deferred.succeed(firstEnd, undefined) : Effect.void,
        ).pipe(Effect.forkScoped);

        // Through the server's session: it dies SteerUnconfirmed, not as undelivered input.
        yield* session.send({ text: "first" });
        yield* Effect.promise(() => peer.promptSent(0));
        peer.control.failNextSteer = true;
        const exit = yield* Effect.exit(session.steer({ text: "maybe" }));
        expect(Exit.isFailure(exit) && isSteerUnconfirmed(Cause.squash(exit.cause))).toBe(true);

        // On the wire, and again for a repeat of the same delivery: the host answers as before.
        yield* Deferred.await(firstEnd);
        yield* session.send({ text: "second" });
        yield* Effect.promise(() => peer.promptSent(2));
        peer.control.failNextSteer = true;
        for (let attempt = 0; attempt < 2; attempt++) {
          const failed = yield* Effect.flip(
            connection.sessions.steer(
              handle,
              { text: "again" },
              { deliveryId: "d-again", interrupt: false },
            ),
          );
          expect(failed.steerUnconfirmed).toBe(true);
        }
        expect(peer.prompts.map((p) => p.text)).toEqual(["first", "maybe", "second", "again"]);
        yield* Fiber.interrupt(fiber);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "takes a steer whose host connection is lost after it was sent as unconfirmed, never as undelivered",
    () =>
      Effect.gen(function* () {
        const { peer, control, session } = yield* servedAntigravity();
        yield* session.send({ text: "first" });
        yield* Effect.promise(() => peer.promptSent(0));
        peer.control.holdNextSteer = true;
        const steering = yield* Effect.forkScoped(Effect.exit(session.steer({ text: "held" })));
        yield* Effect.promise(() => peer.promptSent(1));
        control.destroy();
        const exit = yield* Fiber.join(steering);
        expect(Exit.isFailure(exit) && isSteerUnconfirmed(Cause.squash(exit.cause))).toBe(true);
        expect(peer.prompts.map((p) => p.text)).toEqual(["first", "held"]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "takes a steer whose host session closes after it was handed over as unconfirmed, on the wire",
    () =>
      Effect.gen(function* () {
        const { peer, connection, session } = yield* servedAntigravity();
        const handle = session.joinedSessionHandle;
        if (handle === undefined) throw new Error("no host handle");
        yield* session.send({ text: "first" });
        yield* Effect.promise(() => peer.promptSent(0));
        peer.control.holdNextSteer = true;
        const steering = yield* Effect.forkScoped(
          Effect.flip(
            connection.sessions.steer(
              handle,
              { text: "held" },
              { deliveryId: "d-held", interrupt: false },
            ),
          ),
        );
        yield* Effect.promise(() => peer.promptSent(1));
        yield* connection.sessions.close(handle);
        const failed = yield* Fiber.join(steering);
        expect(failed.steerUnconfirmed).toBe(true);
        expect(peer.prompts.map((p) => p.text)).toEqual(["first", "held"]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "ends a hosted steer the agent never answers as unconfirmed, at its bound or when its caller stops waiting, and lets the thread go",
    () =>
      Effect.gen(function* () {
        const { peer, session } = yield* servedAntigravity();
        yield* session.send({ text: "first" });
        yield* Effect.promise(() => peer.promptSent(0));
        const rt = {
          threadId: THREAD,
          lock: yield* Semaphore.make(1),
        } as unknown as Runtime;
        const outliving = yield* FiberSet.make();
        const outlive = (effect: Effect.Effect<void>) =>
          FiberSet.run(outliving, effect).pipe(Effect.asVoid);
        const steered = (text: string) =>
          rt.lock.withPermits(1)(steerLanded(rt, session.steer({ text }), Effect.void, outlive));

        peer.control.holdNextSteer = true;
        const bounded = yield* Effect.forkScoped(steered("held"));
        yield* Effect.promise(() => peer.promptSent(1));
        yield* TestClock.adjust(STEER_WAIT);
        const timedOut = yield* Fiber.join(bounded);
        expect(isSteerUnconfirmed(timedOut)).toBe(true);
        expect(rt.steering).toBeUndefined();

        // The agent still holds "held" undecided, so this one waits on it: its caller gives up.
        const abandoned = yield* Effect.forkScoped(steered("dropped"));
        for (let i = 0; i < 100 && rt.steering === undefined; i++) yield* Effect.yieldNow;
        expect(rt.steering).toBeDefined();
        yield* Fiber.interrupt(abandoned);
        expect(rt.steering).toBeUndefined();
        expect(yield* rt.lock.withPermits(1)(Effect.succeed("free"))).toBe("free");
        expect(peer.prompts.map((p) => p.text)).toEqual(["first", "held"]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
