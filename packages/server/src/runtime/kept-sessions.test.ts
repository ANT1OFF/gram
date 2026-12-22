// "Keep agents running after Gram quits", end to end over the real host protocol: this machine's
// host outlives two runs of Gram's runtime over one database. The first run quits mid-turn; the
// agent works on with no Gram; the second run takes the session up again, the turn whole.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { describe, expect, it } from "@effect/vitest";
import {
  HOST_PROTOCOL_VERSION,
  HostUnavailable,
  HostId,
  LOCAL_HOST_ID,
  MessageId,
  type RequestId,
  type ThreadId,
} from "@gram/contracts";
import { HostFailed } from "@gram/contracts/host";
import { Proc, ProcLive, Worktrees, WorktreesLive } from "@gram/git";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { DETACHED_GRACE_MS } from "../host/dial.ts";
import { attachmentsOnHost, fileReadsOn } from "../host/file-reads.ts";
import { filesOn } from "../host/files.ts";
import { gitOn } from "../host/git.ts";
import {
  connectHost,
  HOST_CAPABILITIES,
  HOST_FEATURES,
  type HostConnection,
  type HostService,
  serveHost,
} from "../host/protocol.ts";
import { reposOn } from "../host/repos.ts";
import { type AppToolsAt, sessionsOnHost } from "../host/sessions.ts";
import { watchedSocket } from "../host/socket-end.ts";
import { terminalsOnHost } from "../host/terminals.ts";
import { streamPair } from "../host/test-stream.ts";
import type { McpEndpoint } from "@gram/agents";
import { ThreadStore } from "../persistence/thread-store.ts";
import { AgentHosts } from "./agent-hosts.ts";
import { FakeAgentAdapter, FakeAgentControl } from "./fake-agent.ts";
import { agentHostThroughHost } from "./host-agent-sessions.ts";
import type { KeptSession } from "./kept-session.ts";
import {
  KeptSessions,
  makeKeptSessions,
  makeMachineKeptSessions,
  readRecord,
} from "./kept-sessions.ts";
import { makeRuntimeTestLayer, replyStart, respondAsShown } from "./test-harness.ts";
import { stopForShutdown } from "./shutdown.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const REPLY = MessageId.make("reply-1");

const eventually = <A, E, R>(label: string, check: Effect.Effect<A | undefined | false, E, R>) =>
  Effect.gen(function* () {
    for (let i = 0; i < 500; i++) {
      const value = yield* check;
      if (value !== undefined && value !== false) return value;
      yield* Effect.sleep("20 millis");
    }
    return yield* Effect.die(new Error(`timed out waiting for ${label}`));
  });

/**
 * This machine's host as the kept-running service has it: built once for the whole test, its
 * sessions on the fake agent, waiting for an app while none is connected (`graceFrom`).
 */
const keptHost = (fake: AgentHosts["Service"], toolsAt?: AppToolsAt) =>
  Effect.gen(function* () {
    const proc = yield* Proc;
    let connectedAt: number | undefined;
    const service: HostService = {
      hello: {
        protocol: HOST_PROTOCOL_VERSION,
        hostId: LOCAL_HOST_ID,
        capabilities: HOST_CAPABILITIES,
        features: HOST_FEATURES,
        platform: "linux",
        pid: 4242,
      },
      files: filesOn(proc),
      reads: fileReadsOn(proc),
      attachments: yield* attachmentsOnHost(mkdtempSync(join(tmpdir(), "gram-kept-attached-"))),
      repos: reposOn(proc, "/nonexistent/gram-kept-repos"),
      worktrees: yield* Worktrees,
      git: gitOn(proc),
      terminals: yield* terminalsOnHost,
      sessions: yield* sessionsOnHost(
        (kind) => fake.get(kind),
        toolsAt ?? (() => Effect.die(new Error("no app tools in this test"))),
        { graceFrom: () => connectedAt },
      ),
      scan: Effect.succeed({ listening: new Map(), children: new Map() }),
    };
    /** One app connected to it, for as long as `scope` stays open. */
    const connect = (scope: Scope.Scope) =>
      Effect.gen(function* () {
        const { host, control } = yield* streamPair;
        connectedAt = Date.now();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            connectedAt = undefined;
            host.destroy();
          }),
        );
        yield* Effect.forkScoped(
          Effect.flatMap(NodeSocket.fromDuplex(Effect.succeed(host)), (socket) =>
            serveHost(socket, service),
          ),
        );
        const ended = yield* Deferred.make<never, HostUnavailable>();
        const socket = yield* NodeSocket.fromDuplex(Effect.succeed(control));
        return yield* connectHost(
          watchedSocket(
            socket,
            Deferred.fail(
              ended,
              new HostUnavailable({ hostId: LOCAL_HOST_ID, message: "The app quit." }),
            ).pipe(Effect.asVoid),
          ),
          { hostId: LOCAL_HOST_ID, gone: Deferred.await(ended) },
        );
      }).pipe(Scope.provide(scope));
    return { connect };
  });

/** One run of Gram: its runtime over `db`, with Claude's sessions on `connection`. */
const gramRun = (
  connection: HostConnection,
  kept: KeptSessions["Service"],
  fake: Context.Context<AgentHosts | FakeAgentControl>,
  db: string,
  /** Each open the runtime asks for: whether it came with the thread's app tools. */
  opens: Array<{ readonly threadId: string | undefined; readonly appTools: boolean }> = [],
) => {
  const agents = Layer.effectContext(
    Effect.sync(() => {
      const inner = Context.get(fake, AgentHosts);
      return Context.make(
        AgentHosts,
        AgentHosts.of({
          get: (kind) =>
            Effect.map(inner.get(kind), (agent) => {
              const through = agentHostThroughHost(connection.sessions, connection.gone, agent, {
                hooks: kept.hooks,
                take: kept.take,
              });
              // No app tools: this runtime has no MCP endpoint for the host to reach them at.
              return {
                ...through,
                open: (options) => {
                  opens.push({
                    threadId: options.threadId,
                    appTools: options.appTools !== undefined,
                  });
                  const { appTools: _, ...rest } = options;
                  return through.open(rest);
                },
              };
            }),
        }),
      ).pipe(
        Context.add(FakeAgentControl, Context.get(fake, FakeAgentControl)),
        Context.add(KeptSessions, kept),
      );
    }),
  );
  return makeRuntimeTestLayer(
    undefined,
    undefined,
    undefined,
    agents,
    ThreadStore.layerSqlite(db),
  ).pipe(Layer.provideMerge(Layer.succeed(KeptSessions, kept)));
};

const text = (delta: string) =>
  ({ type: "chunk", messageId: REPLY, chunk: { type: "text-delta", id: "t1", delta } }) as const;

describe("a session kept running after Gram quits", () => {
  it.live.each([
    ["main's orderly shutdown", true],
    ["the server's layers closing, as on a signal", false],
  ] as const)(
    "works on with no Gram after %s, and the next Gram takes it up: the same session, the turn whole",
    ([, orderly]) =>
      Effect.gen(function* () {
        const dir = mkdtempSync(join(tmpdir(), "gram-kept-"));
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
        );
        const db = join(dir, "gram.db");
        const record = join(dir, "local-host", "sessions.json");
        const fake = yield* Layer.build(FakeAgentAdapter);
        const control = Context.get(fake, FakeAgentControl);
        const host = yield* keptHost(Context.get(fake, AgentHosts));

        // The first Gram: a thread mid-turn on the host, half its reply streamed.
        const first = yield* Effect.gen(function* () {
          const scope = yield* Effect.scope;
          const connection = yield* host.connect(scope);
          const kept = yield* makeKeptSessions(record, connection.sessions, connection.hello.pid);
          const context = yield* Layer.build(gramRun(connection, kept, fake, db));
          return yield* Effect.gen(function* () {
            const runtimes = yield* ThreadRuntimes;
            const thread = yield* runtimes.create({
              projectRoot: "/srv/work/repo",
              checkout: { kind: "worktree", path: "/srv/work/repo-wt", branch: "w" },
              input: { text: "build the feature" },
            } as never);
            const session = yield* eventually(
              "the session",
              Effect.sync(() => control.sessions.find((s) => s.options.threadId === thread.id)),
            );
            yield* eventually(
              "the send",
              Effect.sync(() => session.sent.length === 1),
            );
            yield* session.emit(
              { type: "status", status: "running" },
              { type: "chunk", messageId: REPLY, chunk: replyStart(REPLY) },
              { type: "chunk", messageId: REPLY, chunk: { type: "text-start", id: "t1" } },
              text("first half"),
            );
            yield* eventually(
              "running",
              runtimes.status(thread.id).pipe(Effect.map((s) => s === "running")),
            );
            // Gram quits: its runtime shuts down (or not, when the process just ends) and its
            // connection to the host closes.
            // Main's orderly quit tells the shell what it left running, for its one notice.
            if (orderly) {
              const posted: Array<unknown> = [];
              yield* stopForShutdown((message) => void posted.push(message));
              expect(posted).toContainEqual({ type: "keptRunning", agents: 1 });
            }
            return { threadId: thread.id, session };
          }).pipe(Effect.provide(context));
        }).pipe(Effect.scoped);

        // Left running: the host never closed it, and the record says where it stood.
        expect(first.session.closed).toBe(false);
        expect(readRecord(record)?.sessions.map((s) => s.threadId)).toEqual([first.threadId]);

        // With no Gram open, the agent finishes its reply, and asks to run a command.
        yield* first.session.emit(
          text(", second half"),
          { type: "chunk", messageId: REPLY, chunk: { type: "text-end", id: "t1" } },
          {
            type: "request",
            request: {
              kind: "approval",
              id: "req-1" as RequestId,
              toolName: "Bash",
              displayName: "Bash",
              input: { command: "git push" },
              suggestions: [],
            },
          } as never,
          { type: "status", status: "awaitingApproval" },
        );
        yield* Effect.sleep("100 millis");

        // The next Gram takes it up as it starts.
        yield* Effect.gen(function* () {
          const scope = yield* Effect.scope;
          const connection = yield* host.connect(scope);
          const kept = yield* makeKeptSessions(record, connection.sessions, connection.hello.pid);
          expect([...kept.survivors]).toEqual([first.threadId]);
          const takeUps: Array<{
            readonly threadId: string | undefined;
            readonly appTools: boolean;
          }> = [];
          const context = yield* Layer.build(gramRun(connection, kept, fake, db, takeUps));
          // The review's reproduction: taken up before the app tools were set, the session was
          // followed with none, and its tools went on pointing at the Gram that quit.
          expect(takeUps).toEqual([{ threadId: first.threadId, appTools: true }]);
          yield* Effect.gen(function* () {
            const runtimes = yield* ThreadRuntimes;
            const store = yield* ThreadStore;
            // The approval it asked for while Gram was closed waits for the user here.
            const requests = yield* eventually(
              "the waiting approval",
              store
                .listRequests(first.threadId)
                .pipe(Effect.map((list) => (list.length > 0 ? list : undefined))),
            );
            expect(requests.map((r) => r.id)).toEqual(["req-1"]);
            // The reply holds both halves: what streamed before the quit and after it.
            const reply = yield* eventually(
              "the whole reply",
              store.listMessages(first.threadId).pipe(
                Effect.map((messages) => {
                  const found = messages.find((m) => m.id === REPLY);
                  const said = found?.parts
                    .flatMap((p) => (p.type === "text" ? [p.text] : []))
                    .join("");
                  return said === "first half, second half" ? said : undefined;
                }),
              ),
            );
            expect(reply).toBe("first half, second half");
            // The turn the first Gram opened is still the one open: no restart cut it.
            const turn = yield* store.lastTurn(first.threadId);
            expect(turn?.endedAt).toBeUndefined();

            // Answered here, the answer reaches the same agent session.
            yield* respondAsShown(runtimes, first.threadId, "req-1" as RequestId, {
              kind: "approval",
              decision: "allow",
              scope: "once",
            });
            yield* eventually(
              "the answer",
              Effect.sync(() => first.session.responses.length === 1),
            );
            yield* first.session.emit(
              { type: "chunk", messageId: REPLY, chunk: { type: "finish" } },
              { type: "turnEnd", reason: "completed" },
              { type: "status", status: "idle" },
            );
            yield* eventually(
              "the turn's end",
              store.lastTurn(first.threadId).pipe(Effect.map((t) => t?.endedAt !== undefined)),
            );
            // One agent session from start to end: nothing was opened again.
            expect(control.sessions.filter((s) => s.options.threadId === first.threadId)).toEqual([
              first.session,
            ]);
          }).pipe(Effect.provide(context));
        }).pipe(Effect.scoped);
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
    60_000,
  );

  it.live(
    "points a taken-up session's app tools at the Gram that opened again, once its endpoint answers",
    () =>
      Effect.gen(function* () {
        const dir = mkdtempSync(join(tmpdir(), "gram-kept-"));
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
        );
        const record = join(dir, "local-host", "sessions.json");
        const fake = yield* Layer.build(FakeAgentAdapter);
        const agent = yield* Context.get(fake, AgentHosts).get("claude");
        // Where the host's copy of the thread's app tools points, each time it is pointed.
        const reached: Array<string> = [];
        const host = yield* keptHost(Context.get(fake, AgentHosts), (endpoint) =>
          Effect.sync(() => {
            reached.push(endpoint.url);
            return { tools: [], call: async () => ({ content: [] }) };
          }),
        );
        const threadId = "thread-kept-tools" as ThreadId;
        const first = { url: "http://127.0.0.1:1111/mcp", headers: { authorization: "Bearer a" } };
        const next = { url: "http://127.0.0.1:2222/mcp", headers: { authorization: "Bearer b" } };

        // The first Gram opens the session with its app tools, then quits.
        yield* Effect.gen(function* () {
          const scope = yield* Effect.scope;
          const connection = yield* host.connect(scope);
          const kept = yield* makeKeptSessions(record, connection.sessions, connection.hello.pid);
          const through = agentHostThroughHost(connection.sessions, connection.gone, agent, {
            hooks: kept.hooks,
            take: kept.take,
          });
          yield* through.open({ threadId, cwd: "/srv/work/repo", mcp: first });
          kept.detach();
        }).pipe(Effect.scoped);
        expect(reached).toEqual([first.url]);

        // The next Gram takes it up at its start, before its MCP endpoint serves: as in the
        // review's reproduction, its first tries fail.
        yield* Effect.gen(function* () {
          const scope = yield* Effect.scope;
          const connection = yield* host.connect(scope);
          const kept = yield* makeKeptSessions(record, connection.sessions, connection.hello.pid);
          expect([...kept.survivors]).toEqual([threadId]);
          let tries = 0;
          const realRetarget = connection.sessions.retarget!;
          const sessions = {
            ...connection.sessions,
            retarget: (handle: string, mcp: McpEndpoint) =>
              Effect.suspend(() =>
                ++tries <= 2
                  ? Effect.fail(new HostFailed({ message: "503: not serving yet" }))
                  : realRetarget(handle, mcp),
              ),
          };
          const through = agentHostThroughHost(sessions, connection.gone, agent, {
            hooks: kept.hooks,
            take: kept.take,
          });
          const session = yield* through.open({ threadId, cwd: "/srv/work/repo", mcp: next });
          expect(session.reattached).toBe(true);
          yield* eventually(
            "the app tools pointed at the new Gram",
            Effect.sync(() => reached.at(-1) === next.url),
          );
          expect(tries).toBe(3);
        }).pipe(Effect.scoped);
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
    30_000,
  );
});

const usage = (costUsd: number) =>
  ({ type: "usage", tokens: { inputTokens: 1, outputTokens: 1 }, costUsd }) as const;
const turnsEnded = (threadId: ThreadId, turns: number) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return yield* eventually(
      `turn ${turns} ended`,
      store
        .listTurns(threadId)
        .pipe(
          Effect.map((all) =>
            all.length === turns && all.every((turn) => turn.endedAt !== undefined)
              ? all
              : undefined,
          ),
        ),
    );
  });

const reply = (id: string, said: string) =>
  [
    { type: "status", status: "running" },
    { type: "chunk", messageId: MessageId.make(id), chunk: replyStart(MessageId.make(id)) },
    {
      type: "chunk",
      messageId: MessageId.make(id),
      chunk: { type: "text-start", id: "t1" },
    },
    {
      type: "chunk",
      messageId: MessageId.make(id),
      chunk: { type: "text-delta", id: "t1", delta: said },
    },
    { type: "chunk", messageId: MessageId.make(id), chunk: { type: "text-end", id: "t1" } },
    { type: "chunk", messageId: MessageId.make(id), chunk: { type: "finish" } },
  ] as const;

describe("what a session kept running carries to the next Gram", () => {
  /** One host and one database for the Grams that run in a row. */
  const setUp = Effect.gen(function* () {
    const dir = mkdtempSync(join(tmpdir(), "gram-kept-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
    );
    const fake = yield* Layer.build(FakeAgentAdapter);
    const host = yield* keptHost(Context.get(fake, AgentHosts));
    const control = Context.get(fake, FakeAgentControl);
    const run = <A, E>(
      f: Effect.Effect<A, E, ThreadRuntimes | ThreadStore>,
      through: (sessions: HostConnection["sessions"]) => HostConnection["sessions"] = (s) => s,
    ) =>
      Effect.gen(function* () {
        const connection = yield* host.connect(yield* Effect.scope);
        const kept = yield* makeKeptSessions(
          join(dir, "local-host", "sessions.json"),
          connection.sessions,
          connection.hello.pid,
        );
        const wrapped = { ...connection, sessions: through(connection.sessions) };
        const context = yield* Layer.build(gramRun(wrapped, kept, fake, join(dir, "gram.db")));
        return yield* Effect.gen(function* () {
          const done = yield* f;
          yield* stopForShutdown(() => {});
          return done;
        }).pipe(Effect.provide(context));
      }).pipe(Effect.scoped);
    const started = Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const thread = yield* runtimes.create({
        projectRoot: "/srv/work/repo",
        checkout: { kind: "worktree", path: "/srv/work/repo-wt", branch: "w" },
        input: { text: "build the feature" },
      } as never);
      const session = yield* eventually(
        "the session's first message",
        Effect.sync(() =>
          control.sessions.find((s) => s.options.threadId === thread.id && s.sent.length === 1),
        ),
      );
      return { threadId: thread.id, session };
    });
    return { run, started, control };
  });
  it.live(
    "counts its cost once: the agent's own counter goes on from where it was",
    () =>
      Effect.gen(function* () {
        const { run, started } = yield* setUp;
        const { threadId, session } = yield* run(
          Effect.gen(function* () {
            const first = yield* started;
            yield* first.session.emit(
              { type: "status", status: "running" },
              usage(1),
              { type: "turnEnd", reason: "completed" },
              { type: "status", status: "idle" },
            );
            yield* turnsEnded(first.threadId, 1);
            return first;
          }),
        );
        for (const [turns, counter] of [
          [2, 3],
          [3, 4],
        ] as const) {
          const cost = yield* run(
            Effect.gen(function* () {
              const runtimes = yield* ThreadRuntimes;
              const store = yield* ThreadStore;
              yield* runtimes.send(threadId, { text: "go on" });
              yield* eventually(
                `message ${turns}`,
                Effect.sync(() => session.sent.length === turns),
              );
              yield* session.emit(
                usage(counter),
                { type: "turnEnd", reason: "completed" },
                { type: "status", status: "idle" },
              );
              yield* turnsEnded(threadId, turns);
              return (yield* store.lastTurnUsage(threadId))?.costUsd;
            }),
          );
          expect(cost).toBe(counter);
        }
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
    60_000,
  );

  it.live(
    "gives the answer to a message the agent took as Gram stopped to that message, sent once",
    () =>
      Effect.gen(function* () {
        const { run, started } = yield* setUp;
        const { threadId, session } = yield* run(started, (sessions) => ({
          ...sessions,
          send: (...args) => Effect.andThen(sessions.send(...args), Effect.never),
        }));
        yield* session.emit(
          { type: "status", status: "running" },
          { type: "chunk", messageId: REPLY, chunk: replyStart(REPLY) },
          { type: "chunk", messageId: REPLY, chunk: { type: "text-start", id: "t1" } },
          text("built"),
          { type: "chunk", messageId: REPLY, chunk: { type: "text-end", id: "t1" } },
          { type: "chunk", messageId: REPLY, chunk: { type: "finish" } },
          { type: "turnEnd", reason: "completed" },
          { type: "status", status: "idle" },
        );
        yield* run(
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const runtimes = yield* ThreadRuntimes;
            yield* runtimes.sendQueuedAtBoot;
            const turns = yield* turnsEnded(threadId, 2);
            expect(turns.map((turn) => turn.reason)).toEqual(["interrupted", "completed"]);
            expect(yield* store.listQueue(threadId)).toEqual([]);
            const messages = yield* store.listMessages(threadId);
            expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);
            expect(messages[0]?.metadata?.turnId).toBe(turns[1]?.id);
          }),
        );
        expect(session.sent).toHaveLength(1);
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
    60_000,
  );

  it.live(
    "gives a queued follow-up its own answer when Gram stopped as it went out after a turn's end",
    () =>
      Effect.gen(function* () {
        const { run, started } = yield* setUp;
        const over = [
          { type: "turnEnd", reason: "completed" },
          { type: "status", status: "idle" },
        ] as const;
        let sends = 0;
        const { threadId, session } = yield* run(
          Effect.gen(function* () {
            const runtimes = yield* ThreadRuntimes;
            const first = yield* started;
            yield* first.session.emit(...reply("reply-one", "built"));
            yield* eventually(
              "running",
              runtimes.status(first.threadId).pipe(Effect.map((s) => s === "running")),
            );
            yield* runtimes.send(first.threadId, { text: "and then test it" });
            yield* runtimes.send(first.threadId, { text: "and then ship it" });
            yield* first.session.emit(...over);
            yield* eventually(
              "the follow-up taken",
              Effect.sync(() => first.session.sent.length === 2),
            );
            return first;
          }),
          (sessions) => ({
            ...sessions,
            send: (...args) =>
              ++sends === 1
                ? sessions.send(...args)
                : Effect.andThen(sessions.send(...args), Effect.never),
          }),
        );
        yield* run(
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const runtimes = yield* ThreadRuntimes;
            yield* runtimes.sendQueuedAtBoot;
            yield* Effect.sleep("300 millis");
            // The agent is still at work on the follow-up: its turn is open, the next one waits.
            expect((yield* store.lastTurn(threadId))?.endedAt).toBeUndefined();
            expect(session.sent).toHaveLength(2);
            expect(yield* store.listQueue(threadId)).toHaveLength(1);
            yield* session.emit(...reply("reply-two", "tested"), ...over);
            yield* eventually(
              "the last one sent",
              Effect.sync(() => session.sent.length === 3),
            );
            yield* session.emit(...reply("reply-three", "shipped"), ...over);
            const turns = yield* turnsEnded(threadId, 4);
            expect(turns.map((turn) => turn.reason)).toEqual([
              "completed",
              "interrupted",
              "completed",
              "completed",
            ]);
            const said = (yield* store.listMessages(threadId)).map((message) =>
              message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
            );
            expect(said).toEqual([
              "build the feature",
              "built",
              "and then test it",
              "tested",
              "and then ship it",
              "shipped",
            ]);
          }),
        );
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
    60_000,
  );

  it.live(
    "keeps a steer the agent took as Gram stopped, and never sends it again",
    () =>
      Effect.gen(function* () {
        const { run, started } = yield* setUp;
        const { threadId, session } = yield* run(
          Effect.gen(function* () {
            const runtimes = yield* ThreadRuntimes;
            const first = yield* started;
            yield* first.session.emit(...reply("reply-one", "building"));
            yield* eventually(
              "running",
              runtimes.status(first.threadId).pipe(Effect.map((s) => s === "running")),
            );
            yield* runtimes
              .steer(first.threadId, { text: "use the small one" }, { keep: true })
              .pipe(Effect.ignoreCause, Effect.forkScoped);
            yield* eventually(
              "the steer taken",
              Effect.sync(() => first.session.steered.length === 1),
            );
            return first;
          }).pipe(Effect.scoped),
          (sessions) => ({
            ...sessions,
            steer: (...args) => Effect.andThen(sessions.steer(...args), Effect.never),
          }),
        );
        yield* run(
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const runtimes = yield* ThreadRuntimes;
            yield* runtimes.sendQueuedAtBoot;
            yield* session.emit(
              { type: "turnEnd", reason: "completed" },
              { type: "status", status: "idle" },
            );
            yield* turnsEnded(threadId, 1);
            yield* Effect.sleep("300 millis");
            expect(yield* store.listQueue(threadId)).toEqual([]);
            const steers = (yield* store.listMessages(threadId)).filter(
              (message) => message.metadata?.delivery === "steer",
            );
            expect(steers).toHaveLength(1);
          }),
        );
        expect(session.sent).toHaveLength(1);
        expect(session.steered).toHaveLength(1);
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
    60_000,
  );

  it.live(
    "steers a queued message under its own id, so an agent that has it already takes it once",
    () =>
      Effect.gen(function* () {
        const { run, started } = yield* setUp;
        const ids: Array<string | undefined> = [];
        let queuedId = "";
        const { session } = yield* run(
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const runtimes = yield* ThreadRuntimes;
            const first = yield* started;
            const { threadId } = first;
            yield* first.session.emit(...reply("reply-one", "building"));
            yield* eventually(
              "running",
              runtimes.status(threadId).pipe(Effect.map((s) => s === "running")),
            );
            yield* runtimes.send(threadId, { text: "and then test it" });
            const [queued] = yield* store.listQueue(threadId);
            queuedId = queued!.id;
            yield* runtimes.steerQueued(threadId, queued!.id);
            expect(yield* store.listQueue(threadId)).toEqual([]);
            return first;
          }),
          (sessions) => ({
            ...sessions,
            // As when a Gram stopped before it heard that the agent took the message.
            steer: (handle, input, options) => {
              ids.push(options?.deliveryId);
              return Effect.andThen(
                sessions.send(handle, input, { deliveryId: queuedId }),
                sessions.steer(handle, input, options),
              );
            },
          }),
        );
        expect(ids).toEqual([queuedId]);
        expect(session.sent).toHaveLength(2);
        expect(session.steered).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
    60_000,
  );

  it.live(
    "ends its open turn when the next Gram can't open the thread's session",
    () =>
      Effect.gen(function* () {
        const { run, started } = yield* setUp;
        const { threadId } = yield* run(
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const first = yield* started;
            yield* store.updateThread(first.threadId, (thread) => ({
              ...thread,
              sentTo: {
                origin: "https://gram.example.test",
                server: "a server",
                workspaceId: "w",
                workspace: "work",
                threadId: "there",
                at: 1,
                state: "running" as const,
              },
            }));
            return first;
          }),
        );
        yield* run(
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const runtimes = yield* ThreadRuntimes;
            expect((yield* turnsEnded(threadId, 1))[0]?.reason).toBe("error");
            expect(yield* runtimes.status(threadId)).toBe("error");
            expect((yield* store.getThread(threadId)).lastError).toBeDefined();
          }),
        );
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
    60_000,
  );
});

describe("sessions left on joined machines", () => {
  const BOX = HostId.make("m-box");
  const kept = (threadId: string): KeptSession => ({
    threadId: threadId as ThreadId,
    handle: `handle-of-${threadId}`,
    opened: {} as KeptSession["opened"],
    confirmed: 2,
    machine: BOX,
    disk: "disk-1",
  });
  /** Each test's own record, and a Gram that starts `at` over it. */
  const setUp = Effect.gen(function* () {
    const dir = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-machine-sessions-"))),
      (made) => Effect.sync(() => rmSync(made, { recursive: true, force: true })),
    );
    return makeMachineKeptSessions(join(dir, "remote-access", "sessions.json"));
  });
  const one = "thread-1" as ThreadId;
  const two = "thread-2" as ThreadId;

  it.effect("are the next Gram's to take up, each once and on its own machine", () =>
    Effect.gen(function* () {
      const boot = yield* setUp;
      yield* TestClock.setTime(Date.now());
      const first = yield* boot;
      expect(first.survivors.size).toBe(0);
      first.hooks.record(kept(one));
      first.hooks.record(kept(two));
      first.detach();
      expect(first.hooks.detaching()).toBe(true);

      yield* TestClock.adjust("1 minute");
      const next = yield* boot;
      expect([...next.survivors]).toEqual([one, two]);
      expect(next.take(one, BOX)).toEqual(kept(one));
      expect(next.take(one, BOX)).toBeUndefined();
      expect(next.take(two, HostId.make("m-other"))).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("are still left when an event is confirmed, or one ends, after Gram let go", () =>
    Effect.gen(function* () {
      const boot = yield* setUp;
      yield* TestClock.setTime(Date.now());
      const first = yield* boot;
      first.hooks.record(kept(one));
      first.hooks.record(kept(two));
      first.detach();
      first.hooks.record({ ...kept(one), confirmed: kept(one).confirmed + 1 });
      first.hooks.forget(two, kept(two).handle);

      const next = yield* boot;
      expect([...next.survivors]).toEqual([one]);
      expect(next.take(one, BOX)?.confirmed).toBe(kept(one).confirmed + 1);
    }).pipe(Effect.scoped),
  );

  it.effect("are none's once their machine's host has ended them", () =>
    Effect.gen(function* () {
      const boot = yield* setUp;
      yield* TestClock.setTime(Date.now());
      const first = yield* boot;
      first.hooks.record(kept(one));
      first.detach();
      yield* TestClock.adjust(DETACHED_GRACE_MS + 1_000);
      expect((yield* boot).survivors.size).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("are none's after a Gram that died, or one that ended them", () =>
    Effect.gen(function* () {
      const boot = yield* setUp;
      yield* TestClock.setTime(Date.now());
      const died = yield* boot;
      died.hooks.record(kept(one));
      expect((yield* boot).survivors.size).toBe(0);

      const ended = yield* boot;
      ended.hooks.record(kept(one));
      ended.hooks.record(kept(two));
      ended.hooks.forget(one, "another session's handle");
      ended.hooks.forget(two, kept(two).handle);
      ended.detach();
      yield* TestClock.adjust("1 second");
      const next = yield* boot;
      expect([...next.survivors]).toEqual([one]);
      // And that Gram dying as it starts leaves none.
      expect((yield* boot).survivors.size).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("keep the time they were left while Gram restarts and their machine is away", () =>
    Effect.gen(function* () {
      const boot = yield* setUp;
      const start = Date.now();
      yield* TestClock.setTime(start);
      const first = yield* boot;
      first.hooks.record(kept(one));
      first.hooks.record(kept(two));
      first.detach();

      yield* TestClock.adjust("2 minutes");
      const second = yield* boot;
      expect([...second.survivors]).toEqual([one, two]);
      // Only the second thread's machine came back.
      second.hooks.record(second.take(two, BOX)!);
      second.detach();

      yield* TestClock.setTime(start + DETACHED_GRACE_MS + 1_000);
      expect([...(yield* boot).survivors]).toEqual([two]);
    }).pipe(Effect.scoped),
  );

  it.effect("are left to a Gram that started before this one stopped, which took none", () =>
    Effect.gen(function* () {
      const boot = yield* setUp;
      yield* TestClock.setTime(Date.now());
      const old = yield* boot;
      old.hooks.record(kept(one));
      const next = yield* boot;
      expect(next.survivors.size).toBe(0);
      next.hooks.record(kept(two));
      // The old one's agents end with it, and it leaves the new one's record alone.
      old.hooks.record({ ...kept(one), confirmed: 3 });
      old.detach();
      expect(old.hooks.detaching()).toBe(false);
      expect(old.recorded()).toBe(0);
      next.detach();
      yield* TestClock.adjust("1 second");
      expect([...(yield* boot).survivors]).toEqual([two]);
    }).pipe(Effect.scoped),
  );

  it.effect("are not taken up any more once their thread's session couldn't open", () =>
    Effect.gen(function* () {
      const boot = yield* setUp;
      yield* TestClock.setTime(Date.now());
      const first = yield* boot;
      first.hooks.record(kept(one));
      first.hooks.record(kept(two));
      first.detach();
      yield* TestClock.adjust("1 second");
      const next = yield* boot;
      const taken = next.take(two, BOX)!;
      yield* next.giveUp(one);
      yield* next.giveUp(two);
      expect(next.take(one, BOX)).toBeUndefined();
      expect(taken.handle).toBe(kept(two).handle);
      expect(next.recorded()).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("keep where the count of their cost stood, as of the last event confirmed", () =>
    Effect.gen(function* () {
      const boot = yield* setUp;
      yield* TestClock.setTime(Date.now());
      const first = yield* boot;
      first.hooks.record(kept(one));
      first.noteCost(one, { base: 2, session: 0 });
      first.noteCost(two, { base: 9, session: 1 });
      first.noteCost(one, { base: 2, session: 3 });
      expect(first.costAt(one)).toEqual({ base: 2, session: 0 });
      first.hooks.record({ ...kept(one), confirmed: 4 });
      expect(first.costAt(one)).toEqual({ base: 2, session: 3 });
      first.detach();
      yield* TestClock.adjust("1 second");
      const next = yield* boot;
      expect(next.costAt(one)).toEqual({ base: 2, session: 3 });
      expect(next.costAt(two)).toBeUndefined();
      next.hooks.record({ ...kept(one), handle: "a new session's handle" });
      expect(next.costAt(one)).toBeUndefined();
    }).pipe(Effect.scoped),
  );
});
