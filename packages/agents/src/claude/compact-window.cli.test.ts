import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type AgentEvent } from "@gram/contracts";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { GatewayKeyProvider } from "../gateway.ts";
import { buildChildEnv } from "./env.ts";
import { ClaudeEnvironment } from "./environment.ts";
import { ClaudeSdkLive } from "./sdk-live.ts";
import { ClaudeHost, ClaudeHostLayer } from "./session.ts";

// Where the real CLI compacts a session Gram opened, on an invented local provider: no account, no
// network, a config dir of its own. The provider only claims to have read `sizes` tokens, so no
// context is filled. Opt in with the binary to run.
const cli = process.env["GRAM_CLAUDE_CLI"];

/** Claude Code's own default on its 1M models, as 2.1.354 reports it. */
const CLAUDE_DEFAULT = 400_000;

const provider = (sizes: ReadonlyArray<number>): Server => {
  let asked = 0;
  return createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      if (req.url?.startsWith("/v1/messages") !== true || !body.includes('"stream":true')) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ input_tokens: 1 }));
        return;
      }
      const { model } = JSON.parse(body) as { model: string };
      const size = sizes[asked++] ?? 20_000;
      const send = (event: string, data: object) =>
        res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      send("message_start", {
        message: {
          id: `msg_${asked}`,
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          usage: { input_tokens: size, output_tokens: 0 },
        },
      });
      send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", {
        index: 0,
        delta: { type: "text_delta", text: "<summary>answer</summary>" },
      });
      send("content_block_stop", { index: 0 });
      send("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } });
      send("message_stop", {});
      res.end();
    });
  });
};

/** Sends one prompt per size plus one more, and gives the meter's window and what was compacted. */
const run = (
  model: string,
  sizes: ReadonlyArray<number>,
  own: { readonly settings?: object; readonly env?: Readonly<Record<string, string>> } = {},
) =>
  Effect.gen(function* () {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "gram-cli-compact-")));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(home, { recursive: true, force: true })),
    );
    const cwd = join(home, "work");
    mkdirSync(cwd);
    mkdirSync(join(home, ".claude"));
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify(own.settings ?? {}));
    const server = provider(sizes);
    yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));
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
      ...own.env,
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
                  models: [{ id: model, name: model }],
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
        threadId: ThreadId.make("cli-compact"),
        cwd,
        model: { agent: "claude", model, profileId },
        permissionMode: "acceptEdits",
      });
    }).pipe(Effect.provide(layer));
    yield* Effect.forkScoped(
      Stream.runForEach(session.events, (event) => Effect.sync(() => events.push(event))),
    );
    for (let turn = 1; turn <= sizes.length + 1; turn++) {
      yield* session.send({ text: `prompt ${turn}` });
      for (let waited = 0; ; waited += 50) {
        if (events.filter((event) => event.type === "turnEnd").length >= turn) break;
        if (waited > 20_000) return yield* Effect.die(new Error(`no turn ${turn}`));
        yield* Effect.sleep("50 millis");
      }
    }
    const usage = events.findLast((event) => event.type === "usage");
    return {
      window: usage?.contextWindow,
      compactsAt: usage?.compactsAt,
      compactions: events.filter(
        (event) => event.type === "chunk" && event.chunk.type === "data-compaction",
      ).length,
    };
  });

describe.skipIf(cli === undefined || process.platform === "win32")(
  "where Claude Code compacts a session Gram opened (GRAM_CLAUDE_CLI)",
  () => {
    it.live(
      "follows Claude Code's own default on a 1M model",
      () =>
        Effect.gen(function* () {
          expect(yield* run("claude-opus-5-6", [20_000, 450_000])).toEqual({
            window: CLAUDE_DEFAULT,
            compactsAt: 367_000,
            compactions: 1,
          });
        }).pipe(Effect.scoped),
      60_000,
    );

    it.live(
      "keeps the size a person set, in their settings or their environment",
      () =>
        Effect.gen(function* () {
          const [settings, perModel, env] = yield* Effect.all(
            [
              run("claude-opus-5-6", [20_000, 450_000], {
                settings: { autoCompactWindow: 700_000 },
              }),
              run("claude-opus-5-6", [20_000, 450_000], {
                settings: {
                  modelSettings: { "claude-opus-5-6": { autoCompactWindow: 600_000 } },
                },
              }),
              run("claude-opus-5-6", [20_000, 280_000], {
                env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000" },
              }),
            ],
            { concurrency: 3 },
          );
          expect(settings).toEqual({ window: 700_000, compactsAt: 667_000, compactions: 0 });
          expect(perModel).toEqual({ window: 600_000, compactsAt: 567_000, compactions: 0 });
          expect(env).toEqual({ window: 300_000, compactsAt: 267_000, compactions: 1 });
        }).pipe(Effect.scoped),
      60_000,
    );

    it.live(
      "leaves a model with a smaller window at its own",
      () =>
        Effect.gen(function* () {
          const { window, compactsAt } = yield* run("claude-haiku-4-5", [20_000]);
          expect({ window, compactsAt }).toEqual({ window: 200_000, compactsAt: 167_000 });
        }).pipe(Effect.scoped),
      60_000,
    );
  },
);
