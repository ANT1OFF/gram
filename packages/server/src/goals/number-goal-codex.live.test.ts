// `GRAM_LIVE_CODEX=1`: the installed `codex app-server` asks for a goal over the real `/mcp`, against
// a scripted local model, and the user answers after Codex's own 300 second limit. It takes over
// five minutes. No network beyond localhost.

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import { GatewayKeyProvider } from "@gram/agents";
import { CodexHost, CodexHostLive } from "@gram/agents/codex";
import { ProfileId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { McpRoute } from "../app-tools/http-mcp.ts";
import { McpTokens } from "../app-tools/mcp-tokens.ts";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { makeWorld, serverLayer, waitReal } from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { HttpRouter } from "../platform/unstable.ts";
import { AgentHosts } from "../runtime/agent-hosts.ts";
import { FakeAgentAdapter } from "../runtime/fake-agent.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { makeNumberGoalTools } from "./number-goal-tools.ts";

const ANSWERED_AFTER = "310 seconds";

const GOAL = {
  title: "Lint errors",
  command: "echo ran >> runs.txt; echo 9",
  reads: "output",
  direction: "atMost",
  target: 2,
};

const usage = {
  input_tokens: 5,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens: 2,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: 7,
};

const turn = (n: number, item: Record<string, unknown>) =>
  [
    { type: "response.created", response: { id: `resp_${n}` } },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { id: `resp_${n}`, usage } },
  ]
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");

/** Calls `set_number_goal` on the first request and says "done" on the rest, keeping what it read. */
const scriptedModel = Effect.acquireRelease(
  Effect.promise(async () => {
    const read: Array<string> = [];
    const server = createServer((req, res) => {
      let body = "";
      req
        .on("data", (chunk: Buffer) => (body += chunk.toString("utf8")))
        .on("end", () => {
          const n = read.push(body);
          res.writeHead(200, { "content-type": "text/event-stream" }).end(
            n === 1
              ? turn(n, {
                  type: "function_call",
                  id: "fc_1",
                  call_id: "call_1",
                  namespace: "mcp__gram",
                  name: "set_number_goal",
                  arguments: JSON.stringify(GOAL),
                })
              : turn(n, {
                  type: "message",
                  role: "assistant",
                  id: `msg_${n}`,
                  content: [{ type: "output_text", text: "done" }],
                }),
          );
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { server, read, port: (server.address() as AddressInfo).port };
  }),
  ({ server }) => Effect.sync(() => server.close()),
);

it.live.skipIf(process.env["GRAM_LIVE_CODEX"] !== "1")(
  "gives Codex its goal's first number when the user takes over five minutes to say yes",
  () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const model = yield* scriptedModel;
      const home = join(world.dir, "codex-home");
      mkdirSync(home);
      const profile = {
        id: ProfileId.make("local"),
        name: "Local",
        baseURL: `http://127.0.0.1:${model.port}/v1`,
        keyRef: "ref",
        models: [{ id: "gpt-5.5", name: "GPT-5.5" }],
      };
      const codex = CodexHostLive({
        servers: {
          gatewayHome: () => Effect.succeed(home),
          gateRules: { install: () => Effect.void, remove: Effect.void },
        },
      }).pipe(
        Layer.provide(
          Layer.succeed(GatewayKeyProvider)({
            credentials: () =>
              Effect.succeed({ profile, key: Redacted.make("gram-dummy-not-a-key") }),
          }),
        ),
      );
      const agents = Layer.effect(
        AgentHosts,
        Effect.gen(function* () {
          const fallback = yield* AgentHosts;
          const host = yield* CodexHost;
          return AgentHosts.of({
            get: (kind) => (kind === "codex" ? Effect.succeed(host) : fallback.get(kind)),
          });
        }),
      ).pipe(Layer.provideMerge(FakeAgentAdapter), Layer.provide(codex), Layer.orDie);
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
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        yield* (yield* AppToolRegistry).register(yield* makeNumberGoalTools);
        const { id } = yield* runtimes.create({
          model: { agent: "codex", model: "gpt-5.5", profileId: profile.id },
          projectRoot: world.repo,
          checkout: { kind: "main", path: world.repo },
          mode: "default",
          input: { text: "Get lint errors to 2" },
        });
        const card = yield* waitReal(
          "the card",
          store.listRequests(id).pipe(Effect.map(([first]) => first)),
        );
        yield* Effect.sleep(ANSWERED_AFTER);
        expect(model.read).toHaveLength(1);
        yield* runtimes.respond(
          id,
          card.id,
          { kind: "approval", decision: "allow", scope: "once" },
          card.shown,
        );
        yield* waitReal(
          "the model's next request",
          Effect.sync(() => model.read.length === 2),
        );
        expect(model.read[1]).toContain("0 of 5 used");
        expect(model.read[1]).not.toContain("timed out");
        expect(readFileSync(join(world.repo, "runs.txt"), "utf8")).toBe("ran\n");
      }).pipe(Effect.provide(server));
    }).pipe(Effect.scoped),
  400_000,
);
