import { MessageId, ThreadId, type AgentEvent } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Stream from "effect/Stream";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";

import type { OpenSessionOptions } from "../host.ts";
import { INITIALIZE_PARAMS, SESSION_INITIALIZE_PARAMS, type AcpAgentSpec } from "./agent.ts";
import type { AcpConnection, AcpHandlers, StartAcpAgent } from "./connection.ts";
import { commandsOf } from "./content.ts";
import { type Json, text } from "./json.ts";
import { makeAcpMapper } from "./mapper.ts";
import { connectAcp, OVERSIZED_FRAME } from "./connection.ts";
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

/**
 * A stand-in ACP agent that advertises `initialized`, sends `onOpen` while it opens or reopens the
 * session and `updates` on each prompt. `end` ends its process for `reason`, failing what waits on
 * it, as the transport does.
 */
const fakeAgent = (
  updates: ReadonlyArray<Json>,
  initialized: Json = {},
  onOpen: ReadonlyArray<Json> = [],
) => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let handlers: AcpHandlers | undefined;
  let finish: ((reason: string) => void) | undefined;
  const waiting = new Set<(error: Error) => void>();
  const ended = new Promise<string>((resolve) => {
    finish = (reason) => {
      for (const fail of waiting) fail(new Error(reason));
      resolve(reason);
    };
  });
  const send = (update: Json) =>
    handlers!.notification("session/update", { sessionId: SESSION, update });
  const start = (input: StartAcpAgent): AcpConnection => {
    handlers = input.handlers;
    return {
      request: async (method, params) => {
        calls.push({ method, params });
        if (method === "initialize") return initialized;
        if (method === "session/new" || method === "session/resume" || method === "session/load") {
          for (const update of onOpen) send(update);
          return { sessionId: SESSION };
        }
        if (method === "session/prompt") {
          for (const update of updates) send(update);
          if (updates.some((update) => update["sessionUpdate"] === "_hang"))
            return new Promise((_resolve, reject) => waiting.add(reject));
          return { stopReason: "end_turn" };
        }
        return {};
      },
      notify: () => {},
      ended,
      pid: 1,
      stop: async () => {},
    };
  };
  return { calls, start, end: (reason: string) => finish?.(reason) };
};

const openSession = (agent: ReturnType<typeof fakeAgent>, open: Partial<OpenSessionOptions> = {}) =>
  openAcpSession(
    {
      binary: Effect.succeed("agent"),
      env: Effect.succeed({}),
      start: agent.start,
      newMessageId: () => MessageId.make("m1"),
    },
    SPEC,
    { threadId: ThreadId.make("t"), cwd: "/work", permissionMode: "default", ...open },
  );

const runTurn = (agent: ReturnType<typeof fakeAgent>, open: Partial<OpenSessionOptions> = {}) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const events: Array<AgentEvent> = [];
        const session = yield* openSession(agent, open);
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

/** Everything the session emits until its stream ends; fails if it doesn't end in two seconds. */
const untilEnded = (agent: ReturnType<typeof fakeAgent>, during: (send: () => void) => void) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const session = yield* openSession(agent);
        const collected = yield* Stream.runCollect(session.events).pipe(Effect.forkScoped);
        const run = yield* FiberSet.makeRuntime();
        during(() => run(session.send({ text: "go" })));
        return yield* Fiber.join(collected).pipe(Effect.timeout("2 seconds"));
      }),
    ),
  );

const without = (events: ReadonlyArray<AgentEvent>) =>
  events.filter((event) => event.type !== "chunk" && event.type !== "identity");

describe("ACP session: an agent that ends", () => {
  it("ends the session when the agent is stopped while idle, saying why", async () => {
    const agent = fakeAgent([]);
    const events = await untilEnded(agent, () => agent.end(OVERSIZED_FRAME));
    expect(without(events)).toEqual([
      { type: "notice", level: "error", message: OVERSIZED_FRAME },
      { type: "ended", reason: OVERSIZED_FRAME },
    ]);
  });

  it("ends the session, with no turn end of its own, when the agent is stopped mid-turn", async () => {
    const agent = fakeAgent([{ sessionUpdate: "_hang" }]);
    const events = await untilEnded(agent, (send) => {
      send();
      setTimeout(() => agent.end(OVERSIZED_FRAME), 20);
    });
    expect(without(events)).toEqual([
      { type: "status", status: "running" },
      { type: "notice", level: "error", message: OVERSIZED_FRAME },
      { type: "ended", reason: OVERSIZED_FRAME },
    ]);
  });

  it("ends the session as plainly when the agent's process exits mid-turn", async () => {
    const agent = fakeAgent([{ sessionUpdate: "_hang" }]);
    const events = await untilEnded(agent, (send) => {
      send();
      setTimeout(() => agent.end("The agent exited (code 0)"), 20);
    });
    expect(without(events)).toEqual([
      { type: "status", status: "running" },
      { type: "ended", reason: "The agent exited (code 0)" },
    ]);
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

/** A stand-in agent process over the real transport, which replays `replay` when it loads. */
/**
 * A stand-in agent process over the real transport: it replays `replay` when it loads, and with
 * `holdPrompt` sends `duringPrompt` and keeps the prompt open; `exit` ends it with `code`.
 */
const replayingChild = (
  replay: string,
  { holdPrompt = false, duringPrompt = [] as ReadonlyArray<Json> } = {},
) => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: 1,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill: (signal?: NodeJS.Signals) => {
      child.signalCode = signal ?? "SIGTERM";
      queueMicrotask(() => child.emit("exit", null, child.signalCode));
      return true;
    },
  });
  let buffered = "";
  child.stdin.setEncoding("utf8");
  child.stdin.on("data", (data: string) => {
    buffered += data;
    for (let at = buffered.indexOf("\n"); at >= 0; at = buffered.indexOf("\n")) {
      const message = JSON.parse(buffered.slice(0, at)) as Record<string, unknown>;
      buffered = buffered.slice(at + 1);
      const answer = (result: unknown) =>
        child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message["id"], result })}\n`);
      if (message["method"] === "session/load") {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: SESSION,
              update: { sessionUpdate: "tool_call_update", toolCallId: "t", rawOutput: replay },
            },
          })}\n`,
        );
        answer({});
      } else if (message["method"] === "session/prompt") {
        for (const update of duringPrompt)
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SESSION, update } })}\n`,
          );
        if (!holdPrompt) answer({ stopReason: "end_turn" });
      } else if (message["method"] === "session/new") answer({ sessionId: SESSION });
      else if (message["id"] !== undefined) answer({});
    }
  });
  const exit = (code: number) => {
    child.exitCode = code;
    child.emit("exit", code, null);
  };
  return Object.assign(child, { exit });
};

const overConnection = (child: ReturnType<typeof replayingChild>) => ({
  ...fakeAgent([]),
  start: (input: StartAcpAgent) => connectAcp(child as unknown as ChildProcess, input.handlers),
});

const TOOL = { sessionUpdate: "tool_call", toolCallId: "call-1", title: "Bash" };

const toolEnds = (events: ReadonlyArray<AgentEvent>) =>
  events.flatMap((event) =>
    event.type === "chunk" && event.chunk.type === "tool-output-error" ? [event.chunk] : [],
  );

describe("ACP session: what the agent leaves open when its process ends", () => {
  it("fails the call under way and finishes its message before the session's end, with no turn end", async () => {
    const agent = fakeAgent([TOOL, { sessionUpdate: "_hang" }]);
    const events = await untilEnded(agent, (send) => {
      send();
      setTimeout(() => agent.end("The agent exited (code 1)"), 20);
    });
    const ended = events.findIndex((event) => event.type === "ended");
    const failed = events.findIndex(
      (event) => event.type === "chunk" && event.chunk.type === "tool-output-error",
    );
    const finished = events.findIndex(
      (event) => event.type === "chunk" && event.chunk.type === "finish",
    );
    expect(toolEnds(events)).toEqual([
      expect.objectContaining({
        toolCallId: "call-1",
        errorText: "The turn ended before the tool finished",
      }),
    ]);
    expect(failed).toBeGreaterThan(-1);
    expect(finished).toBeGreaterThan(failed);
    expect(ended).toBeGreaterThan(finished);
    expect(events.some((event) => event.type === "turnEnd")).toBe(false);
  });

  it("hears of the end before the prompt fails, over the real transport", async () => {
    const child = replayingChild("", { holdPrompt: true, duringPrompt: [TOOL] });
    const events = await untilEnded(overConnection(child), (send) => {
      send();
      setTimeout(() => child.exit(1), 20);
    });
    expect(without(events).map((event) => event.type)).toEqual(["status", "ended"]);
    expect(toolEnds(events)).toHaveLength(1);
  });

  it("says a clean exit between turns was one, and no other exit", async () => {
    const idle = replayingChild("");
    const rested = await untilEnded(overConnection(idle), () => idle.exit(0));
    expect(without(rested)).toEqual([
      { type: "ended", reason: "The agent exited (code 0)", clean: true },
    ]);
    const failing = replayingChild("");
    const failed = await untilEnded(overConnection(failing), () => failing.exit(1));
    expect(without(failed)).toEqual([{ type: "ended", reason: "The agent exited (code 1)" }]);
    const busy = replayingChild("", { holdPrompt: true });
    const midTurn = await untilEnded(overConnection(busy), (send) => {
      send();
      setTimeout(() => busy.exit(0), 20);
    });
    expect(without(midTurn).at(-1)).toEqual({ type: "ended", reason: "The agent exited (code 0)" });
  });
});

describe("ACP session: a saved session with a large replay", () => {
  it("reopens a session whose replay carries a message far past the old 8 Mi limit", async () => {
    const child = replayingChild("x".repeat(16 * 1024 * 1024));
    const events = await runTurn(overConnection(child), { resumeId: SESSION });
    expect(events.filter((event) => event.type === "turnEnd")).toEqual([
      { type: "turnEnd", reason: "completed" },
    ]);
  });
});
