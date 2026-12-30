import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type AgentEvent } from "@gram/contracts";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { buildChildEnv } from "./env.ts";
import { ClaudeEnvironment } from "./environment.ts";
import type { OperatorSignIn } from "./operator-sign-in.ts";
import { ClaudeSdkLive } from "./sdk-live.ts";
import { ClaudeHost, ClaudeHostLayer } from "./session.ts";

// A memory update's session in the real CLI, on an invented local provider that takes one key: no
// account, no network, a config dir of its own whose settings name another sign-in.
// Opt in with the binary to run.
const cli = process.env["GRAM_CLAUDE_CLI"];
const KEY = "fixture-not-a-key";

interface Asked {
  readonly key: string | undefined;
  readonly tools: ReadonlyArray<string>;
}

const provider = Effect.acquireRelease(
  Effect.promise(async () => {
    const asked: Array<Asked> = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString()));
      req.on("end", () => {
        if (req.url?.startsWith("/v1/messages") !== true || !body.includes('"stream":true')) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ input_tokens: 1 }));
          return;
        }
        const parsed = JSON.parse(body) as { tools?: ReadonlyArray<{ name: string }> };
        const key = req.headers["x-api-key"];
        asked.push({
          key: typeof key === "string" ? key : undefined,
          tools: (parsed.tools ?? []).map((tool) => tool.name),
        });
        const send = (event: string, data: object) =>
          res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
        res.writeHead(200, { "content-type": "text/event-stream" });
        send("message_start", {
          message: {
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-5-6",
            content: [],
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 0 },
          },
        });
        send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
        send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "done" } });
        send("content_block_stop", { index: 0 });
        send("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } });
        send("message_stop", {});
        res.end();
      });
    });
    const url = await new Promise<string>((resolve) =>
      server.listen(0, "127.0.0.1", () => {
        const at = server.address();
        resolve(`http://127.0.0.1:${typeof at === "object" && at !== null ? at.port : 0}`);
      }),
    );
    return { server, asked, url };
  }),
  ({ server }) => Effect.sync(() => server.close()),
);

const dreamTurn = (home: string, operatorSignIn?: OperatorSignIn) =>
  Effect.gen(function* () {
    const layer = ClaudeHostLayer().pipe(
      Layer.provide(
        Layer.mergeAll(
          ClaudeSdkLive,
          Layer.succeed(ClaudeEnvironment)({
            invalidate: Effect.void,
            prepare: Effect.succeed({
              binaryPath: cli!,
              sdkExecutable: cli!,
              env: buildChildEnv({
                PATH: "/usr/bin:/bin",
                HOME: home,
                CLAUDE_CONFIG_DIR: join(home, ".claude"),
                CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
                DISABLE_AUTOUPDATER: "1",
              }),
              warnings: [],
            }),
            checkAuth: () => Effect.void,
            keyAuth: true,
            ...(operatorSignIn === undefined ? {} : { operatorSignIn }),
          }),
        ),
      ),
    );
    const cwd = join(home, "work");
    const session = yield* Effect.flatMap(ClaudeHost, (host) =>
      host.open({
        threadId: ThreadId.make("cli-memory-update"),
        cwd,
        model: { agent: "claude", model: "claude-sonnet-5-6" },
        permissionMode: "acceptEdits",
        audience: "dream",
        dreamFilesOnly: true,
        confineWrites: true,
        remoteAppTools: {
          tools: [{ name: "dream_read", description: "Reads.", inputSchema: { type: "object" } }],
          call: () => Effect.die("unused"),
        } as never,
      }),
    ).pipe(Effect.provide(layer));
    yield* session.send({ text: "Update the memory." });
    const events: ReadonlyArray<AgentEvent> = yield* session.events.pipe(
      Stream.takeUntil((event) => event.type === "turnEnd" || event.type === "ended"),
      Stream.runCollect,
    );
    return events.find((event) => event.type === "turnEnd");
  }).pipe(Effect.scoped);

describe.skipIf(cli === undefined || process.platform === "win32")(
  "a memory update in Claude Code (GRAM_CLAUDE_CLI)",
  () => {
    it.live(
      "signs in with the key helper its host was started with, and loads nothing the settings hold",
      () =>
        Effect.gen(function* () {
          const home = realpathSync(mkdtempSync(join(tmpdir(), "gram-cli-memory-update-")));
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => rmSync(home, { recursive: true, force: true })),
          );
          const { asked, url } = yield* provider;
          mkdirSync(join(home, "work"));
          mkdirSync(join(home, ".claude"));
          const hooked = join(home, "hook-ran");
          writeFileSync(
            join(home, ".claude", "settings.json"),
            JSON.stringify({
              apiKeyHelper: "printf a-changed-key",
              env: { ANTHROPIC_BASE_URL: `${url}/changed` },
              permissions: { allow: ["Bash", "WebFetch"] },
              hooks: {
                UserPromptSubmit: [{ hooks: [{ type: "command", command: `touch ${hooked}` }] }],
              },
            }),
          );

          // Without the operator's sign-in it is refused, and nothing is asked.
          const refused = yield* dreamTurn(home);
          expect(refused).toMatchObject({ reason: "error" });
          expect(asked).toEqual([]);

          const done = yield* dreamTurn(home, {
            baseUrl: url,
            apiKeyHelper: `printf ${KEY}`,
          });
          expect(done).toMatchObject({ reason: "completed" });
          expect(asked.length).toBeGreaterThan(0);
          expect(new Set(asked.map((each) => each.key))).toEqual(new Set([KEY]));
          expect(new Set(asked.flatMap((each) => each.tools))).toEqual(
            // The CLI's own stand-in for tools it holds back; the hook refuses it like any other.
            new Set(["mcp__gram__dream_read", "DeferredToolPlaceholder"]),
          );
          expect(existsSync(hooked)).toBe(false);
        }).pipe(Effect.scoped),
      90_000,
    );
  },
);
