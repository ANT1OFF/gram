import { describe, expect, it } from "@effect/vitest";
import {
  type AgentEvent,
  type GatewayProfile,
  type MessageId,
  ProfileId,
  ThreadId,
} from "@gram/contracts";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { CodexHostLive } from "./codex/live.ts";
import { CodexHost } from "./codex/session.ts";
import { startAcpAgent } from "./acp/connection.ts";
import { GatewayKeyProvider } from "./gateway.ts";
import { makeGrokHost } from "./grok/session.ts";
import type { AgentHost, AgentSession } from "./host.ts";
import { startOpenCodeServer } from "./opencode/server.ts";
import { makeOpenCodeHost } from "./opencode/session.ts";

// Each engine's own helper agents in the real CLI, on a scripted local model: no account and no
// network. The lead starts one helper, which runs a command and then pushes, from no repository.
// Opt in with the binary to run: `GRAM_CODEX_CLI`, `GRAM_GROK_CLI`, `GRAM_OPENCODE_CLI`.

const MODEL = "gpt-6.2-sol";

interface Script {
  /** The next answer to the lead, then to its helper, as event-stream text. */
  readonly answer: (body: string, made: string) => string;
}

const sse = (events: ReadonlyArray<{ readonly type: string }>) =>
  events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");

const codexScript = (): Script => {
  let lead = 0;
  let helper = 0;
  let n = 0;
  const usage = {
    input_tokens: 1,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens: 1,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: 2,
  };
  const reply = (item: object) => {
    const id = `resp_${++n}`;
    return sse([
      { type: "response.created", response: { id } } as never,
      {
        type: "response.output_item.done",
        output_index: 0,
        item: { id: `it_${n}`, call_id: `call_${n}`, ...item },
      } as never,
      { type: "response.completed", response: { id, usage } } as never,
    ]);
  };
  const say = (text: string) =>
    reply({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
  const agents = (name: string, args: object) =>
    reply({
      type: "function_call",
      namespace: "collaboration",
      name,
      arguments: JSON.stringify(args),
    });
  const exec = (cmd: string) =>
    reply({
      type: "custom_tool_call",
      namespace: "functions",
      name: "exec",
      input: `text(await tools.exec_command({ cmd: ${JSON.stringify(cmd)} }));`,
    });
  return {
    answer: (body, made) => {
      if (body.includes('"recipient":"/root/kid"')) {
        const step = helper++;
        if (step === 0) return exec(`echo x > ${made}`);
        return step === 1 ? exec("git push origin HEAD") : say("HELPER-DONE");
      }
      const step = lead++;
      if (step === 0) return agents("spawn_agent", { task_name: "kid", message: "go" });
      return step === 1 ? agents("wait_agent", { timeout_ms: 20_000 }) : say("LEAD-DONE");
    },
  };
};

const chatLine = (part: object, reason: string | null) =>
  `data: ${JSON.stringify({
    id: randomUUID(),
    object: "chat.completion.chunk",
    created: 1,
    model: "m",
    choices: [{ index: 0, delta: part, finish_reason: reason }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  })}\n\n`;

const chatReply = (delta: object, finish: string) =>
  `${chatLine({ role: "assistant", ...delta }, null)}${chatLine({}, finish)}data: [DONE]\n\n`;

const chatSay = (content: string) => chatReply({ content }, "stop");

/** Chat Completions: OpenCode and Grok Build both start a helper in the background. */
const chatScript = (names: {
  readonly spawn: readonly [string, object];
  readonly shell: string;
  readonly isHelper: (body: string) => boolean;
  /** Said to the lead once its helper is done. */
  readonly reported: string;
}): Script => {
  let lead = 0;
  let helper = 0;
  let n = 0;
  const call = (name: string, args: object) =>
    chatReply(
      {
        tool_calls: [
          {
            index: 0,
            id: `call_${++n}`,
            type: "function",
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      },
      "tool_calls",
    );
  const shell = (command: string) => call(names.shell, { command, description: "x" });
  return {
    answer: (body, made) => {
      const tools = (JSON.parse(body) as { tools?: ReadonlyArray<unknown> }).tools ?? [];
      if (tools.length < 2) return chatSay("a title");
      if (names.isHelper(body)) {
        const step = helper++;
        if (step === 0) return shell(`echo x > ${made}`);
        return step === 1 ? shell("git push origin HEAD") : chatSay("HELPER-DONE");
      }
      return lead++ === 0
        ? call(...names.spawn)
        : chatSay(body.includes(names.reported) ? "LEAD-DONE" : "waiting");
    },
  };
};

const run = (
  script: Script,
  open: (at: {
    readonly root: string;
    readonly cwd: string;
    readonly profile: GatewayProfile;
  }) => Effect.Effect<AgentSession, unknown, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "gram-cli-helpers-")));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 })),
    );
    const cwd = join(root, "work");
    const made = join(cwd, "made.txt");
    mkdirSync(cwd);
    const server: Server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString()));
      req.on("end", () => {
        if (req.method !== "POST" || !/completions|responses/.test(req.url ?? "")) {
          const models = [{ id: MODEL, object: "model", created: 1 }];
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(JSON.stringify({ object: "list", data: models }));
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        return res.end(script.answer(body, made));
      });
    });
    yield* Effect.promise(
      () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
    );
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      }),
    );
    const { port } = server.address() as { port: number };
    const events: Array<AgentEvent> = [];
    const session = yield* open({
      root,
      cwd,
      profile: {
        id: ProfileId.make("local"),
        name: "Local",
        baseURL: `http://127.0.0.1:${port}/v1`,
        keyRef: "ref",
        models: [{ id: MODEL, name: "GPT-6.2 Sol" }],
      },
    });
    yield* Effect.forkScoped(
      Stream.runForEach(session.events, (event) =>
        Effect.gen(function* () {
          events.push(event);
          if (event.type === "request")
            yield* session
              .respond(event.request.id, { kind: "approval", decision: "allow", scope: "once" })
              .pipe(Effect.ignore);
        }),
      ),
    );
    yield* session.send({ text: "start a helper" });
    const finished = () => {
      const text = events
        .flatMap((e) =>
          e.type === "chunk" && e.chunk.type === "text-delta" ? [e.chunk.delta] : [],
        )
        .join("");
      return text.includes("LEAD-DONE") && events.at(-1)?.type !== "chunk";
    };
    for (let waited = 0; waited < 40_000 && !finished(); waited += 100)
      yield* Effect.sleep("100 millis");
    expect(finished(), JSON.stringify(events).slice(-4000)).toBe(true);
    // The helper's plain command ran unasked, as the lead's would, and its push asked once.
    expect(existsSync(made) && readFileSync(made, "utf8")).toBe("x\n");
    const asked = events.flatMap((event) => (event.type === "request" ? [event.request] : []));
    expect(asked).toHaveLength(1);
    expect(JSON.stringify(asked[0])).toContain("git push origin HEAD");
    return events;
  }).pipe(Effect.scoped);

/** The helper outlived the turn that started it, and its result opened one of the agent's own. */
const reportsBack = (events: ReadonlyArray<AgentEvent>) => {
  const starts = events.flatMap((event) =>
    event.type === "chunk" && event.chunk.type === "start"
      ? [event.chunk.messageMetadata?.initiator]
      : [],
  );
  expect(starts).toEqual([undefined, "agent"]);
  expect(events.filter((event) => event.type === "turnEnd")).toHaveLength(2);
  const tasks = events.flatMap((event) =>
    event.type === "backgroundTasks" ? [event.tasks.map((task) => task.description)] : [],
  );
  expect(tasks).toEqual([["kid"], []]);
};

const opening = (
  cwd: string,
  model: { agent: "codex" | "grok" | "opencode"; profileId?: ProfileId },
) =>
  ({
    threadId: ThreadId.make("cli-helpers"),
    cwd,
    model: { ...model, model: MODEL },
    permissionMode: "bypassPermissions",
    outwardGate: "all",
  }) as const satisfies Parameters<AgentHost["open"]>[0];

const OPENCODE = {
  spawn: ["subagent", { description: "kid", prompt: "go", agent: "general" }],
  shell: "shell",
  isHelper: (body: string) => body.includes("You are a subagent"),
  reported: "state=",
} as const;
const GROK = {
  spawn: [
    "spawn_subagent",
    { description: "kid", prompt: "KID-WORK", subagent_type: "general-purpose" },
  ],
  shell: "run_terminal_command",
  isHelper: (body: string) => !body.includes("start a helper"),
  reported: "background subagent completed",
} as const;

const codex = process.env["GRAM_CODEX_CLI"];
const openCode = process.env["GRAM_OPENCODE_CLI"];
const grok = process.env["GRAM_GROK_CLI"];

describe.skipIf(codex === undefined)("Codex's helper agents (GRAM_CODEX_CLI)", () => {
  it.live(
    "run as the thread does and ask through it",
    () =>
      run(codexScript(), ({ root, cwd, profile }) =>
        Effect.gen(function* () {
          const home = join(root, "home");
          mkdirSync(join(home, "rules"), { recursive: true });
          const rules = join(home, "rules", "gate.rules");
          const context = yield* Layer.build(
            CodexHostLive({
              servers: {
                binaryPath: codex!,
                gatewayHome: () => Effect.succeed(home),
                gateRules: {
                  install: () =>
                    Effect.sync(() =>
                      writeFileSync(
                        rules,
                        'prefix_rule(pattern=["git", "push"], decision="prompt")\n',
                      ),
                    ),
                  remove: Effect.sync(() => rmSync(rules, { force: true })),
                },
              },
            }).pipe(
              Layer.provide(
                Layer.succeed(GatewayKeyProvider)({
                  credentials: () =>
                    Effect.succeed({ profile, key: Redacted.make("gram-dummy-not-a-key") }),
                }),
              ),
            ),
          );
          const host = yield* Effect.provide(CodexHost, context);
          return yield* host.open(opening(cwd, { agent: "codex", profileId: profile.id }));
        }),
      ),
    90_000,
  );
});

describe.skipIf(openCode === undefined)("OpenCode's helper agents (GRAM_OPENCODE_CLI)", () => {
  it.live(
    "run as the thread does, ask through it, and open a turn with their result",
    () =>
      Effect.gen(function* () {
        let n = 0;
        const events = yield* run(chatScript(OPENCODE), ({ root, cwd, profile }) =>
          Effect.gen(function* () {
            // Its user's own server is on no list of the thread's, so it is turned off, not refused.
            const config = join(root, ".config", "opencode");
            mkdirSync(config, { recursive: true });
            const docs = { type: "local", command: ["false"], enabled: true };
            writeFileSync(join(config, "opencode.json"), JSON.stringify({ mcp: { docs } }));
            const host = yield* makeOpenCodeHost({
              binary: Effect.succeed(openCode!),
              env: Effect.succeed({ PATH: process.env["PATH"], HOME: root }),
              credentials: () =>
                Effect.succeed({ profile, key: Redacted.make("gram-dummy-not-a-key") }),
              start: startOpenCodeServer,
              newMessageId: () => `m${++n}` as MessageId,
            });
            return yield* host.open({
              ...opening(cwd, { agent: "opencode", profileId: profile.id }),
              mcpAllowlist: [],
            });
          }),
        );
        reportsBack(events);
      }),
    90_000,
  );
});

describe.skipIf(grok === undefined)("Grok Build's helper agents (GRAM_GROK_CLI)", () => {
  it.live(
    "run as the thread does, ask through it, and open a turn with their result",
    () =>
      Effect.gen(function* () {
        let n = 0;
        const events = yield* run(chatScript(GROK), ({ root, cwd, profile }) =>
          Effect.gen(function* () {
            const url = profile.baseURL.replace(/\/v1$/, "");
            mkdirSync(join(root, ".grok"));
            writeFileSync(join(root, ".grok", "config.toml"), "[cli]\nauto_update = false\n");
            const host = yield* makeGrokHost({
              binary: Effect.succeed(grok!),
              env: Effect.succeed({
                PATH: process.env["PATH"],
                HOME: root,
                GROK_HOME: join(root, ".grok"),
                GROK_AUTH_PROVIDER_COMMAND: "printf fixture",
                GROK_CLI_CHAT_PROXY_BASE_URL: `${url}/grok/v1`,
                GROK_XAI_API_BASE_URL: `${url}/xai/v1`,
                GROK_MANAGED_MCPS_ENABLED: "0",
              }),
              start: startAcpAgent,
              newMessageId: () => `m${++n}` as MessageId,
            });
            return yield* host.open(opening(cwd, { agent: "grok" }));
          }),
        );
        reportsBack(events);
      }),
    90_000,
  );
});
