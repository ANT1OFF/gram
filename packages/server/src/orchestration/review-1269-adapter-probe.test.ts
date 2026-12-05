// REVIEW PROBE (local only). Antigravity as a worker: admitted at Full autonomy, said plainly where it isn't, and driven end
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
import { McpRoute } from "../app-tools/http-mcp.ts";
import { McpTokens } from "../app-tools/mcp-tokens.ts";
import { DecisionHook } from "../embedding/decision-hook.ts";
import { hasGit } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { HttpRouter } from "../platform/unstable.ts";
import { AgentHosts } from "../runtime/agent-hosts.ts";
import { FakeAgentAdapter, FakeAgentControl } from "../runtime/fake-agent.ts";
import { Orchestration } from "./service.ts";
import { inServer } from "./service-kit.ts";
import {
  atAutonomy,
  completeTurn,
  makeWorld,
  openOrchestrator,
  outboxOf,
  serverLayer,
  waitReal,
  waitStatus,
} from "./test-harness.ts";

/** What a spawn that went ahead returns. */
type Spawned = { readonly threadId: ThreadId; readonly warning?: string };

const CLAUDE = { agent: "claude", model: "fake-opus", default: true } as const;
const ANTIGRAVITY = { agent: "antigravity", model: "fake-opus" } as const;
const GROK = { agent: "grok", model: "fake-opus" } as const;

/** An orchestrator whose workers may be Claude Code, Antigravity or Grok Build, as it lists them. */
const rosterAt = (world: Parameters<typeof openOrchestrator>[0], autonomy: "full") =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const orchestration = yield* Orchestration;
    const { thread, workspaceId } = yield* openOrchestrator(world);
    yield* store.updateWorkspace(workspaceId, (state) => ({
      ...state,
      charter: { ...DEFAULT_CHARTER, autonomy, workerModels: [CLAUDE, ANTIGRAVITY, GROK] },
    }));
    return { thread, listed: (yield* orchestration.listWorkers(thread.id, {})).workerModels };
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
const syntheticAgy = (
  onPrompt: (turn: number, server: McpServer) => Promise<void>,
  onCancel: () => void = () => {},
) => {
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
      if (method === "session/cancel") onCancel();
    },
    ended: new Promise<string>(() => {}),
    pid: 1,
    stop: async () => {},
  });
  return { prompts, servers, methods, start };
};


describe.skipIf(!hasGit || process.platform === "win32")("review probe: queued messages and stop", () => {
  it.effect("queues an interrupt and a steer, delivers each once at the next turn, and stop cuts the turn", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const held = Promise.withResolvers<void>();
      let cancelled = false;
      const agy = syntheticAgy(
        async (turn) => {
          if (turn === 1) {
            await held.promise;
          }
        },
        () => {
          cancelled = true;
          held.resolve();
        },
      );
      // A cancelled prompt answers with stopReason cancelled.
      const start: typeof agy.start = (opts) => {
        const peer = agy.start(opts);
        return {
          ...peer,
          request: async (method, params) => {
            const out = await peer.request(method, params);
            return method === "session/prompt" && cancelled && agy.prompts.length === 1
              ? { stopReason: "cancelled" }
              : out;
          },
        };
      };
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
      const server = HttpRouter.serve(McpRoute, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.provideMerge(serverLayer(world, {}, agents).pipe(Layer.provideMerge(transport))),
      );
      yield* Effect.gen(function* () {
        const { thread } = yield* openOrchestrator(world);
        const orchestrator = yield* atAutonomy(thread, "full", { workerModels: [ANTIGRAVITY] });
        const spawned = (yield* orchestrator.callTool("spawn_worker", {
          project: "shop",
          feature: "probe-agy",
          title: "Probe",
          brief: "Do the probe work.",
        })) as { readonly threadId: ThreadId };
        yield* waitReal("first prompt", Effect.sync(() => (agy.prompts.length >= 1 ? true : undefined)));
        yield* waitStatus(spawned.threadId, "running");
        const interrupt = (yield* orchestrator.callTool("send_message", {
          threadId: spawned.threadId,
          message: "INTERRUPT-TEXT",
          mode: "interrupt",
        })) as { readonly delivered: string; readonly note?: string };
        expect(interrupt.delivered).toBe("queued");
        expect(interrupt.note).toMatch(/queued for its next turn/);
        expect(agy.methods).not.toContain("session/cancel");
        const steer = (yield* orchestrator.callTool("send_message", {
          threadId: spawned.threadId,
          message: "STEER-TEXT",
        })) as { readonly delivered: string; readonly note?: string };
        expect(steer.delivered).toBe("queued");
        expect(JSON.stringify(steer)).not.toMatch(/"steered"/);
        const stopped = (yield* orchestrator.callTool("stop_thread", {
          threadId: spawned.threadId,
        })) as { readonly stopped: boolean };
        expect(stopped.stopped).toBe(true);
        yield* waitReal("cancel reached agy", Effect.sync(() => (cancelled ? true : undefined)));
        yield* waitReal(
          "a later turn with the queued messages",
          Effect.sync(() => (agy.prompts.length >= 2 ? true : undefined)),
        ).pipe(Effect.exit);
        yield* waitStatus(spawned.threadId, "idle").pipe(Effect.exit);
        const all = agy.prompts.join("\n----\n");
        const count = (needle: string) => all.split(needle).length - 1;
        expect(agy.prompts[1]).toMatch(/INTERRUPT-TEXT[\s\S]*STEER-TEXT/);
        expect({ interrupt: count("INTERRUPT-TEXT"), steer: count("STEER-TEXT") }).toEqual({
          interrupt: 1,
          steer: 1,
        });
      }).pipe(Effect.provide(server), Effect.scoped);
    }),
  );
});
