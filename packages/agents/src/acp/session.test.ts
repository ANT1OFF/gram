import {
  MessageId,
  ThreadId,
  type AgentEvent,
  type PermissionMode,
  type RequestAnswer,
} from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { AgentSession, OpenSessionOptions } from "../host.ts";
import { INITIALIZE_PARAMS, SESSION_INITIALIZE_PARAMS, type AcpAgentSpec } from "./agent.ts";
import type { AcpConnection, AcpError, AcpHandlers, StartAcpAgent } from "./connection.ts";
import { commandsOf } from "./content.ts";
import { type Json, record, text } from "./json.ts";
import { makeAcpMapper } from "./mapper.ts";
import { answerItself } from "./permissions.ts";
import { followsAgentMode, openAcpSession } from "./session.ts";

const SESSION = "parent";
const CWD = tmpdir();

const AGENT_MODES: Readonly<Record<string, PermissionMode>> = {
  default: "default",
  edits: "acceptEdits",
  auto: "auto",
  plan: "plan",
};

/** The agent's mode Gram puts it in: Bypass and Don't ask run in its `default`, as Antigravity's. */
const agentModeFor = (mode: PermissionMode) =>
  mode === "plan"
    ? "plan"
    : mode === "acceptEdits"
      ? "edits"
      : mode === "auto"
        ? "auto"
        : "default";

/** A plain ACP agent as the harness drives one, with Gram answering requests by `answerItself`. */
const SPEC: AcpAgentSpec = {
  kind: "antigravity",
  name: "Test agent",
  capabilities: {
    fork: false,
    rewind: "none",
    steer: false,
    planMode: true,
    approvalScopes: ["once"],
    userQuestions: true,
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
      sessionId,
      newMessageId,
      toolOf: (update) => ({ name: text(update["title"]) ?? "tool", input: {} }),
      outputOf: () => "",
      refusal: "Declined.",
      log,
    }),
  autoAnswer: (mode, gate, call, roots) =>
    answerItself(mode, gate, call, roots, {
      appTool: false,
      command: text(record(call["rawInput"])["command"]),
    }),
  sessionParams: () => ({}),
  instructionsMeta: (instructions) => ({ _meta: { rules: instructions } }),
  modeOf: (modeId, current) => (agentModeFor(current) === modeId ? undefined : AGENT_MODES[modeId]),
  transcriptToolName: () => "tool",
  setUp: ({ connection, sessionId }) =>
    Effect.succeed({
      model: "model-a",
      setMode: async (next) => {
        await connection.request("session/set_mode", { sessionId, modeId: agentModeFor(next) });
      },
      setModel: () => Effect.void,
    }),
};

/** What the agent does during a turn, through Gram's handlers. */
type Script = (agent: {
  readonly update: (update: Json, sessionId?: string) => void;
  readonly ask: (method: string, params: Json) => Promise<unknown>;
}) => Promise<void>;

/** A stand-in ACP agent that advertises `initialized` and runs `script` on each prompt. */
const fakeAgent = (script: Script, initialized: Json = {}) => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const answers: Array<{ method: string; result: unknown }> = [];
  let handlers: AcpHandlers | undefined;
  const start = (input: StartAcpAgent): AcpConnection => {
    handlers = input.handlers;
    return {
      request: async (method, params) => {
        calls.push({ method, params });
        switch (method) {
          case "initialize":
            return initialized;
          case "session/new":
            return { sessionId: SESSION };
          case "session/prompt": {
            await script({
              update: (update, sessionId = SESSION) =>
                handlers!.notification("session/update", { sessionId, update }),
              ask: async (asked, body) => {
                try {
                  const result = await handlers!.request(asked, body);
                  answers.push({ method: asked, result });
                  return result;
                } catch (error) {
                  answers.push({ method: asked, result: error });
                  return error;
                }
              },
            });
            return { stopReason: "end_turn" };
          }
          default:
            return {};
        }
      },
      notify: (method, params) => {
        calls.push({ method, params });
      },
      ended: new Promise(() => {}),
      pid: 1,
      stop: async () => {},
    };
  };
  return { calls, answers, start };
};

/** Gram's side: answers a card the way `respond` says, or leaves it for the interrupt. */
type Respond = (
  event: Extract<AgentEvent, { type: "request" }>,
  session: AgentSession,
) => Effect.Effect<void, unknown>;

const runTurn = (
  agent: ReturnType<typeof fakeAgent>,
  open: Partial<OpenSessionOptions> = {},
  respond?: Respond,
) =>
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
          { threadId: ThreadId.make("t"), cwd: CWD, permissionMode: "default", ...open },
        );
        const turnEnded = yield* Deferred.make<void>();
        const fiber = yield* Stream.runForEach(session.events, (event) =>
          Effect.gen(function* () {
            events.push(event);
            if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
            if (event.type === "request" && respond !== undefined) yield* respond(event, session);
          }),
        ).pipe(Effect.forkScoped);
        yield* session.send({ text: "go" });
        yield* Deferred.await(turnEnded);
        yield* Fiber.interrupt(fiber);
        return events;
      }),
    ),
  );

const of = <T extends AgentEvent["type"]>(events: ReadonlyArray<AgentEvent>, type: T) =>
  events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type);

const modelOptions = (model: string) => [
  { id: "model", category: "model", type: "select", currentValue: model, options: [] },
];

const FORM = {
  sessionId: SESSION,
  mode: "form",
  message: "How should I refactor this?",
  requestedSchema: {
    type: "object",
    properties: {
      strategy: { type: "string", title: "Strategy", enum: ["conservative", "aggressive"] },
      runTests: { type: "boolean", title: "Run the tests" },
      retries: { type: "integer", title: "Retries" },
      notes: { type: "string", title: "Notes" },
    },
    required: ["strategy", "runTests", "retries"],
  },
};

const ALLOW: RequestAnswer = { kind: "approval", decision: "allow", scope: "once" };

const permissionFor = (sessionId: string, call: Json) => ({
  sessionId,
  toolCall: call,
  options: [
    { optionId: "allow", kind: "allow_once" },
    { optionId: "reject", kind: "reject_once" },
  ],
});

const editIn = (path: string) => ({
  toolCallId: "edit-1",
  title: "Edit",
  kind: "edit",
  rawInput: { file_path: path },
  locations: [{ path }],
});

describe("ACP session: what it advertises and sends", () => {
  it("advertises plans, form elicitation, subagents, notices and compaction to a session only", () => {
    const capabilities = SESSION_INITIALIZE_PARAMS.clientCapabilities;
    expect(capabilities).toMatchObject({
      plan: {},
      elicitation: { form: {} },
      subagents: {},
      session: { notices: {}, compaction: {} },
      terminal: false,
      fs: { readTextFile: false, writeTextFile: false },
    });
    expect(capabilities.elicitation).not.toHaveProperty("url");
    expect(INITIALIZE_PARAMS.clientCapabilities).toEqual({
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    });
  });

  it("appends instructions as ACP's client system prompt where advertised, else the agent's own way", async () => {
    const standard = fakeAgent(async () => {}, {
      agentCapabilities: { sessionCapabilities: { systemPrompt: {} } },
    });
    await runTurn(standard, { instructions: "  You are a worker.  " });
    const opened = standard.calls.find((call) => call.method === "session/new")?.params;
    expect(opened).toMatchObject({
      systemPrompt: { mode: "append", content: [{ type: "text", text: "You are a worker." }] },
    });
    expect(opened).not.toHaveProperty("_meta");

    const own = fakeAgent(async () => {});
    await runTurn(own, { instructions: "You are a worker." });
    const legacy = own.calls.find((call) => call.method === "session/new")?.params;
    expect(legacy).toMatchObject({ _meta: { rules: "You are a worker." } });
    expect(legacy).not.toHaveProperty("systemPrompt");
  });
});

describe("ACP session: an elicitation is a question, never an approval", () => {
  for (const mode of ["default", "bypassPermissions", "dontAsk", "auto", "acceptEdits"] as const)
    it(`asks the person in ${mode}, and Gram never answers it itself`, async () => {
      const agent = fakeAgent(async ({ ask }) => {
        await ask("elicitation/create", FORM);
      });
      const refused: Array<unknown> = [];
      const events = await runTurn(agent, { permissionMode: mode }, (event, session) =>
        Effect.gen(function* () {
          const answered = yield* Effect.exit(session.respond(event.request.id, ALLOW));
          refused.push(Exit.isFailure(answered));
          yield* session.respond(event.request.id, {
            kind: "question",
            answers: Object.fromEntries(
              event.request.kind === "question"
                ? event.request.questions.map((q) => [
                    q.question,
                    q.header === "Strategy"
                      ? ["aggressive"]
                      : q.header === "Run the tests"
                        ? ["Yes"]
                        : q.header === "Retries"
                          ? ["3"]
                          : ["Leave blank"],
                  ])
                : [],
            ),
          });
        }),
      );
      const [request] = of(events, "request");
      expect(request?.request.kind).toBe("question");
      expect(events).toContainEqual({ type: "status", status: "awaitingInput" });
      expect(refused).toEqual([true]);
      expect(agent.answers).toEqual([
        {
          method: "elicitation/create",
          result: {
            action: "accept",
            content: { strategy: "aggressive", runTests: true, retries: 3 },
          },
        },
      ]);
    });

  it("keeps the card up while an answer doesn't fit the form, and withdraws it on interrupt", async () => {
    const agent = fakeAgent(async ({ ask }) => {
      await ask("elicitation/create", FORM);
    });
    const problems: Array<string> = [];
    await runTurn(agent, {}, (event, session) =>
      Effect.gen(function* () {
        const answers =
          event.request.kind === "question"
            ? Object.fromEntries(event.request.questions.map((q) => [q.question, ["many"]]))
            : {};
        const wrong = yield* Effect.exit(
          session.respond(event.request.id, { kind: "question", answers }),
        );
        if (Exit.isFailure(wrong)) problems.push("refused");
        yield* session.interrupt;
      }),
    );
    expect(problems).toEqual(["refused"]);
    expect(agent.answers).toEqual([{ method: "elicitation/create", result: { action: "cancel" } }]);
  });

  it("refuses a URL elicitation, a form for another session and one it can't draw, without a card", async () => {
    const agent = fakeAgent(async ({ ask }) => {
      await ask("elicitation/create", {
        sessionId: SESSION,
        mode: "url",
        elicitationId: "e1",
        url: "https://example.com/connect",
        message: "Connect",
      });
      await ask("elicitation/create", { ...FORM, sessionId: "someone-else" });
      await ask("elicitation/create", {
        ...FORM,
        requestedSchema: { type: "object", properties: { f: { type: "_custom" } } },
      });
      await ask("elicitation/create", {
        requestId: 4,
        mode: "form",
        message: "x",
        requestedSchema: {},
      });
    });
    const events = await runTurn(agent);
    expect(of(events, "request")).toEqual([]);
    expect(agent.answers.map((each) => (each.result as AcpError).code)).toEqual([
      -32602, -32602, -32602, -32602,
    ]);
    expect(of(events, "turnEnd")).toEqual([{ type: "turnEnd", reason: "completed" }]);
  });
});

describe("ACP session: subagents", () => {
  it("lists a working child as a background task, and drops a malformed announcement", async () => {
    const agent = fakeAgent(async ({ update }) => {
      update({ sessionUpdate: "subagent_update", sessionId: "child", title: "Investigator" });
      update({ sessionUpdate: "subagent_update", sessionId: "child", state: { state: "running" } });
      update({ sessionUpdate: "subagent_update" });
      update(
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "x" } },
        "child",
      );
      update({ sessionUpdate: "subagent_update", sessionId: "child", state: { state: "idle" } });
    });
    const events = await runTurn(agent);
    const lists = of(events, "backgroundTasks").map((event) => event.tasks);
    expect(lists).toHaveLength(2);
    expect(lists[0]).toMatchObject([
      { taskId: "child", kind: "subagent", description: "Investigator" },
    ]);
    expect(lists[1]).toEqual([]);
    expect(of(events, "chunk").some((event) => JSON.stringify(event).includes('"x"'))).toBe(false);
  });

  it("answers a child's call as its own only where the child works in the thread's folders", async () => {
    const inside = join(CWD, "a.ts");
    const agent = fakeAgent(async ({ update, ask }) => {
      update({ sessionUpdate: "subagent_update", sessionId: "same", title: "Helper" });
      update({ sessionUpdate: "subagent_update", sessionId: "away", cwd: "/elsewhere" });
      await ask("session/request_permission", permissionFor("same", editIn(inside)));
      await ask("session/request_permission", permissionFor("away", editIn(inside)));
      await ask("session/request_permission", permissionFor("never-announced", editIn(inside)));
      await ask("session/request_permission", permissionFor(SESSION, editIn(inside)));
    });
    const events = await runTurn(agent, { permissionMode: "acceptEdits" }, (event, session) =>
      session.respond(event.request.id, { kind: "approval", decision: "deny", scope: "once" }),
    );
    const cards = of(events, "request").map((event) => event.request);
    expect(cards).toHaveLength(2);
    expect(cards.every((card) => card.kind === "approval" && card.toolUseId === undefined)).toBe(
      true,
    );
    expect(agent.answers.map((each) => record(record(each.result)["outcome"])["optionId"])).toEqual(
      ["allow", "reject", "reject", "allow"],
    );
  });
});

describe("ACP session: the agent's own mode and model", () => {
  it("follows the agent into a stricter mode, and keeps Gram's over a looser one", async () => {
    const inside = join(CWD, "a.ts");
    const agent = fakeAgent(async ({ update, ask }) => {
      update({ sessionUpdate: "current_mode_update", currentModeId: "auto" });
      await ask("session/request_permission", permissionFor(SESSION, editIn(inside)));
      update({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
      await ask("session/request_permission", permissionFor(SESSION, editIn(inside)));
      update({ sessionUpdate: "current_mode_update" });
    });
    const events = await runTurn(agent, { permissionMode: "acceptEdits" }, (event, session) =>
      session.respond(event.request.id, { kind: "approval", decision: "deny", scope: "once" }),
    );
    expect(of(events, "mode")).toEqual([{ type: "mode", mode: "plan" }]);
    expect(agent.answers.map((each) => record(record(each.result)["outcome"])["optionId"])).toEqual(
      ["allow", "reject"],
    );
  });

  it("ignores its echo of the mode Gram put it in", async () => {
    const agent = fakeAgent(async ({ update }) => {
      update({ sessionUpdate: "current_mode_update", currentModeId: "default" });
    });
    const events = await runTurn(agent, { permissionMode: "bypassPermissions" });
    expect(of(events, "mode")).toEqual([]);
  });

  it("reports a model the agent moved to itself, once", async () => {
    const agent = fakeAgent(async ({ update }) => {
      update({ sessionUpdate: "config_option_update", configOptions: modelOptions("model-a") });
      update({ sessionUpdate: "config_option_update", configOptions: modelOptions("model-b") });
      update({ sessionUpdate: "config_option_update", configOptions: modelOptions("model-b") });
      update({ sessionUpdate: "config_option_update", configOptions: "broken" });
    });
    const events = await runTurn(agent);
    expect(of(events, "model")).toEqual([{ type: "model", model: "model-b" }]);
  });

  it("moves only as far as the server lets a session's report move a thread", () => {
    expect(followsAgentMode("bypassPermissions", "default")).toBe(true);
    expect(followsAgentMode("plan", "default")).toBe(true);
    expect(followsAgentMode("default", "acceptEdits")).toBe(false);
    expect(followsAgentMode("plan", "acceptEdits")).toBe(false);
    expect(followsAgentMode("acceptEdits", "auto")).toBe(false);
  });
});

describe("ACP session: an agent that sends none of it", () => {
  it("runs a turn as before when the agent advertises nothing and sends junk", async () => {
    const agent = fakeAgent(async ({ update }) => {
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } });
      update({ sessionUpdate: "plan", entries: 3 });
      update({ sessionUpdate: "subagent_update", sessionId: 5 });
      update({ sessionUpdate: "current_mode_update", currentModeId: 7 });
      update({ sessionUpdate: "_vendor/thing", x: 1 });
      update({ sessionUpdate: "notice" });
    });
    const events = await runTurn(agent);
    expect(events.filter((event) => event.type !== "chunk" && event.type !== "identity")).toEqual([
      { type: "status", status: "running" },
      { type: "turnEnd", reason: "completed" },
    ]);
  });
});
