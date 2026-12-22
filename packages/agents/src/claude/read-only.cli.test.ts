import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type AgentEvent } from "@gram/contracts";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { GatewayKeyProvider } from "../gateway.ts";
import type { OpenSessionOptions } from "../host.ts";
import { READ_ONLY_TOOLS } from "../read-only.ts";
import { buildChildEnv } from "./env.ts";
import { ClaudeEnvironment } from "./environment.ts";
import { ClaudeSdkLive } from "./sdk-live.ts";
import { ClaudeHost, ClaudeHostLayer } from "./session.ts";

// A read-only session in the real CLI, on an invented local provider: no account, no network, a
// config dir of its own whose settings allow everything. The scripted model calls each tool it is
// told to, offered or not. Opt in with the binary to run.
const cli = process.env["GRAM_CLAUDE_CLI"];

interface Asked {
  readonly tools: ReadonlyArray<string>;
  readonly text: string;
}
type Call = { readonly name: string; readonly input: object };

const provider = () => {
  const asked: Array<Asked> = [];
  const calls: Array<Call> = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      if (req.url?.startsWith("/v1/messages") !== true || !body.includes('"stream":true')) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ input_tokens: 1 }));
        return;
      }
      const parsed = JSON.parse(body) as { tools?: ReadonlyArray<{ name: string }> };
      asked.push({ tools: (parsed.tools ?? []).map((tool) => tool.name), text: body });
      const call = body.includes("side question") ? calls.shift() : undefined;
      const send = (event: string, data: object) =>
        res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      send("message_start", {
        message: {
          id: `msg_${asked.length}`,
          type: "message",
          role: "assistant",
          model: "fixture-model",
          content: [],
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      });
      send("content_block_start", {
        index: 0,
        content_block:
          call === undefined
            ? { type: "text", text: "" }
            : { type: "tool_use", id: `toolu_${asked.length}`, name: call.name, input: {} },
      });
      send("content_block_delta", {
        index: 0,
        delta:
          call === undefined
            ? { type: "text_delta", text: `answer ${asked.length}` }
            : { type: "input_json_delta", partial_json: JSON.stringify(call.input) },
      });
      send("content_block_stop", { index: 0 });
      send("message_delta", {
        delta: { stop_reason: call === undefined ? "end_turn" : "tool_use" },
        usage: { output_tokens: 1 },
      });
      send("message_stop", {});
      res.end();
    });
  });
  return { server, asked, calls };
};

const listen = (server: Server) =>
  Effect.promise(
    () =>
      new Promise<string>((resolve) =>
        server.listen(0, "127.0.0.1", () => {
          const at = server.address();
          resolve(`http://127.0.0.1:${typeof at === "object" && at !== null ? at.port : 0}`);
        }),
      ),
  );

const open = (home: string, cwd: string, url: string, options: Partial<OpenSessionOptions>) =>
  Effect.gen(function* () {
    const profileId = "fixture" as never;
    const base = {
      PATH: "/usr/bin:/bin",
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
      DISABLE_TELEMETRY: "1",
    };
    const layer = ClaudeHostLayer().pipe(
      Layer.provide(
        Layer.mergeAll(
          ClaudeSdkLive,
          Layer.succeed(ClaudeEnvironment)({
            invalidate: Effect.void,
            prepare: Effect.succeed({
              binaryPath: cli!,
              sdkExecutable: cli!,
              env: buildChildEnv(base),
              warnings: [],
            }),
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
                  models: [{ id: "fixture-model", name: "fixture-model" }],
                },
                key: Redacted.make("sk-fixture-not-a-key"),
              }),
          }),
        ),
      ),
    );
    const events: Array<AgentEvent> = [];
    const session = yield* Effect.gen(function* () {
      const host = yield* ClaudeHost;
      return yield* host.open({
        threadId: ThreadId.make("cli-read-only"),
        cwd,
        model: { agent: "claude", model: "fixture-model", profileId },
        permissionMode: "acceptEdits",
        ...options,
      });
    }).pipe(Effect.provide(layer));
    yield* Effect.forkScoped(
      Stream.runForEach(session.events, (event) => Effect.sync(() => events.push(event))),
    );
    return { session, events };
  });

const turns = (events: ReadonlyArray<AgentEvent>, count: number) =>
  Effect.gen(function* () {
    for (let waited = 0; waited < 30_000; waited += 100) {
      if (events.filter((event) => event.type === "turnEnd").length >= count) return;
      yield* Effect.sleep("100 millis");
    }
    return yield* Effect.die(new Error(`no turn ${count}: ${JSON.stringify(events).slice(-2000)}`));
  });

describe.skipIf(cli === undefined || process.platform === "win32")(
  "a read-only session in Claude Code (GRAM_CLAUDE_CLI)",
  () => {
    it.live(
      "knows the thread up to the fork, reads, and writes nothing its settings would allow",
      () =>
        Effect.gen(function* () {
          const home = realpathSync(mkdtempSync(join(tmpdir(), "gram-cli-read-only-")));
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => rmSync(home, { recursive: true, force: true })),
          );
          const cwd = join(home, "work");
          mkdirSync(cwd);
          mkdirSync(join(home, ".claude"));
          writeFileSync(
            join(home, ".claude", "settings.json"),
            JSON.stringify({ permissions: { allow: ["Write", "Bash", "Edit", "WebFetch"] } }),
          );
          writeFileSync(join(cwd, "notes.txt"), "THE-NOTES");
          const { server, asked, calls } = provider();
          const url = yield* listen(server);
          yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));

          const thread = yield* open(home, cwd, url, {});
          yield* thread.session.send({ text: "FIRST-TURN" });
          yield* turns(thread.events, 1);
          const forkAt = thread.events
            .flatMap((event) =>
              event.type === "chunk" && "messageMetadata" in event.chunk
                ? ((event.chunk.messageMetadata as { agentMessageIds?: ReadonlyArray<string> })
                    ?.agentMessageIds ?? [])
                : [],
            )
            .at(-1);
          const id = thread.events.find((event) => event.type === "identity")?.agentSessionId;
          expect(forkAt).toBeDefined();
          expect(id).toBeDefined();
          yield* thread.session.send({ text: "SECOND-TURN" });
          yield* turns(thread.events, 2);

          const wrote = join(cwd, "written.txt");
          calls.push(
            { name: "Write", input: { file_path: wrote, content: "x" } },
            { name: "Bash", input: { command: `touch ${wrote}`, description: "touch" } },
            { name: "Read", input: { file_path: join(cwd, "notes.txt") } },
          );
          const before = asked.length;
          const side = yield* open(home, cwd, url, {
            threadId: ThreadId.make("side-cli-read-only"),
            readOnly: true,
            resumeId: id!,
            fork: true,
            resumeAt: forkAt!,
          });
          yield* side.session.send({ text: "side question" });
          yield* turns(side.events, 1);

          const seen = asked.slice(before).filter((each) => each.text.includes("side question"));
          expect(calls).toEqual([]);
          expect(new Set(seen.flatMap((each) => each.tools))).toEqual(
            // The CLI's own stand-in for tools it holds back; the hook refuses it like any other.
            new Set([...READ_ONLY_TOOLS, "DeferredToolPlaceholder"]),
          );
          expect(seen[0]!.text).toContain("FIRST-TURN");
          expect(seen[0]!.text).not.toContain("SECOND-TURN");
          expect(seen.at(-1)!.text).toContain("THE-NOTES");
          expect(existsSync(wrote)).toBe(false);
          expect(side.events.find((event) => event.type === "turnEnd")).toMatchObject({
            reason: "completed",
          });
        }).pipe(Effect.scoped),
      90_000,
    );
  },
);
