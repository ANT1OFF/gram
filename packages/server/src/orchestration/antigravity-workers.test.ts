// Antigravity as a worker: admitted at Full autonomy, said plainly where it isn't, and driven end
// to end through Gram's own Antigravity adapter over a synthetic `agy acp` peer. No real CLI,
// provider or sign-in is involved.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { describe, expect, it } from "@effect/vitest";
import { makeAntigravityHost } from "@gram/agents/antigravity";
import { DEFAULT_CHARTER, MessageId, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { createServer } from "node:http";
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
              /^needs Full autonomy: Antigravity cannot enforce/,
            );
            expect(listed[2]?.unavailable).toMatch(
              /^needs Full autonomy: Grok Build cannot enforce/,
            );
            expect(listed[3]?.unavailable).toMatch(/^needs Full autonomy: OpenCode cannot enforce/);
            const spawned = (yield* orchestration.spawnWorker(full.thread.id, {
              project: "shop",
              feature: `fallback-${autonomy}`,
              title: "Fall back",
              brief: "Do the work.",
              model: "antigravity:fake-opus",
            })) as Spawned;
            expect(spawned.warning).toMatch(
              /antigravity:fake-opus is unavailable here \(needs Full autonomy.*so this worker runs on/,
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

/**
 * A stand-in `agy acp`. Each prompt's text is kept, with the Gram server its session was given;
 * `onPrompt` plays the turn (MCP calls through that server, holding the turn open) before it
 * ends.
 */
const syntheticAgy = (onPrompt: (turn: number, server: McpServer) => Promise<void>) => {
  const prompts: Array<string> = [];
  const servers: Array<McpServer> = [];
  const methods: Array<string> = [];
  const start: Parameters<typeof makeAntigravityHost>[0]["start"] = () => ({
    request: async (method, params) => {
      methods.push(method);
      switch (method) {
        case "initialize":
          return { agentCapabilities: {} };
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
          prompts.push(blocks.map((block) => block.text ?? "").join("\n"));
          const server = servers.at(-1);
          if (server !== undefined) await onPrompt(prompts.length, server);
          return { stopReason: "end_turn" };
        }
        default:
          return {};
      }
    },
    notify: (method: string) => {
      methods.push(method);
    },
    ended: new Promise<string>(() => {}),
    pid: 1,
    stop: async () => {},
  });
  return { prompts, servers, methods, start };
};

describe.skipIf(!hasGit || process.platform === "win32")(
  "a Full Antigravity worker over Gram's Antigravity adapter",
  () => {
    it.effect(
      "takes its brief, reaches the worker tools, reports, keeps a wake and queues a message",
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

            // A message mid-turn can't be steered into Antigravity: it waits for the next turn,
            // and the orchestrator is told so.
            const sent = (yield* orchestrator.callTool("send_message", {
              threadId: spawned.threadId,
              message: "Also cover the retry path.",
            })) as { readonly delivered: string; readonly note?: string };
            expect(sent.delivered).toBe("queued");
            expect(sent.note).toMatch(/Antigravity takes no messages mid-turn.*next turn/);
            // Asked to interrupt, it is queued too: the turn runs on, and the sender is told so.
            const interrupting = (yield* orchestrator.callTool("send_message", {
              threadId: spawned.threadId,
              message: "Stop and look at the queue first.",
              mode: "interrupt",
            })) as { readonly delivered: string; readonly note?: string };
            expect(interrupting.delivered).toBe("queued");
            expect(interrupting.note).toMatch(/wasn't interrupted and keeps running; stop_thread/);
            expect(agy.methods).not.toContain("session/cancel");
            held.resolve();
            yield* waitReal(
              "the queued message's turn",
              Effect.sync(() => seen["done"] !== undefined),
            );
            expect(agy.prompts[1]).toContain("Also cover the retry path.");
            expect(agy.prompts[1]).toContain("Stop and look at the queue first.");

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
  },
);
