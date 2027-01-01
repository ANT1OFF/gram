import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { type AgentEvent, MessageId, ThreadId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

import {
  type AcpConnection,
  AcpError,
  type AcpHandlers,
  type StartAcpAgent,
} from "../acp/connection.ts";
import type { Json } from "../acp/json.ts";
import {
  OWNED_HOOKS_FILE,
  OWNED_SERVERS_FILE,
  ownedHooksText,
  ownedServersText,
} from "../antigravity/own-config.ts";
import { makeAntigravityHost } from "../antigravity/session.ts";

export const APP = "gram0a1b2c3d";

export const command = (line: string): Json => ({
  kind: "execute",
  name: "run_command",
  rawInput: { CommandLine: line },
});

export const SESSION_NEW = {
  sessionId: "new-session",
  models: {
    availableModels: [
      { modelId: "gemini-4-neon-high" },
      { modelId: "gemini-4-neon-low" },
      ...["high", "xhigh", "medium", "low"].map((level) => ({ modelId: `gemini-helium-${level}` })),
      { modelId: "gemini-4-carbon-high" },
      { modelId: "gemini-3.8-flash-medium" },
      { modelId: "gpt-oss-120b-medium" },
    ],
    currentModelId: "gemini-4-neon-high",
  },
  configOptions: [
    {
      id: "model",
      currentValue: "gemini-4-neon",
      options: [
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        { value: "gemini-helium", name: "Gemini Helium" },
        { value: "gemini-4-carbon", name: "Gemini Carbon" },
        { value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
        { value: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
      ],
    },
    { id: "thought_level", currentValue: "high", options: [{ value: "low" }, { value: "high" }] },
  ],
  _meta: { antigravity: { tier: { name: "Google AI Pro", id: "g1-pro-tier" } } },
};

/** An MCP call as agy 1.6.0 asks about it. */
export const connectorCall = (server: string, tool: string, input: unknown): Json => ({
  toolCallId: "mcp",
  name: "call_mcp_tool",
  kind: "execute",
  title: `MCP Tool ${tool}`,
  rawInput: { ServerName: server, ToolName: tool, Arguments: input },
});

/** A stand-in `agy acp`: records what Gram sends and answers like the CLI does. */
export const fakeAgent = (
  options: {
    signedOut?: boolean;
    promptFails?: AcpError;
    chunks?: string[];
    progressTool?: boolean;
    rejectModel?: string;
    promptResult?: Json;
    asksAbout?: Json;
    newResult?: Json;
    resumeResult?: Json;
    loadResult?: Json;
    capabilities?: Json;
    version?: string;
  } = {},
) => {
  const started: Array<StartAcpAgent> = [];
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let handlers: AcpHandlers | undefined;
  let authenticated = false;
  const start = (input: StartAcpAgent): AcpConnection => {
    started.push(input);
    handlers = input.handlers;
    return {
      request: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        if (method === "authenticate") authenticated = true;
        if (options.signedOut === true && !authenticated && method.startsWith("session/"))
          throw new Error("error getting token source: You are not logged into Antigravity.");
        switch (method) {
          case "initialize":
            return {
              agentInfo: { name: "Antigravity ACP Server", version: options.version ?? "1.6.0" },
              agentCapabilities: options.capabilities ?? { sessionCapabilities: { resume: {} } },
            };
          case "session/new":
            return options.newResult ?? SESSION_NEW;
          case "session/fork":
            return { ...SESSION_NEW, sessionId: "forked-session" };
          case "session/resume":
            return options.resumeResult ?? SESSION_NEW;
          case "session/load":
            return options.loadResult ?? SESSION_NEW;
          case "session/set_config_option":
            if (options.rejectModel && options.rejectModel === params["value"])
              throw new AcpError(-32603, "model unavailable");
            return {};
          case "session/prompt": {
            if (options.promptFails !== undefined) throw options.promptFails;
            const sessionId = params["sessionId"];
            if (options.progressTool)
              for (const update of [
                {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: "Checking the file." },
                },
                { sessionUpdate: "tool_call", toolCallId: "a", ...command("ls") },
                { sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" },
              ])
                handlers!.notification("session/update", { sessionId, update });
            for (const text of options.chunks ?? [])
              handlers!.notification("session/update", {
                sessionId,
                update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
              });
            if (options.promptResult) return options.promptResult;
            handlers!.notification("session/update", {
              sessionId,
              update: { sessionUpdate: "usage_update", used: 9431, size: 1048576 },
            });
            const answer = (await handlers!.request("session/request_permission", {
              sessionId,
              toolCall: options.asksAbout ?? command("curl example.com"),
              options: [
                { optionId: "allow", kind: "allow_once" },
                { optionId: "deny", kind: "reject_once" },
              ],
            })) as Record<string, unknown>;
            calls.push({ method: "answered", params: answer });
            return {
              stopReason: "end_turn",
              usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 50 },
            };
          }
          default:
            return {};
        }
      },
      notify: () => {},
      ended: new Promise(() => {}),
      pid: 1,
      stop: async () => {},
    };
  };
  return { started, calls, start };
};

/** A config folder of Gram's own for Antigravity, as each start leaves one. */
export const ownedGeminiDir = (): string => {
  const dir = join(
    mkdtempSync(join(tmpdir(), "gram-agy-dir-")),
    "antigravity-owned-home",
    ".gemini",
  );
  for (const [name, content] of [
    [OWNED_HOOKS_FILE, ownedHooksText()],
    [OWNED_SERVERS_FILE, ownedServersText()],
  ] as const) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
};

export const GEMINI_DIR = ownedGeminiDir();

export const hostWith = (
  agent: ReturnType<typeof fakeAgent>,
  env: Record<string, string> = {},
  geminiDir: string = GEMINI_DIR,
) =>
  makeAntigravityHost({
    binary: Effect.succeed("agy"),
    env: Effect.succeed(env),
    geminiDir,
    start: agent.start,
    newMessageId: () => MessageId.make("m1"),
  });

export const turn = (
  agent: ReturnType<typeof fakeAgent>,
  {
    env,
    beforeSend,
    ...open
  }: Record<string, unknown> & { env?: Record<string, string>; beforeSend?: () => void } = {},
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const events: Array<AgentEvent> = [];
        const host = yield* hostWith(agent, env);
        const session = yield* host.open({
          threadId: ThreadId.make("t"),
          cwd: "/work",
          permissionMode: "default",
          ...open,
        });
        beforeSend?.();
        const turnEnded = yield* Deferred.make<void>();
        const fiber = yield* Stream.runForEach(session.events, (event) =>
          Effect.gen(function* () {
            events.push(event);
            if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
            if (event.type === "request")
              yield* session.respond(event.request.id, {
                kind: "approval",
                decision: "allow",
                scope: "once",
              });
          }),
        ).pipe(Effect.forkScoped);
        yield* session.send({ text: "go" });
        yield* Deferred.await(turnEnded);
        yield* Fiber.interrupt(fiber);
        return events;
      }),
    ),
  );
