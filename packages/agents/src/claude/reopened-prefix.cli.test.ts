import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type AgentEvent } from "@gram/contracts";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { GatewayKeyProvider } from "../gateway.ts";
import type { OpenSessionOptions } from "../host.ts";
import { buildChildEnv } from "./env.ts";
import { ClaudeEnvironment } from "./environment.ts";
import { ClaudeSdkLive } from "./sdk-live.ts";
import { ClaudeHost, ClaudeHostLayer } from "./session.ts";

// Whether a session that closed and opened again still sends what the provider has cached: the
// first request after it must begin with the last one before it. On an invented local provider and
// connector: no account and no network. Opt in with the binary to run.
const cli = process.env["GRAM_CLAUDE_CLI"];
const MODEL = "claude-opus-5-6";

interface Asked {
  readonly tools: ReadonlyArray<object>;
  readonly system: ReadonlyArray<{ readonly text: string }>;
  readonly messages: ReadonlyArray<object>;
}

const plain = (body: string): Asked => {
  const asked = JSON.parse(body, (key, value: unknown) =>
    key === "cache_control" ? undefined : value,
  ) as Omit<Asked, "messages"> & { messages: ReadonlyArray<{ content: unknown }> };
  return {
    tools: asked.tools,
    system: asked.system,
    messages: asked.messages.map((message) =>
      typeof message.content === "string"
        ? { ...message, content: [{ type: "text", text: message.content }] }
        : message,
    ),
  };
};

const answer = (res: ServerResponse, id: number, bash: string | undefined) => {
  const send = (event: string, data: object) =>
    res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream" });
  send("message_start", {
    message: {
      id: `msg_${id}`,
      type: "message",
      role: "assistant",
      model: MODEL,
      content: [],
      stop_reason: null,
      usage: { input_tokens: 1_000, output_tokens: 0 },
    },
  });
  send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Done." } });
  send("content_block_stop", { index: 0 });
  if (bash !== undefined) {
    send("content_block_start", {
      index: 1,
      content_block: { type: "tool_use", id: `toolu_${id}`, name: "Bash", input: {} },
    });
    send("content_block_delta", {
      index: 1,
      delta: {
        type: "input_json_delta",
        partial_json: JSON.stringify({ command: bash, description: "Look" }),
      },
    });
    send("content_block_stop", { index: 1 });
  }
  send("message_delta", {
    delta: { stop_reason: bash === undefined ? "end_turn" : "tool_use" },
    usage: { output_tokens: 1 },
  });
  send("message_stop", {});
  res.end();
};

const connector = (body: string, res: ServerResponse) => {
  const message = JSON.parse(body === "" ? "{}" : body) as {
    id?: number;
    method?: string;
    params?: { protocolVersion?: string };
  };
  if (message.id === undefined) {
    res.writeHead(202).end();
    return;
  }
  const result =
    message.method === "initialize"
      ? {
          protocolVersion: message.params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "fixture", version: "1.0.0" },
          instructions: "Look things up here.",
        }
      : {
          tools: ["lookup", "search"].map((name) => ({
            name,
            description: `To ${name}.`,
            inputSchema: { type: "object", properties: {} },
          })),
        };
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
};

/** The last request of a session of two turns, and the first of the same one opened again. */
const reopened = (again: Partial<OpenSessionOptions> = {}, connectorTakesMs = 0) =>
  Effect.gen(function* () {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "gram-cli-prefix-")));
    const asked: Array<Asked> = [];
    let isReopened = false;
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString()));
      req.on("end", () => {
        if (req.url === "/mcp") {
          if (isReopened) setTimeout(() => connector(body, res), connectorTakesMs);
          else connector(body, res);
          return;
        }
        if (req.url?.startsWith("/v1/messages") !== true || !body.includes('"stream":true')) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ input_tokens: 1 }));
          return;
        }
        asked.push(plain(body));
        answer(res, asked.length, asked.length === 1 ? "echo one > made.txt" : undefined);
      });
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        server.close();
        rmSync(home, { recursive: true, force: true });
      }),
    );
    const cwd = join(home, "work");
    mkdirSync(cwd);
    writeFileSync(join(cwd, "CLAUDE.md"), "Be brief.");
    const url = yield* Effect.promise(
      () =>
        new Promise<string>((resolve) =>
          server.listen(0, "127.0.0.1", () => {
            const at = server.address();
            resolve(`http://127.0.0.1:${typeof at === "object" && at !== null ? at.port : 0}`);
          }),
        ),
    );
    const profileId = "fixture" as never;
    const env = buildChildEnv({
      PATH: "/usr/bin:/bin",
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
    });
    const layer = ClaudeHostLayer().pipe(
      Layer.provide(
        Layer.mergeAll(
          ClaudeSdkLive,
          Layer.succeed(ClaudeEnvironment)({
            invalidate: Effect.void,
            prepare: Effect.succeed({ binaryPath: cli!, sdkExecutable: cli!, env, warnings: [] }),
            checkAuth: () => Effect.void,
          }),
          Layer.succeed(GatewayKeyProvider)({
            credentials: () =>
              Effect.succeed({
                profile: {
                  id: profileId,
                  name: "Fixture",
                  baseURL: `${url}/v1`,
                  keyRef: "profile:fixture",
                  models: [{ id: MODEL, name: MODEL }],
                },
                key: Redacted.make("sk-fixture-not-a-key"),
              }),
          }),
        ),
      ),
    );
    const turns = (prompts: ReadonlyArray<string>, options: Partial<OpenSessionOptions>) =>
      Effect.gen(function* () {
        const events: Array<AgentEvent> = [];
        const host = yield* ClaudeHost;
        const session = yield* host.open({
          threadId: ThreadId.make("cli-prefix"),
          cwd,
          model: { agent: "claude", model: MODEL, profileId },
          permissionMode: "auto",
          mcpServer: { name: "fixture", url: `${url}/mcp` },
          mcpAllowlist: [`${url}/mcp`],
          instructions: "You dispatch; workers do.",
          ...options,
        });
        yield* Effect.forkScoped(
          Stream.runForEach(session.events, (event) => Effect.sync(() => events.push(event))),
        );
        for (const [at, text] of prompts.entries()) {
          yield* session.send({ text });
          for (let waited = 0; ; waited += 50) {
            if (events.filter((event) => event.type === "turnEnd").length > at) break;
            if (waited > 20_000) return yield* Effect.die(new Error(`no turn ${at + 1}`));
            yield* Effect.sleep("50 millis");
          }
        }
        return events.flatMap((event) =>
          event.type === "identity" ? [event.agentSessionId] : [],
        )[0]!;
      }).pipe(Effect.scoped, Effect.provide(layer));
    const resumeId = yield* turns(["one", "two"], {});
    const before = asked.at(-1)!;
    const sent = asked.length;
    isReopened = true;
    yield* turns(["three"], { resumeId, ...again });
    return { before, after: asked[sent]! };
  });

describe.skipIf(cli === undefined || process.platform === "win32")(
  "what a reopened session sends (GRAM_CLAUDE_CLI)",
  () => {
    for (const connectorTakesMs of [0, 400])
      it.live(
        `begins as the last request did, with a connector that takes ${connectorTakesMs} ms`,
        () =>
          Effect.gen(function* () {
            const { before, after } = yield* reopened({}, connectorTakesMs);
            expect(after.tools).toEqual(before.tools);
            expect(after.system).toEqual(before.system);
            expect(after.messages.slice(0, before.messages.length)).toEqual(before.messages);
          }).pipe(Effect.scoped),
        60_000,
      );

    it.live(
      "changes its system prompt with the instructions, which so may say nothing that varies",
      () =>
        Effect.gen(function* () {
          const { before, after } = yield* reopened({ instructions: "It is 14:32 now." });
          expect(after.system).not.toEqual(before.system);
        }).pipe(Effect.scoped),
      60_000,
    );
  },
);
