import { MessageId, ThreadId, type AgentEvent } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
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
import { AcpError, connectAcp, OVERSIZED_FRAME } from "./connection.ts";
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
  modeIdFor: (mode) => (mode === "plan" ? "plan" : "default"),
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

interface PendingPrompt {
  readonly text: string;
  readonly resolve: (result: Json) => void;
  readonly reject: (error: Error) => void;
}

const steeringSpec = (): AcpAgentSpec => ({
  ...SPEC,
  capabilities: { ...SPEC.capabilities, steer: true, steerInterrupt: true },
  steerByPrompt: true,
  mapper: (sessionId, newMessageId, _server, log) =>
    makeAcpMapper({
      agent: "antigravity",
      agentName: "Test agent",
      sessionId,
      newMessageId,
      toolOf: (update) => ({ name: text(update["title"]) ?? "tool", input: {} }),
      outputOf: (update) => text(update["output"]) ?? "",
      refusal: "Declined.",
      promptUsage: (result) => {
        const usage = result["usage"] as Record<string, number> | undefined;
        if (usage === undefined) return undefined;
        return {
          inputTokens: usage["inputTokens"] ?? 0,
          outputTokens: usage["outputTokens"] ?? 0,
        };
      },
      log,
    }),
});

const steeringAgent = () => {
  const prompts: Array<PendingPrompt> = [];
  const notifies: Array<string> = [];
  const waiters = new Map<number, PromiseWithResolvers<void>>();
  const cancelled = Promise.withResolvers<void>();
  let handlers: AcpHandlers | undefined;
  let onPrompt: ((prompt: PendingPrompt, index: number) => void) | undefined;
  const start = (input: StartAcpAgent): AcpConnection => {
    handlers = input.handlers;
    return {
      request: async (method, params) => {
        if (method === "initialize") return {};
        if (method === "session/new") return { sessionId: SESSION };
        if (method === "session/prompt") {
          const blocks = (params["prompt"] ?? []) as ReadonlyArray<{ readonly text?: string }>;
          const promptText = blocks.map((b) => b.text ?? "").join("\n");
          const deferred = Promise.withResolvers<Json>();
          const entry: PendingPrompt = {
            text: promptText,
            resolve: deferred.resolve,
            reject: deferred.reject,
          };
          const index = prompts.length;
          prompts.push(entry);
          waiters.get(index)?.resolve();
          onPrompt?.(entry, index);
          return deferred.promise;
        }
        return {};
      },
      notify: (method) => {
        notifies.push(method);
        if (method === "session/cancel") cancelled.resolve();
      },
      ended: new Promise(() => {}),
      pid: 1,
      stop: async () => {},
    };
  };
  const emitUpdate = (update: Json) =>
    handlers!.notification("session/update", { sessionId: SESSION, update });
  const askPermission = (toolCallId: string) =>
    handlers!.request("session/request_permission", {
      sessionId: SESSION,
      toolCall: { toolCallId, title: "Bash" },
      options: [{ optionId: "allow", kind: "allow_once" }],
    });
  const promptSent = (index: number): Promise<void> => {
    if (prompts.length > index) return Promise.resolve();
    let waiter = waiters.get(index);
    if (waiter === undefined) {
      waiter = Promise.withResolvers<void>();
      waiters.set(index, waiter);
    }
    return waiter.promise;
  };
  return {
    prompts,
    notifies,
    cancelled: cancelled.promise,
    start,
    emitUpdate,
    askPermission,
    promptSent,
    setOnPrompt: (fn: (prompt: PendingPrompt, index: number) => void) => {
      onPrompt = fn;
    },
  };
};

describe("ACP session: mid-turn prompt-handover steering", () => {
  it("hands the turn over to a steering prompt without ending the turn or tool, and sums usage", async () => {
    const agent = steeringAgent();
    agent.setOnPrompt((_entry, index) => {
      if (index === 0) {
        agent.emitUpdate({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Bash" });
        return;
      }
      if (index === 1) {
        agent.prompts[0]!.resolve({
          stopReason: "end_turn",
          usage: { inputTokens: 100, outputTokens: 20 },
        });
      }
    });
    const events = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const collected: Array<AgentEvent> = [];
          const session = yield* openAcpSession(
            {
              binary: Effect.succeed("agent"),
              env: Effect.succeed({}),
              start: agent.start,
              newMessageId: () => MessageId.make("m1"),
            },
            steeringSpec(),
            { threadId: ThreadId.make("t"), cwd: "/work", permissionMode: "default" },
          );
          const turnEnded = yield* Deferred.make<void>();
          const fiber = yield* Stream.runForEach(session.events, (event) =>
            Effect.gen(function* () {
              collected.push(event);
              if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
            }),
          ).pipe(Effect.forkScoped);

          yield* session.send({ text: "first" });
          yield* Effect.promise(() => agent.promptSent(0));
          expect(agent.prompts).toHaveLength(1);

          yield* session.steer({ text: "steer-one" });
          expect(agent.prompts.map((p) => p.text)).toEqual(["first", "steer-one"]);
          expect(collected.some((e) => e.type === "turnEnd")).toBe(false);

          agent.emitUpdate({
            sessionUpdate: "tool_call_update",
            toolCallId: "t1",
            status: "completed",
            output: "ok",
          });
          agent.emitUpdate({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "steered reply" },
          });
          agent.prompts[1]!.resolve({
            stopReason: "end_turn",
            usage: { inputTokens: 40, outputTokens: 15 },
          });

          yield* Deferred.await(turnEnded);
          yield* Fiber.interrupt(fiber);
          return collected;
        }),
      ),
    );
    expect(events.filter((e) => e.type === "turnEnd")).toEqual([
      { type: "turnEnd", reason: "completed" },
    ]);
    expect(events.find((e) => e.type === "usage")).toMatchObject({
      type: "usage",
      tokens: { inputTokens: 140, outputTokens: 35 },
    });
    expect(
      events.some(
        (e) =>
          e.type === "chunk" &&
          e.chunk.type === "tool-output-available" &&
          e.chunk.toolCallId === "t1",
      ),
    ).toBe(true);
    expect(agent.notifies).not.toContain("session/cancel");
  });

  it("supports chained steers and cancels the active steering prompt on interrupt", async () => {
    const agent = steeringAgent();
    agent.setOnPrompt((_entry, index) => {
      if (index > 0) agent.prompts[index - 1]!.resolve({ stopReason: "end_turn" });
    });
    const events = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const collected: Array<AgentEvent> = [];
          const session = yield* openAcpSession(
            {
              binary: Effect.succeed("agent"),
              env: Effect.succeed({}),
              start: agent.start,
              newMessageId: () => MessageId.make("m1"),
            },
            steeringSpec(),
            { threadId: ThreadId.make("t"), cwd: "/work", permissionMode: "default" },
          );
          const turnEnded = yield* Deferred.make<void>();
          const fiber = yield* Stream.runForEach(session.events, (event) =>
            Effect.gen(function* () {
              collected.push(event);
              if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
            }),
          ).pipe(Effect.forkScoped);

          yield* session.send({ text: "p0" });
          yield* Effect.promise(() => agent.promptSent(0));
          yield* session.steer({ text: "p1" });
          agent.emitUpdate({
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: "taking p1" },
          });
          yield* session.steer({ text: "p2" });
          expect(agent.prompts.map((p) => p.text)).toEqual(["p0", "p1", "p2"]);
          expect(collected.some((e) => e.type === "turnEnd")).toBe(false);

          yield* session.interrupt;
          expect(agent.notifies).toContain("session/cancel");
          agent.prompts[2]!.resolve({ stopReason: "cancelled" });

          yield* Deferred.await(turnEnded);
          yield* Fiber.interrupt(fiber);
          return collected;
        }),
      ),
    );
    expect(events.filter((e) => e.type === "turnEnd")).toEqual([
      { type: "turnEnd", reason: "interrupted" },
    ]);
  });

  it("cancels the active steering prompt and starts a fresh turn on interrupting steer", async () => {
    const agent = steeringAgent();
    agent.setOnPrompt((_entry, index) => {
      if (index === 1) agent.prompts[0]!.resolve({ stopReason: "end_turn" });
    });
    const events = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const collected: Array<AgentEvent> = [];
          const session = yield* openAcpSession(
            {
              binary: Effect.succeed("agent"),
              env: Effect.succeed({}),
              start: agent.start,
              newMessageId: () => MessageId.make("m1"),
            },
            steeringSpec(),
            { threadId: ThreadId.make("t"), cwd: "/work", permissionMode: "default" },
          );
          let ends = 0;
          const bothEnded = yield* Deferred.make<void>();
          const fiber = yield* Stream.runForEach(session.events, (event) =>
            Effect.gen(function* () {
              collected.push(event);
              if (event.type === "turnEnd") {
                ends += 1;
                if (ends === 2) yield* Deferred.succeed(bothEnded, undefined);
              }
            }),
          ).pipe(Effect.forkScoped);

          yield* session.send({ text: "p0" });
          yield* Effect.promise(() => agent.promptSent(0));
          yield* session.steer({ text: "p1" });

          const interrupting = yield* session
            .steer({ text: "stop now" }, { interrupt: true })
            .pipe(Effect.forkScoped);
          yield* Effect.promise(() => agent.cancelled);
          expect(agent.notifies).toContain("session/cancel");
          agent.prompts[1]!.resolve({ stopReason: "cancelled" });
          yield* Fiber.join(interrupting);
          yield* Effect.promise(() => agent.promptSent(2));
          expect(agent.prompts[2]!.text).toContain("stop now");
          agent.prompts[2]!.resolve({ stopReason: "end_turn" });

          yield* Deferred.await(bothEnded);
          yield* Fiber.interrupt(fiber);
          return collected;
        }),
      ),
    );
    expect(events.filter((e) => e.type === "turnEnd")).toEqual([
      { type: "turnEnd", reason: "interrupted" },
      { type: "turnEnd", reason: "completed" },
    ]);
  });

  it("dies on refusal without disturbing the active turn, and refuses while idle or awaiting permission", async () => {
    const agent = steeringAgent();
    agent.setOnPrompt((entry, index) => {
      if (index === 1) {
        entry.reject(new AcpError(-32603, "busy"));
      }
    });
    const events = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const collected: Array<AgentEvent> = [];
          const session = yield* openAcpSession(
            {
              binary: Effect.succeed("agent"),
              env: Effect.succeed({}),
              start: agent.start,
              newMessageId: () => MessageId.make("m1"),
            },
            steeringSpec(),
            { threadId: ThreadId.make("t"), cwd: "/work", permissionMode: "default" },
          );
          const turnEnded = yield* Deferred.make<void>();
          const requestSeen = yield* Deferred.make<Extract<AgentEvent, { type: "request" }>>();
          const fiber = yield* Stream.runForEach(session.events, (event) =>
            Effect.gen(function* () {
              collected.push(event);
              if (event.type === "request") yield* Deferred.succeed(requestSeen, event);
              if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
            }),
          ).pipe(Effect.forkScoped);

          const idleExit = yield* Effect.exit(session.steer({ text: "while-idle" }));
          expect(Exit.isFailure(idleExit)).toBe(true);
          expect(agent.prompts).toHaveLength(0);

          yield* session.send({ text: "p0" });
          yield* Effect.promise(() => agent.promptSent(0));

          const rejectedExit = yield* Effect.exit(session.steer({ text: "rejected-steer" }));
          expect(Exit.isFailure(rejectedExit)).toBe(true);
          expect(collected.some((e) => e.type === "turnEnd")).toBe(false);

          const perm = agent.askPermission("call-perm");
          const req = yield* Deferred.await(requestSeen);
          const permExit = yield* Effect.exit(session.steer({ text: "while-permission" }));
          expect(Exit.isFailure(permExit)).toBe(true);
          expect(agent.prompts).toHaveLength(2);
          yield* session.respond(req.request.id, {
            kind: "approval",
            decision: "allow",
            scope: "once",
          });
          yield* Effect.promise(() => perm);

          agent.prompts[0]!.resolve({ stopReason: "end_turn" });
          yield* Deferred.await(turnEnded);
          yield* Fiber.interrupt(fiber);
          return collected;
        }),
      ),
    );
    expect(events.filter((e) => e.type === "turnEnd")).toEqual([
      { type: "turnEnd", reason: "completed" },
    ]);
  });

  it("routes both refusal frame orders to exactly one delivery and never replays after post-handover activity", async () => {
    // Frame order 1: B rejects with -32603 before A resolves; caller falls back to send after A ends.
    {
      const agent = steeringAgent();
      const executed: Array<string> = [];
      agent.setOnPrompt((entry, index) => {
        if (index === 0) {
          executed.push(entry.text);
          return;
        }
        if (index === 1) {
          entry.reject(new AcpError(-32603, "refused"));
          queueMicrotask(() => agent.prompts[0]!.resolve({ stopReason: "end_turn" }));
          return;
        }
        executed.push(entry.text);
        entry.resolve({ stopReason: "end_turn" });
      });
      const events = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const collected: Array<AgentEvent> = [];
            const session = yield* openAcpSession(
              {
                binary: Effect.succeed("agent"),
                env: Effect.succeed({}),
                start: agent.start,
                newMessageId: () => MessageId.make("m1"),
              },
              steeringSpec(),
              { threadId: ThreadId.make("t"), cwd: "/work", permissionMode: "default" },
            );
            let ends = 0;
            const firstEnded = yield* Deferred.make<void>();
            const secondEnded = yield* Deferred.make<void>();
            const fiber = yield* Stream.runForEach(session.events, (event) =>
              Effect.gen(function* () {
                collected.push(event);
                if (event.type === "turnEnd") {
                  ends += 1;
                  if (ends === 1) yield* Deferred.succeed(firstEnded, undefined);
                  if (ends === 2) yield* Deferred.succeed(secondEnded, undefined);
                }
              }),
            ).pipe(Effect.forkScoped);

            yield* session.send({ text: "p0" });
            yield* Effect.promise(() => agent.promptSent(0));
            const exit = yield* Effect.exit(session.steer({ text: "race-steer" }));
            expect(Exit.isFailure(exit)).toBe(true);
            yield* Deferred.await(firstEnded);
            yield* session.send({ text: "race-steer" });
            yield* Deferred.await(secondEnded);
            yield* Fiber.interrupt(fiber);
            return collected;
          }),
        ),
      );
      expect(events.filter((e) => e.type === "turnEnd")).toEqual([
        { type: "turnEnd", reason: "completed" },
        { type: "turnEnd", reason: "completed" },
      ]);
      expect(executed.filter((t) => t === "race-steer")).toHaveLength(1);
    }

    // Frame order 2: A resolves naturally first, then B rejects with -32603 later (unconfirmed).
    {
      const agent = steeringAgent();
      const executed: Array<string> = [];
      const rejectB = Promise.withResolvers<void>();
      agent.setOnPrompt((entry, index) => {
        if (index === 0) {
          executed.push(entry.text);
          return;
        }
        if (index === 1) {
          agent.prompts[0]!.resolve({
            stopReason: "end_turn",
            usage: { inputTokens: 60, outputTokens: 10 },
          });
          void rejectB.promise.then(() => entry.reject(new AcpError(-32603, "refused")));
          return;
        }
        executed.push(entry.text);
        entry.resolve({
          stopReason: "end_turn",
          usage: { inputTokens: 30, outputTokens: 15 },
        });
      });
      const events = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const collected: Array<AgentEvent> = [];
            const session = yield* openAcpSession(
              {
                binary: Effect.succeed("agent"),
                env: Effect.succeed({}),
                start: agent.start,
                newMessageId: () => MessageId.make("m1"),
              },
              steeringSpec(),
              { threadId: ThreadId.make("t"), cwd: "/work", permissionMode: "default" },
            );
            const turnEnded = yield* Deferred.make<void>();
            const fiber = yield* Stream.runForEach(session.events, (event) =>
              Effect.gen(function* () {
                collected.push(event);
                if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
              }),
            ).pipe(Effect.forkScoped);

            yield* session.send({ text: "p0" });
            yield* Effect.promise(() => agent.promptSent(0));
            yield* session.steer({ text: "late-refusal" });
            rejectB.resolve();
            yield* Deferred.await(turnEnded);
            yield* Fiber.interrupt(fiber);
            return collected;
          }),
        ),
      );
      expect(events.filter((e) => e.type === "turnEnd")).toEqual([
        { type: "turnEnd", reason: "completed" },
      ]);
      expect(events.find((e) => e.type === "usage")).toMatchObject({
        type: "usage",
        tokens: { inputTokens: 90, outputTokens: 25 },
      });
      expect(executed.filter((t) => t === "late-refusal")).toHaveLength(1);
    }

    // Post-acceptance error: once post-handover activity arrives, a later -32603 does NOT replay.
    {
      const agent = steeringAgent();
      const rejectB = Promise.withResolvers<void>();
      agent.setOnPrompt((entry, index) => {
        if (index === 1) {
          agent.prompts[0]!.resolve({ stopReason: "end_turn" });
          void rejectB.promise.then(() => entry.reject(new AcpError(-32603, "provider error")));
        }
      });
      const events = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const collected: Array<AgentEvent> = [];
            const session = yield* openAcpSession(
              {
                binary: Effect.succeed("agent"),
                env: Effect.succeed({}),
                start: agent.start,
                newMessageId: () => MessageId.make("m1"),
              },
              steeringSpec(),
              { threadId: ThreadId.make("t"), cwd: "/work", permissionMode: "default" },
            );
            const turnEnded = yield* Deferred.make<void>();
            const fiber = yield* Stream.runForEach(session.events, (event) =>
              Effect.gen(function* () {
                collected.push(event);
                if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
              }),
            ).pipe(Effect.forkScoped);

            yield* session.send({ text: "p0" });
            yield* Effect.promise(() => agent.promptSent(0));
            yield* session.steer({ text: "accepted-steer" });
            agent.emitUpdate({
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "started" },
            });
            rejectB.resolve();
            yield* Deferred.await(turnEnded);
            yield* Fiber.interrupt(fiber);
            return collected;
          }),
        ),
      );
      expect(events.filter((e) => e.type === "turnEnd")).toEqual([
        expect.objectContaining({ type: "turnEnd", reason: "error" }),
      ]);
      expect(agent.prompts.map((p) => p.text)).toEqual(["p0", "accepted-steer"]);
    }
  });

  it("never replays B when B outputs synchronously with A's end or fails with a generic -32603, and tracks wire frame order", async () => {
    // Blocker 1a: Resolve A and emit B's first chunk synchronously, then reject B with -32603.
    {
      const agent = steeringAgent();
      const rejectB = Promise.withResolvers<void>();
      agent.setOnPrompt((entry, index) => {
        if (index === 1) {
          agent.prompts[0]!.resolve({ stopReason: "end_turn" });
          agent.emitUpdate({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "from-b" },
          });
          void rejectB.promise.then(() => entry.reject(new AcpError(-32603, "provider error")));
        }
      });
      const events = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const collected: Array<AgentEvent> = [];
            const session = yield* openAcpSession(
              {
                binary: Effect.succeed("agent"),
                env: Effect.succeed({}),
                start: agent.start,
                newMessageId: () => MessageId.make("m1"),
              },
              steeringSpec(),
              { threadId: ThreadId.make("t"), cwd: "/work", permissionMode: "default" },
            );
            const turnEnded = yield* Deferred.make<void>();
            const fiber = yield* Stream.runForEach(session.events, (event) =>
              Effect.gen(function* () {
                collected.push(event);
                if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
              }),
            ).pipe(Effect.forkScoped);

            yield* session.send({ text: "A" });
            yield* Effect.promise(() => agent.promptSent(0));
            yield* session.steer({ text: "B" });
            rejectB.resolve();
            yield* Deferred.await(turnEnded);
            yield* Fiber.interrupt(fiber);
            return collected;
          }),
        ),
      );
      expect(events.filter((e) => e.type === "turnEnd")).toEqual([
        expect.objectContaining({ type: "turnEnd", reason: "error" }),
      ]);
      expect(agent.prompts.map((p) => p.text)).toEqual(["A", "B"]);
    }

    // Blocker 1b: Generic -32603 without output is not treated as a steer refusal.
    {
      const agent = steeringAgent();
      const rejectB = Promise.withResolvers<void>();
      agent.setOnPrompt((entry, index) => {
        if (index === 1) {
          agent.prompts[0]!.resolve({ stopReason: "end_turn" });
          void rejectB.promise.then(() => entry.reject(new AcpError(-32603, "Internal error")));
        }
      });
      const events = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const collected: Array<AgentEvent> = [];
            const session = yield* openAcpSession(
              {
                binary: Effect.succeed("agent"),
                env: Effect.succeed({}),
                start: agent.start,
                newMessageId: () => MessageId.make("m1"),
              },
              steeringSpec(),
              { threadId: ThreadId.make("t"), cwd: "/work", permissionMode: "default" },
            );
            const turnEnded = yield* Deferred.make<void>();
            const fiber = yield* Stream.runForEach(session.events, (event) =>
              Effect.gen(function* () {
                collected.push(event);
                if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
              }),
            ).pipe(Effect.forkScoped);

            yield* session.send({ text: "A" });
            yield* Effect.promise(() => agent.promptSent(0));
            yield* session.steer({ text: "B" });
            rejectB.resolve();
            yield* Deferred.await(turnEnded);
            yield* Fiber.interrupt(fiber);
            return collected;
          }),
        ),
      );
      expect(events.filter((e) => e.type === "turnEnd")).toEqual([
        expect.objectContaining({ type: "turnEnd", reason: "error" }),
      ]);
      expect(agent.prompts.map((p) => p.text)).toEqual(["A", "B"]);
    }

    // Blocker 1c: Over real connectAcp stdio, one stdout chunk with [RESP A, chunk B] marks B
    // accepted (no replay even on refusal text), while [chunk A, RESP A] keeps B recoverable.
    for (const chunkAfterRespA of [true, false]) {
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
      const promptsSeen: Array<string> = [];
      let promptAId: unknown;
      const firstSent = Promise.withResolvers<void>();
      let rejectBFrame: (() => void) | undefined;
      let buf = "";
      child.stdin.setEncoding("utf8");
      child.stdin.on("data", (data: string) => {
        buf += data;
        for (let at = buf.indexOf("\n"); at >= 0; at = buf.indexOf("\n")) {
          const msg = JSON.parse(buf.slice(0, at)) as Record<string, unknown>;
          buf = buf.slice(at + 1);
          const id = msg["id"];
          const method = msg["method"];
          if (method === "session/new") {
            child.stdout.write(
              `${JSON.stringify({ jsonrpc: "2.0", id, result: { sessionId: SESSION } })}\n`,
            );
          } else if (method === "session/prompt") {
            const blocks = ((msg["params"] as Record<string, unknown>)["prompt"] ??
              []) as ReadonlyArray<{ readonly text?: string }>;
            promptsSeen.push(blocks.map((b) => b.text ?? "").join("\n"));
            if (promptsSeen.length === 1) {
              promptAId = id;
              firstSent.resolve();
            } else if (promptsSeen.length === 2) {
              const respA = JSON.stringify({
                jsonrpc: "2.0",
                id: promptAId,
                result: { stopReason: "end_turn" },
              });
              const chunk = JSON.stringify({
                jsonrpc: "2.0",
                method: "session/update",
                params: {
                  sessionId: SESSION,
                  update: {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: "frame" },
                  },
                },
              });
              child.stdout.write(chunkAfterRespA ? `${respA}\n${chunk}\n` : `${chunk}\n${respA}\n`);
              rejectBFrame = () =>
                child.stdout.write(
                  `${JSON.stringify({
                    jsonrpc: "2.0",
                    id,
                    error: { code: -32603, message: "Can't add this prompt: waiting for answer" },
                  })}\n`,
                );
            } else {
              child.stdout.write(
                `${JSON.stringify({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } })}\n`,
              );
            }
          } else if (id !== undefined) {
            child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: {} })}\n`);
          }
        }
      });

      const events = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const collected: Array<AgentEvent> = [];
            const session = yield* openAcpSession(
              {
                binary: Effect.succeed("agent"),
                env: Effect.succeed({}),
                start: (input) => connectAcp(child as unknown as ChildProcess, input.handlers),
                newMessageId: () => MessageId.make("m1"),
              },
              steeringSpec(),
              { threadId: ThreadId.make("t"), cwd: "/work", permissionMode: "default" },
            );
            const turnEnded = yield* Deferred.make<void>();
            const fiber = yield* Stream.runForEach(session.events, (event) =>
              Effect.gen(function* () {
                collected.push(event);
                if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
              }),
            ).pipe(Effect.forkScoped);

            yield* session.send({ text: "A" });
            yield* Effect.promise(() => firstSent.promise);
            yield* session.steer({ text: "B" });
            rejectBFrame!();
            yield* Deferred.await(turnEnded);
            yield* Fiber.interrupt(fiber);
            return collected;
          }),
        ),
      );
      if (chunkAfterRespA) {
        expect(promptsSeen).toEqual(["A", "B"]);
        expect(events.filter((e) => e.type === "turnEnd")).toEqual([
          expect.objectContaining({ type: "turnEnd", reason: "error" }),
        ]);
      } else {
        expect(promptsSeen).toEqual(["A", "B", "B"]);
        expect(events.filter((e) => e.type === "turnEnd")).toEqual([
          { type: "turnEnd", reason: "completed" },
        ]);
      }
    }
  });

  it("defers a second steer until an unconfirmed steer is accepted or settled, so B is never lost", async () => {
    const agent = steeringAgent();
    const executed: Array<string> = [];
    const rejectB = Promise.withResolvers<void>();
    agent.setOnPrompt((entry, index) => {
      if (index === 0) {
        executed.push(entry.text);
        return;
      }
      if (index === 1) {
        agent.prompts[0]!.resolve({ stopReason: "end_turn" });
        void rejectB.promise.then(() => entry.reject(new AcpError(-32603, "refused")));
        return;
      }
      executed.push(entry.text);
      entry.resolve({ stopReason: "end_turn" });
    });

    const events = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const collected: Array<AgentEvent> = [];
          const session = yield* openAcpSession(
            {
              binary: Effect.succeed("agent"),
              env: Effect.succeed({}),
              start: agent.start,
              newMessageId: () => MessageId.make("m1"),
            },
            steeringSpec(),
            { threadId: ThreadId.make("t"), cwd: "/work", permissionMode: "default" },
          );
          let ends = 0;
          const firstEnded = yield* Deferred.make<void>();
          const secondEnded = yield* Deferred.make<void>();
          const fiber = yield* Stream.runForEach(session.events, (event) =>
            Effect.gen(function* () {
              collected.push(event);
              if (event.type === "turnEnd") {
                ends += 1;
                if (ends === 1) yield* Deferred.succeed(firstEnded, undefined);
                if (ends === 2) yield* Deferred.succeed(secondEnded, undefined);
              }
            }),
          ).pipe(Effect.forkScoped);

          yield* session.send({ text: "A" });
          yield* Effect.promise(() => agent.promptSent(0));
          yield* session.steer({ text: "B" });

          const chainedWhileUnconfirmed = yield* Effect.exit(session.steer({ text: "C" }));
          expect(Exit.isFailure(chainedWhileUnconfirmed)).toBe(true);

          rejectB.resolve();
          yield* Deferred.await(firstEnded);

          yield* session.send({ text: "C" });
          yield* Deferred.await(secondEnded);
          yield* Fiber.interrupt(fiber);
          return collected;
        }),
      ),
    );
    expect(events.filter((e) => e.type === "turnEnd")).toEqual([
      { type: "turnEnd", reason: "completed" },
      { type: "turnEnd", reason: "completed" },
    ]);
    expect(executed).toEqual(["A", "B", "C"]);
  });
});
