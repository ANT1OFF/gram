// Antigravity as a worker: admitted with pushes and merges set to Allow, said plainly where it isn't, and driven end
// to end through Gram's own Antigravity adapter over a synthetic `agy acp` peer. No real CLI,
// provider or sign-in is involved.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { describe, expect, it } from "@effect/vitest";
import { AcpError, connectAcp, makeAntigravityHost } from "@gram/agents/antigravity";
import { DEFAULT_CHARTER, MessageId, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { PassThrough } from "node:stream";
import * as nodePath from "node:path";
import { McpRoute } from "../app-tools/http-mcp.ts";
import { McpTokens } from "../app-tools/mcp-tokens.ts";
import { DecisionHook } from "../embedding/decision-hook.ts";
import { hasGit, run } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { HttpRouter } from "../platform/unstable.ts";
import { AgentHosts } from "../runtime/agent-hosts.ts";
import { FakeAgentAdapter, FakeAgentControl } from "../runtime/fake-agent.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { Orchestration } from "./service.ts";
import { inServer } from "./service-kit.ts";
import {
  atAutonomy,
  completeTurn,
  makeWorld,
  openOrchestrator,
  outboxOf,
  serverLayer,
  spawn,
  waitReal,
  waitSent,
  waitStatus,
} from "./test-harness.ts";

/** What a spawn that went ahead returns. */
type Spawned = { readonly threadId: ThreadId; readonly warning?: string };

const CLAUDE = { agent: "claude", model: "fake-opus", default: true } as const;
const ANTIGRAVITY = { agent: "antigravity", model: "fake-opus" } as const;
const GROK = { agent: "grok", model: "fake-opus" } as const;
const OPENCODE = { agent: "opencode", model: "fake-opus" } as const;

/** An orchestrator whose workers may be Claude Code, Antigravity or Grok Build, as it lists them. */
const rosterAt = (world: Parameters<typeof openOrchestrator>[0], autonomy: "full") =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const orchestration = yield* Orchestration;
    const { thread, workspaceId } = yield* openOrchestrator(world);
    yield* store.updateWorkspace(workspaceId, (state) => ({
      ...state,
      charter: {
        ...DEFAULT_CHARTER,
        autonomy,
        workerModels: [CLAUDE, ANTIGRAVITY, GROK, OPENCODE],
      },
    }));
    return { thread, listed: (yield* orchestration.listWorkers(thread.id, {})).workerModels };
  });

describe.skipIf(!hasGit)("Antigravity worker admission", () => {
  it.effect(
    "is available at Full, as Grok Build and OpenCode are, and says each needs Full elsewhere",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const full = yield* rosterAt(world, "full");
          expect(full.listed[1]).not.toHaveProperty("unavailable");
          expect(full.listed[2]).not.toHaveProperty("unavailable");
          expect(full.listed[3]).not.toHaveProperty("unavailable");
          for (const autonomy of ["publish", "supervised"] as const) {
            const store = yield* ThreadStore;
            const orchestration = yield* Orchestration;
            yield* store.updateWorkspace(full.thread.workspaceId!, (state) => ({
              ...state,
              charter: { ...state.charter, autonomy },
            }));
            const listed = (yield* orchestration.listWorkers(full.thread.id, {})).workerModels;
            expect(listed[0]).not.toHaveProperty("unavailable");
            expect(listed[1]?.unavailable).toMatch(
              /^needs pushes and merges set to Allow: Antigravity cannot enforce/,
            );
            expect(listed[2]?.unavailable).toMatch(
              /^needs pushes and merges set to Allow: Grok Build cannot enforce/,
            );
            expect(listed[3]?.unavailable).toMatch(
              /^needs pushes and merges set to Allow: OpenCode cannot enforce/,
            );
            const spawned = (yield* orchestration.spawnWorker(full.thread.id, {
              project: "shop",
              feature: `fallback-${autonomy}`,
              title: "Fall back",
              brief: "Do the work.",
              model: "antigravity:fake-opus",
            })) as Spawned;
            expect(spawned.warning).toMatch(
              /antigravity:fake-opus is unavailable here \(needs pushes and merges set to Allow.*so this worker runs on/,
            );
            expect((yield* store.getThread(spawned.threadId)).model.agent).toBe("claude");
          }
        }),
      ),
  );

  it.effect("starts an OpenCode worker in Bypass, and none under a Connectors list", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const orchestration = yield* Orchestration;
        const { thread, listed } = yield* rosterAt(world, "full");
        expect(listed[3]).not.toHaveProperty("unavailable");
        const ask = (feature: string) =>
          orchestration
            .spawnWorker(thread.id, {
              project: "shop",
              feature,
              title: "On OpenCode",
              brief: "Do the work.",
              model: "opencode:fake-opus",
            })
            .pipe(Effect.map((spawned) => spawned as Spawned));
        const free = yield* ask("opencode-free");
        expect(yield* store.getThread(free.threadId)).toMatchObject({
          model: { agent: "opencode" },
          mode: "bypassPermissions",
        });
        yield* store.updateWorkspace(thread.workspaceId!, (state) => ({
          ...state,
          charter: { ...state.charter, connectors: { deny: ["docs"] } },
        }));
        const narrowed = (yield* orchestration.listWorkers(thread.id, {})).workerModels;
        expect(narrowed[3]).toHaveProperty("unavailable");
        expect(narrowed[2]).not.toHaveProperty("unavailable");
        const held = yield* ask("opencode-held");
        expect((yield* store.getThread(held.threadId)).model.agent).toBe("claude");
        const moved = yield* Effect.flip(orchestration.checkModelChange(held.threadId, OPENCODE));
        expect(moved._tag).toBe("InvalidState");
      }),
    ),
  );

  it.effect("says why under the decision hook at Full, and spawns no Antigravity worker", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const hook = Layer.succeed(DecisionHook)({
        enabled: Effect.succeed(true),
        decide: () => Effect.succeed({ id: "", decision: "allow" }),
      });
      yield* Effect.gen(function* () {
        const orchestration = yield* Orchestration;
        const store = yield* ThreadStore;
        const { thread, listed } = yield* rosterAt(world, "full");
        expect(listed[1]?.unavailable).toMatch(/host policy asks before actions leave the machine/);
        const spawned = (yield* orchestration.spawnWorker(thread.id, {
          project: "shop",
          feature: "hooked",
          title: "Under the hook",
          brief: "Do the work.",
          model: "antigravity:fake-opus",
        })) as Spawned;
        expect((yield* store.getThread(spawned.threadId)).model.agent).toBe("claude");
      }).pipe(Effect.provide(serverLayer(world).pipe(Layer.provide(hook))));
    }),
  );

  it.effect("refuses adoption and a move onto Antigravity under the hook at Full, up front", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      let on = false;
      const hook = Layer.succeed(DecisionHook)({
        enabled: Effect.sync(() => on),
        decide: () => Effect.succeed({ id: "", decision: "allow" }),
      });
      yield* Effect.gen(function* () {
        const orchestration = yield* Orchestration;
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const { thread, workspaceId } = yield* openOrchestrator(world);
        const orchestrator = yield* atAutonomy(thread, "full", { workerModels: [CLAUDE] });
        const path = nodePath.join(world.dir, "wt-plain");
        run(world.repo, "worktree", "add", "-b", "fix/plain", path);
        const plain = yield* runtimes.create({
          projectRoot: world.repo,
          checkout: { kind: "worktree", path, branch: "fix/plain", repoRoot: world.repo },
          title: "Plain",
          model: ANTIGRAVITY,
          input: { text: "hello" },
        });
        yield* completeTurn(yield* waitSent(plain.id, 1));
        const worker = yield* spawn(orchestrator, { feature: "claude-hooked" });
        on = true;
        const refused = yield* Effect.flip(orchestration.joinWorkspace(plain.id, workspaceId, {}));
        expect(refused.message).toMatch(
          /^Antigravity can't run as a worker on this server: its host's policy asks/,
        );
        expect((yield* store.getThread(plain.id)).spawnedBy).toBeUndefined();
        expect(yield* runtimes.status(plain.id)).toBe("idle");
        const moved = yield* Effect.flip(
          orchestration.checkModelChange(worker.thread.id, ANTIGRAVITY),
        );
        expect(moved.message).toMatch(/^Antigravity can't run as a worker on this server/);
        yield* orchestration.checkModelChange(worker.thread.id, {
          agent: "codex",
          model: "fake-opus",
        });
      }).pipe(Effect.provide(serverLayer(world).pipe(Layer.provide(hook))));
    }),
  );
});

/** One MCP call to the server a session was given, as `agy` makes it. */
interface McpServer {
  readonly url: string;
  readonly headers: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

const mcpCall = (server: McpServer, id: number, method: string, params: unknown) =>
  fetch(server.url, {
    method: "POST",
    headers: {
      ...Object.fromEntries(server.headers.map((header) => [header.name, header.value])),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  }).then((response) => response.json() as Promise<Record<string, unknown>>);

const toolCall = (server: McpServer, id: number, name: string, args: unknown) =>
  mcpCall(server, id, "tools/call", { name, arguments: args });

const SESSION_NEW = {
  sessionId: "agy-session",
  configOptions: [
    { id: "model", currentValue: "fake-opus", options: [{ value: "fake-opus", name: "Fake" }] },
  ],
};

/** What `agy acp` 1.6.1 answered, live, to a prompt sent while a permission waited. */
const AGY_REFUSAL =
  "Can't add this prompt to session agy-session: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again";

/**
 * A stand-in `agy acp`. Each prompt's text is kept, with the Gram server its session was given;
 * `onPrompt` plays the turn (MCP calls through that server, holding the turn open) before it
 * ends. A concurrent `session/prompt` follows `agy acp`'s handover: the running prompt is answered
 * at once and the new one's first thought follows, unless `quietHandover` holds it back (the new
 * prompt waits on the old one's tool), and `steerArrived` settles. `refuseSteer` makes the next one fail instead:
 * `immediate` while the running prompt goes on (agy's refusal), `after-handover` once the running
 * prompt was answered, so Gram can't tell whether it was taken.
 */
const syntheticAgy = (
  onPrompt: (turn: number, server: McpServer, promptText: string) => Promise<void>,
  initialized: Record<string, unknown> = {
    agentInfo: { name: "Antigravity ACP Server", version: "1.6.1" },
    agentCapabilities: {},
  },
) => {
  const sent: Array<string> = [];
  const prompts: Array<string> = [];
  const executed: Array<string> = [];
  const servers: Array<McpServer> = [];
  const methods: Array<string> = [];
  let activePrompt: { resolve: (result: unknown) => void } | undefined;
  const steerArrived = Promise.withResolvers<void>();
  const control: {
    refuseSteer: false | "immediate" | "after-handover";
    quietHandover: boolean;
  } = { refuseSteer: false, quietHandover: false };
  const start: Parameters<typeof makeAntigravityHost>[0]["start"] = ({ handlers }) => ({
    request: async (method, params) => {
      methods.push(method);
      switch (method) {
        case "initialize":
          return initialized;
        case "session/new": {
          const given = (params["mcpServers"] ?? []) as ReadonlyArray<
            McpServer & { readonly name: string }
          >;
          const gram = given.find((server) => server.name.startsWith("gram"));
          if (gram !== undefined) servers.push(gram);
          return SESSION_NEW;
        }
        case "session/prompt": {
          const blocks = (params["prompt"] ?? []) as ReadonlyArray<{ readonly text?: string }>;
          const promptText = blocks.map((block) => block.text ?? "").join("\n");
          sent.push(promptText);
          if (activePrompt !== undefined && control.refuseSteer === "immediate") {
            control.refuseSteer = false;
            throw new AcpError(-32603, AGY_REFUSAL);
          }
          if (activePrompt !== undefined && control.refuseSteer === "after-handover") {
            control.refuseSteer = false;
            const prev = activePrompt;
            activePrompt = undefined;
            prev.resolve({ stopReason: "end_turn" });
            return await new Promise((_resolve, reject) => {
              setImmediate(() => reject(new AcpError(-32603, "Connection refused")));
            });
          }
          prompts.push(promptText);
          executed.push(promptText);
          const turnIndex = prompts.length;
          const prev = activePrompt;
          const deferred = Promise.withResolvers<unknown>();
          const entry = { resolve: deferred.resolve };
          activePrompt = entry;
          if (prev !== undefined) {
            prev.resolve({ stopReason: "end_turn" });
            steerArrived.resolve();
            if (!control.quietHandover)
              setImmediate(() =>
                handlers.notification("session/update", {
                  sessionId: SESSION_NEW.sessionId,
                  update: {
                    sessionUpdate: "agent_thought_chunk",
                    content: { type: "text", text: "Taking the new instructions." },
                  },
                }),
              );
          }
          const server = servers.at(-1);
          void (
            server === undefined ? Promise.resolve() : onPrompt(turnIndex, server, promptText)
          ).finally(() => {
            if (activePrompt === entry) activePrompt = undefined;
            entry.resolve({ stopReason: "end_turn" });
          });
          return deferred.promise;
        }
        default:
          return {};
      }
    },
    notify: (method: string) => {
      methods.push(method);
      if (method === "session/cancel" && activePrompt !== undefined) {
        const current = activePrompt;
        activePrompt = undefined;
        current.resolve({ stopReason: "cancelled" });
      }
    },
    ended: new Promise<string>(() => {}),
    pid: 1,
    stop: async () => {},
  });
  return {
    sent,
    prompts,
    executed,
    servers,
    methods,
    control,
    start,
    steerArrived: steerArrived.promise,
  };
};

/**
 * A stand-in `agy acp` process on Gram's real ACP transport. It answers setup, records each
 * prompt, and when the second prompt arrives writes `onSteer`'s frames in one stdout write, so
 * they reach Gram in one read.
 */
const wireAgy = (
  onSteer: (ids: { readonly a: unknown; readonly b: unknown }) => ReadonlyArray<unknown>,
) => {
  const prompts: Array<{ readonly id: unknown; readonly text: string }> = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: 1,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill: (signal?: NodeJS.Signals) => {
      child.signalCode = signal ?? "SIGTERM";
      queueMicrotask(() => child.emit("exit", null, child.signalCode));
      return true;
    },
  });
  const write = (frames: ReadonlyArray<unknown>) =>
    child.stdout.write(
      frames
        .map((frame) => `${JSON.stringify({ jsonrpc: "2.0", ...(frame as object) })}\n`)
        .join(""),
    );
  let buffered = "";
  child.stdin.setEncoding("utf8");
  child.stdin.on("data", (data: string) => {
    buffered += data;
    for (let at = buffered.indexOf("\n"); at >= 0; at = buffered.indexOf("\n")) {
      const message = JSON.parse(buffered.slice(0, at)) as Record<string, unknown>;
      buffered = buffered.slice(at + 1);
      const { id, method } = message;
      if (typeof method !== "string" || id === undefined) continue;
      if (method === "initialize")
        write([
          { id, result: { agentInfo: { name: "Antigravity ACP Server", version: "1.6.1" } } },
        ]);
      else if (method === "session/new") write([{ id, result: SESSION_NEW }]);
      else if (method === "session/prompt") {
        const params = message["params"] as { prompt: ReadonlyArray<{ text?: string }> };
        prompts.push({ id, text: params.prompt.map((block) => block.text ?? "").join("\n") });
        if (prompts.length === 2) write(onSteer({ a: prompts[0]!.id, b: id }));
        if (prompts.length > 2) write([{ id, result: { stopReason: "end_turn" } }]);
      } else write([{ id, result: {} }]);
    }
  });
  const start: Parameters<typeof makeAntigravityHost>[0]["start"] = (input) =>
    connectAcp(child as unknown as ChildProcess, input.handlers);
  return { prompts, start };
};

/** A Gram server whose Antigravity runs `start`, with its MCP route served over HTTP. */
const agyServer = (
  world: Effect.Success<typeof makeWorld>,
  start: Parameters<typeof makeAntigravityHost>[0]["start"],
) => {
  const host = makeAntigravityHost({
    binary: Effect.succeed("synthetic-agy"),
    env: Effect.succeed({}),
    args: Effect.succeed([]),
    start,
    newMessageId: () => MessageId.make(crypto.randomUUID()),
  });
  const agents = Layer.effect(
    AgentHosts,
    Effect.gen(function* () {
      const fallback = yield* AgentHosts;
      const antigravity = yield* host;
      return AgentHosts.of({
        get: (kind) => (kind === "antigravity" ? Effect.succeed(antigravity) : fallback.get(kind)),
      });
    }),
  ).pipe(Layer.provideMerge(FakeAgentAdapter));
  const transport = Layer.mergeAll(
    McpTokens.layer,
    NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 }),
  );
  return HttpRouter.serve(McpRoute, { disableListenLog: true, disableLogger: true }).pipe(
    Layer.provideMerge(serverLayer(world, {}, agents).pipe(Layer.provideMerge(transport))),
  );
};

/** An orchestrator with pushes and merges set to Allow with one Antigravity worker spawned on `brief`. */
const spawnAgyWorker = (world: Effect.Success<typeof makeWorld>, feature: string, brief: string) =>
  Effect.gen(function* () {
    const { thread } = yield* openOrchestrator(world);
    const orchestrator = yield* atAutonomy(thread, "full", { workerModels: [ANTIGRAVITY] });
    const spawned = (yield* orchestrator.callTool("spawn_worker", {
      project: "shop",
      feature,
      title: `${feature} work`,
      brief,
    })) as { readonly threadId: ThreadId };
    return { orchestrator, threadId: spawned.threadId };
  });

describe.skipIf(!hasGit || process.platform === "win32")(
  "a Full Antigravity worker over Gram's Antigravity adapter",
  () => {
    it.effect(
      "takes its brief, reaches the worker tools, reports, keeps a wake, steers mid-turn and falls back to queueing when refused",
      () =>
        Effect.gen(function* () {
          const world = yield* makeWorld;
          const seen: Record<string, unknown> = {};
          const held = Promise.withResolvers<void>();
          const agy = syntheticAgy(async (turn, server) => {
            if (turn === 1) {
              seen["tools"] = await mcpCall(server, 1, "tools/list", {});
              seen["report"] = await toolCall(server, 2, "report", {
                state: "progress",
                summary: "Brief received.",
              });
              seen["wake"] = await toolCall(server, 3, "schedule_wake", {
                inMinutes: 30,
                note: "look at the rollout",
              });
              seen["spawn"] = await toolCall(server, 4, "spawn_worker", { feature: "x" });
              await held.promise;
              return;
            }
            if (turn === 2) {
              await held.promise;
              return;
            }
            seen["done"] = await toolCall(server, 5, "report", {
              state: "done",
              summary: "Finished the synthetic task.",
            });
          });
          const host = makeAntigravityHost({
            binary: Effect.succeed("synthetic-agy"),
            env: Effect.succeed({}),
            args: Effect.succeed([]),
            start: agy.start,
            newMessageId: () => MessageId.make(crypto.randomUUID()),
          });
          const agents = Layer.effect(
            AgentHosts,
            Effect.gen(function* () {
              const fallback = yield* AgentHosts;
              const antigravity = yield* host;
              return AgentHosts.of({
                get: (kind) =>
                  kind === "antigravity" ? Effect.succeed(antigravity) : fallback.get(kind),
              });
            }),
          ).pipe(Layer.provideMerge(FakeAgentAdapter));
          const transport = Layer.mergeAll(
            McpTokens.layer,
            NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 }),
          );
          const server = HttpRouter.serve(McpRoute, {
            disableListenLog: true,
            disableLogger: true,
          }).pipe(
            Layer.provideMerge(serverLayer(world, {}, agents).pipe(Layer.provideMerge(transport))),
          );
          yield* Effect.gen(function* () {
            const fake = yield* FakeAgentControl;
            const { thread, workspaceId } = yield* openOrchestrator(world);
            const orchestrator = yield* atAutonomy(thread, "full", {
              workerModels: [ANTIGRAVITY],
            });
            const spawned = (yield* orchestrator.callTool("spawn_worker", {
              project: "shop",
              feature: "synthetic-agy",
              title: "Synthetic Antigravity work",
              brief: "Do the synthetic-agy work.",
            })) as { readonly threadId: ThreadId };

            // The brief arrives as its first prompt, with the thread's own Gram server beside it.
            yield* waitReal(
              "the worker's first turn to play",
              Effect.sync(() => seen["spawn"] !== undefined),
            );
            expect(agy.prompts[0]).toContain("Do the synthetic-agy work.");
            expect(agy.methods).toContain("session/set_mode");
            const tools = JSON.stringify(seen["tools"]);
            for (const name of ["report", "schedule_wake", "message_orchestrator"])
              expect(tools).toContain(`"${name}"`);
            expect(tools).not.toContain('"spawn_worker"');
            expect(JSON.stringify(seen["spawn"])).toMatch(/isError|error/);
            expect(seen["report"]).toMatchObject({ result: {} });
            expect(JSON.stringify(seen["report"])).not.toMatch(/"isError":true/);

            // Its wake is kept in the workspace's stored outbox.
            expect((yield* outboxOf(workspaceId)).wakes).toEqual([
              expect.objectContaining({
                threadId: spawned.threadId,
                note: "look at the rollout",
              }),
            ]);

            // A mid-turn message steers into Antigravity without cancelling the turn.
            const steered = (yield* orchestrator.callTool("send_message", {
              threadId: spawned.threadId,
              message: "Also cover the retry path.",
            })) as { readonly delivered: string; readonly note?: string };
            expect(steered.delivered).toBe("steered");
            expect(agy.prompts[1]).toContain("Also cover the retry path.");
            expect(agy.methods).not.toContain("session/cancel");

            // When Antigravity refuses a mid-turn steer immediately, Gram falls back to
            // queueing it for the next turn without disturbing the active turn.
            agy.control.refuseSteer = "immediate";
            const fallback = (yield* orchestrator.callTool("send_message", {
              threadId: spawned.threadId,
              message: "Then check the queue path.",
            })) as { readonly delivered: string; readonly note?: string };
            expect(fallback.delivered).toBe("queued");

            held.resolve();
            yield* waitReal(
              "the queued message's turn",
              Effect.sync(() => seen["done"] !== undefined),
            );
            expect(
              agy.executed.filter((p) => p.includes("Also cover the retry path.")),
            ).toHaveLength(1);
            expect(
              agy.executed.filter((p) => p.includes("Then check the queue path.")),
            ).toHaveLength(1);

            // The report reaches the orchestrator in its digest.
            // Its progress report already woke the orchestrator; that turn ends first.
            yield* waitStatus(spawned.threadId, "idle");
            yield* completeTurn(yield* fake.latest(thread.id));
            yield* TestClock.adjust("60 seconds");
            yield* waitReal(
              "the digest with the report",
              Effect.sync(() =>
                fake.sessions.some(
                  (session) =>
                    session.options.threadId === thread.id &&
                    session.sent.some((input) =>
                      input.text.includes("Finished the synthetic task."),
                    ),
                ),
              ),
            );
          }).pipe(Effect.provide(server), Effect.scoped);
        }),
    );

    it.effect(
      "fails a steer Antigravity may have taken back to its sender, and never sends it again",
      () =>
        Effect.gen(function* () {
          const world = yield* makeWorld;
          const held = Promise.withResolvers<void>();
          const firstStarted = Promise.withResolvers<void>();
          const agy = syntheticAgy(async (turn) => {
            if (turn === 1) {
              firstStarted.resolve();
              await held.promise;
            }
          });
          yield* Effect.gen(function* () {
            const { orchestrator, threadId } = yield* spawnAgyWorker(
              world,
              "unconfirmed-agy",
              "Start work.",
            );
            yield* Effect.promise(() => firstStarted.promise);
            agy.control.refuseSteer = "after-handover";
            const failed = yield* Effect.flip(
              orchestrator.callTool("send_message", { threadId, message: "Maybe taken." }),
            );
            expect(failed.message).toMatch(/may or may not have taken the message/);
            held.resolve();
            yield* waitStatus(threadId, "idle");
            expect(agy.sent.filter((prompt) => prompt.includes("Maybe taken."))).toHaveLength(1);
            expect(agy.executed.filter((prompt) => prompt.includes("Maybe taken."))).toHaveLength(
              0,
            );
          }).pipe(Effect.provide(agyServer(world, agy.start)), Effect.scoped);
        }),
    );

    it.effect(
      "lets A's tool report and a Stop through while a steer waits on Antigravity, then settles the steer once",
      () =>
        Effect.gen(function* () {
          const world = yield* makeWorld;
          const reported: Array<unknown> = [];
          const bHeld = Promise.withResolvers<void>();
          const agy = syntheticAgy(async (turn, server) => {
            if (turn === 2) return bHeld.promise;
            if (turn !== 1) return;
            // A's tool outlives A's answer, and B shows nothing until it ends: as agy runs it.
            await agy.steerArrived;
            reported.push(
              await toolCall(server, 1, "report", { state: "done", summary: "Tool finished." }),
            );
          });
          agy.control.quietHandover = true;
          yield* Effect.gen(function* () {
            const runtimes = yield* ThreadRuntimes;
            const { orchestrator, threadId } = yield* spawnAgyWorker(
              world,
              "steer-lock-agy",
              "Start work.",
            );
            yield* waitReal(
              "the brief's prompt",
              Effect.sync(() => (agy.prompts.length > 0 ? true : undefined)),
            );
            const steering = yield* Effect.forkScoped(
              orchestrator.callTool("send_message", { threadId, message: "Steer past the tool." }),
            );
            yield* waitReal(
              "the worker's report while the steer waits",
              Effect.sync(() => (reported.length > 0 ? true : undefined)),
            );
            expect(JSON.stringify(reported[0])).not.toMatch(/"isError":true/);
            expect(steering.pollUnsafe()).toBeUndefined();
            expect(agy.methods).not.toContain("session/cancel");
            const stopping = yield* Effect.forkScoped(runtimes.interrupt(threadId));
            yield* waitReal(
              "the Stop's cancel while the steer waits",
              Effect.sync(() => (agy.methods.includes("session/cancel") ? true : undefined)),
            );
            yield* Fiber.join(stopping);
            const sent = (yield* Fiber.join(steering)) as { readonly delivered: string };
            expect(sent.delivered).toBe("steered");
            expect(agy.sent.filter((prompt) => prompt.includes("Steer past the tool."))).toEqual([
              expect.stringContaining("Steer past the tool."),
            ]);
            bHeld.resolve();
          }).pipe(Effect.provide(agyServer(world, agy.start)), Effect.scoped);
        }),
    );

    it.effect(
      "steers once, over the real transport, when A's end, B's output and B's -32603 arrive in one read",
      () =>
        Effect.gen(function* () {
          const world = yield* makeWorld;
          const agy = wireAgy(({ a, b }) => [
            { id: a, result: { stopReason: "end_turn" } },
            {
              method: "session/update",
              params: {
                sessionId: SESSION_NEW.sessionId,
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: "On it." },
                },
              },
            },
            { id: b, error: { code: -32603, message: "provider error" } },
          ]);
          yield* Effect.gen(function* () {
            const { orchestrator, threadId } = yield* spawnAgyWorker(
              world,
              "one-read-agy",
              "Start work.",
            );
            yield* waitReal(
              "the brief's prompt",
              Effect.sync(() => (agy.prompts.length > 0 ? true : undefined)),
            );
            const sent = (yield* orchestrator.callTool("send_message", {
              threadId,
              message: "Steer once.",
            })) as { readonly delivered: string };
            expect(sent.delivered).toBe("steered");
            const runtimes = yield* ThreadRuntimes;
            // B's error ends the turn it took over; nothing is queued to run it again.
            yield* waitReal(
              "the steered turn's end",
              runtimes.status(threadId).pipe(Effect.map((status) => status !== "running")),
            );
            expect((yield* runtimes.summaryOf(threadId))?.queue ?? []).toEqual([]);
            expect(
              agy.prompts.filter((prompt) => prompt.text.includes("Steer once.")),
            ).toHaveLength(1);
            expect(agy.prompts).toHaveLength(2);
            // What B says follows the steer in the transcript, though it reached Gram first.
            const messages = yield* (yield* ThreadStore).listMessages(threadId);
            const at = (said: string) =>
              messages.findIndex((message) => JSON.stringify(message.parts).includes(said));
            expect(at("Steer once.")).toBeGreaterThanOrEqual(0);
            expect(at("On it.")).toBeGreaterThan(at("Steer once."));
          }).pipe(Effect.provide(agyServer(world, agy.start)), Effect.scoped);
        }),
    );

    it.effect("queues without steering on an older agy", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const held = Promise.withResolvers<void>();
        const firstStarted = Promise.withResolvers<void>();
        const agy = syntheticAgy(
          async (turn) => {
            if (turn === 1) {
              firstStarted.resolve();
              await held.promise;
            }
          },
          { agentInfo: { name: "Antigravity ACP Server", version: "1.4.9" } },
        );
        yield* Effect.gen(function* () {
          const { orchestrator, threadId } = yield* spawnAgyWorker(
            world,
            "older-agy",
            "Start older work.",
          );
          yield* Effect.promise(() => firstStarted.promise);
          const sent = (yield* orchestrator.callTool("send_message", {
            threadId,
            message: "Wait for next turn.",
          })) as { readonly delivered: string };
          expect(sent.delivered).toBe("queued");
          expect(agy.executed).toHaveLength(1);
          held.resolve();
          yield* waitReal(
            "queued turn on older agy",
            Effect.sync(
              () =>
                agy.executed.some((prompt) => prompt.includes("Wait for next turn.")) || undefined,
            ),
          );
          yield* waitStatus(threadId, "idle");
          expect(
            agy.executed.filter((prompt) => prompt.includes("Wait for next turn.")),
          ).toHaveLength(1);
        }).pipe(Effect.provide(agyServer(world, agy.start)), Effect.scoped);
      }),
    );
  },
);
