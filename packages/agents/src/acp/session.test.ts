import { MessageId, ThreadId, type AgentEvent } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vitest";

import type { OpenSessionOptions } from "../host.ts";
import { INITIALIZE_PARAMS, SESSION_INITIALIZE_PARAMS, type AcpAgentSpec } from "./agent.ts";
import type { AcpConnection, AcpHandlers, StartAcpAgent } from "./connection.ts";
import { commandsOf } from "./content.ts";
import { type Json, text } from "./json.ts";
import { makeAcpMapper } from "./mapper.ts";
import { openAcpSession } from "./session.ts";

const SESSION = "parent";

/** A plain ACP agent as the harness drives one; Gram answers no request itself. */
const SPEC: AcpAgentSpec = {
  kind: "antigravity",
  name: "Test agent",
  capabilities: {
    fork: false,
    rewind: "none",
    steer: false,
    planMode: true,
    approvalScopes: ["once"],
    userQuestions: false,
    costReporting: false,
    perTurnModel: true,
    reasoningEffort: false,
    listSessions: false,
    subagentStreams: false,
    stopTasks: false,
  },
  args: [],
  signInMessage: "Sign in.",
  signIn: (connection) => connection,
  updateMethods: ["session/update"],
  commandsOf,
  appToolsServer: () => "gram",
  mapper: (sessionId, newMessageId, _server, log) =>
    makeAcpMapper({
      agent: "antigravity",
      agentName: "Test agent",
      sessionId,
      newMessageId,
      toolOf: (update) => ({ name: text(update["title"]) ?? "tool", input: {} }),
      outputOf: () => "",
      refusal: "Declined.",
      log,
    }),
  autoAnswer: () => undefined,
  sessionParams: () => ({}),
  instructionsMeta: (instructions) => ({ _meta: { rules: instructions } }),
  transcriptToolName: () => "tool",
  setUp: () =>
    Effect.succeed({
      model: "model-a",
      setMode: async () => {},
      setModel: () => Effect.void,
    }),
};

/** A stand-in ACP agent that advertises `initialized` and sends `updates` on each prompt. */
const fakeAgent = (updates: ReadonlyArray<Json>, initialized: Json = {}) => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let handlers: AcpHandlers | undefined;
  const start = (input: StartAcpAgent): AcpConnection => {
    handlers = input.handlers;
    return {
      request: async (method, params) => {
        calls.push({ method, params });
        if (method === "initialize") return initialized;
        if (method === "session/new") return { sessionId: SESSION };
        if (method === "session/prompt") {
          for (const update of updates)
            handlers!.notification("session/update", { sessionId: SESSION, update });
          return { stopReason: "end_turn" };
        }
        return {};
      },
      notify: () => {},
      ended: new Promise(() => {}),
      pid: 1,
      stop: async () => {},
    };
  };
  return { calls, start };
};

const runTurn = (agent: ReturnType<typeof fakeAgent>, open: Partial<OpenSessionOptions> = {}) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const events: Array<AgentEvent> = [];
        const session = yield* openAcpSession(
          {
            binary: Effect.succeed("agent"),
            env: Effect.succeed({}),
            start: agent.start,
            newMessageId: () => MessageId.make("m1"),
          },
          SPEC,
          { threadId: ThreadId.make("t"), cwd: "/work", permissionMode: "default", ...open },
        );
        const turnEnded = yield* Deferred.make<void>();
        const fiber = yield* Stream.runForEach(session.events, (event) =>
          Effect.gen(function* () {
            events.push(event);
            if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
          }),
        ).pipe(Effect.forkScoped);
        yield* session.send({ text: "go" });
        yield* Deferred.await(turnEnded);
        yield* Fiber.interrupt(fiber);
        return events;
      }),
    ),
  );

describe("ACP session: what it advertises and sends", () => {
  it("advertises notices to a session, and nothing that asks the person or allows a call", () => {
    expect(SESSION_INITIALIZE_PARAMS.clientCapabilities).toEqual({
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      session: { notices: {} },
    });
    expect(INITIALIZE_PARAMS.clientCapabilities).toEqual({
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    });
  });

  it("starts a thread's session with the session's capabilities", async () => {
    const agent = fakeAgent([]);
    await runTurn(agent);
    expect(agent.calls.find((call) => call.method === "initialize")?.params).toEqual(
      SESSION_INITIALIZE_PARAMS,
    );
  });

  it("appends instructions as ACP's client system prompt where advertised, else the agent's own way", async () => {
    const standard = fakeAgent([], {
      agentCapabilities: { sessionCapabilities: { systemPrompt: {} } },
    });
    await runTurn(standard, { instructions: "  You are a worker.  " });
    const opened = standard.calls.find((call) => call.method === "session/new")?.params;
    expect(opened).toMatchObject({
      systemPrompt: { mode: "append", content: [{ type: "text", text: "You are a worker." }] },
    });
    expect(opened).not.toHaveProperty("_meta");

    for (const advertised of [undefined, null, true, "yes"]) {
      const own = fakeAgent([], {
        agentCapabilities: { sessionCapabilities: { systemPrompt: advertised } },
      });
      await runTurn(own, { instructions: "You are a worker." });
      const legacy = own.calls.find((call) => call.method === "session/new")?.params;
      expect(legacy).toMatchObject({ _meta: { rules: "You are a worker." } });
      expect(legacy).not.toHaveProperty("systemPrompt");
    }

    const none = fakeAgent([], {
      agentCapabilities: { sessionCapabilities: { systemPrompt: {} } },
    });
    await runTurn(none, { instructions: "   " });
    const plain = none.calls.find((call) => call.method === "session/new")?.params;
    expect(plain).not.toHaveProperty("systemPrompt");
    expect(plain).not.toHaveProperty("_meta");
  });
});

describe("ACP session: a reopened session's cost", () => {
  it("counts from the first total the reopened session reports", async () => {
    const agent = fakeAgent([
      { sessionUpdate: "usage_update", used: 1, size: 2, cost: { amount: 0.25, currency: "USD" } },
    ]);
    const events = await runTurn(agent, { resumeId: SESSION });
    expect(events.find((event) => event.type === "usage")).toMatchObject({ costUsd: 0 });
  });
});

describe("ACP session: an agent that sends what Gram doesn't take", () => {
  it("runs a turn as before when the agent sends junk and updates Gram doesn't advertise", async () => {
    const agent = fakeAgent([
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } },
      { sessionUpdate: "plan", entries: 3 },
      { sessionUpdate: "current_mode_update", currentModeId: "auto" },
      { sessionUpdate: "config_option_update", configOptions: [] },
      { sessionUpdate: "subagent_update", sessionId: "child" },
      { sessionUpdate: "compaction_update", compactionId: "c", status: "in_progress" },
      { sessionUpdate: "_vendor/thing", x: 1 },
      { sessionUpdate: "notice" },
    ]);
    const events = await runTurn(agent, { permissionMode: "bypassPermissions" });
    expect(events.filter((event) => event.type !== "chunk" && event.type !== "identity")).toEqual([
      { type: "status", status: "running" },
      { type: "turnEnd", reason: "completed" },
    ]);
  });
});
