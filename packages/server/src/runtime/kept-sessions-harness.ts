import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import {
  HOST_PROTOCOL_VERSION,
  HostUnavailable,
  LOCAL_HOST_ID,
  MessageId,
  type ThreadId,
} from "@gram/contracts";
import { Proc, Worktrees } from "@gram/git";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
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
import { ThreadStore } from "../persistence/thread-store.ts";
import { AgentHosts } from "./agent-hosts.ts";
import { FakeAgentAdapter, FakeAgentControl } from "./fake-agent.ts";
import { agentHostThroughHost } from "./host-agent-sessions.ts";
import { KeptSessions, makeKeptSessions } from "./kept-sessions.ts";
import { makeRuntimeTestLayer, replyStart } from "./test-harness.ts";
import { stopForShutdown } from "./shutdown.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

export const REPLY = MessageId.make("reply-1");
export const RUNNING = { type: "status", status: "running" } as const;
export const STARTS = { type: "chunk", messageId: REPLY, chunk: replyStart(REPLY) } as const;

export const eventually = <A, E, R>(
  label: string,
  check: Effect.Effect<A | undefined | false, E, R>,
) =>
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
export const keptHost = (fake: AgentHosts["Service"], toolsAt?: AppToolsAt) =>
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
export const gramRun = (
  connection: HostConnection,
  kept: KeptSessions["Service"],
  fake: Context.Context<AgentHosts | FakeAgentControl>,
  db: string,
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

export const turnsEnded = (threadId: ThreadId, turns: number) =>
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

/** One step of a reply: `delta` as a text part of its own. */
export const saidIn = (messageId: MessageId, id: string, delta: string) =>
  [
    { type: "chunk", messageId, chunk: { type: "start-step" } },
    { type: "chunk", messageId, chunk: { type: "text-start", id } },
    { type: "chunk", messageId, chunk: { type: "text-delta", id, delta } },
    { type: "chunk", messageId, chunk: { type: "text-end", id } },
    { type: "chunk", messageId, chunk: { type: "finish-step" } },
  ] as const;
export const ran = (toolCallId: string) =>
  [
    {
      type: "chunk",
      messageId: REPLY,
      chunk: { type: "tool-input-available", toolCallId, toolName: "Bash", input: {} },
    },
    {
      type: "chunk",
      messageId: REPLY,
      chunk: { type: "tool-output-available", toolCallId, output: "done" },
    },
  ] as const;
/** The thread's messages as a client sees them: those still open as they stand, the rest as stored. */
export const shown = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const live = new Map(
      (yield* runtimes.liveMessages(threadId)).map((message) => [message.id, message]),
    );
    return (yield* store.listMessages(threadId)).map((message) => live.get(message.id) ?? message);
  });
export const lastReply = (threadId: ThreadId) =>
  Effect.map(shown(threadId), (messages) => messages.at(-1)!);
export const texts = (threadId: ThreadId) =>
  Effect.map(shown(threadId), (messages) =>
    messages.map((message) => ({
      role: message.role,
      said: message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])),
    })),
  );
export const steered = (threadId: ThreadId, input: string) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    yield* runtimes.steer(threadId, { text: input }, { keep: true });
  });
export const transcript = (...last: string[]) => [
  { role: "user", said: ["build the feature"] },
  { role: "assistant", said: ["one"] },
  { role: "user", said: ["steer A"] },
  { role: "assistant", said: ["two"] },
  { role: "user", said: ["steer B"] },
  { role: "assistant", said: ["three", ...last] },
];

export const untilSaid = (threadId: ThreadId, last: string) =>
  eventually(
    last,
    texts(threadId).pipe(
      Effect.map((all) => all.some((each) => each.said.includes(last)) || undefined),
    ),
  );

export const setUp = Effect.gen(function* () {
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
