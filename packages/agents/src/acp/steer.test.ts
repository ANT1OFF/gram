import { MessageId, ThreadId, type AgentEvent, type UserInput } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";

import type { AgentSession } from "../host.ts";
import { isSteerUnconfirmed } from "../steering.ts";
import type { AcpAgentSpec } from "./agent.ts";
import { connectAcp, type StartAcpAgent } from "./connection.ts";
import { commandsOf } from "./content.ts";
import { type Json, text } from "./json.ts";
import { makeAcpMapper } from "./mapper.ts";
import { openAcpSession } from "./session.ts";

const SESSION = "steer-session";

/** An ACP agent that steers by a concurrent `session/prompt`, as `agy acp` does. */
const SPEC: AcpAgentSpec = {
  kind: "antigravity",
  name: "Test agent",
  capabilities: {
    fork: false,
    rewind: "none",
    steer: true,
    steerInterrupt: true,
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
  steerByPrompt: true,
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
      outputOf: (update) => text(update["output"]) ?? "",
      refusal: "Declined.",
      promptUsage: (result) => {
        const usage = result["usage"] as Record<string, number> | undefined;
        if (usage === undefined) return undefined;
        return { inputTokens: usage["inputTokens"] ?? 0, outputTokens: usage["outputTokens"] ?? 0 };
      },
      log,
    }),
  autoAnswer: () => undefined,
  modeIdFor: (mode) => (mode === "plan" ? "plan" : "default"),
  sessionParams: () => ({}),
  instructionsMeta: (instructions) => ({ _meta: { rules: instructions } }),
  transcriptToolName: () => "tool",
  setUp: () =>
    Effect.succeed({ model: "model-a", setMode: async () => {}, setModel: () => Effect.void }),
};

/** The refusal `agy acp` 1.6.1 answered a concurrent prompt with, live, while a permission waited. */
const AGY_REFUSAL = {
  code: -32603,
  message: `Can't add this prompt to session ${SESSION}: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again`,
};

type Frame = Record<string, unknown>;

/**
 * A stand-in agent process on the real transport (`connectAcp`): it answers setup, records every
 * prompt and notification Gram sends, and writes only the frames a test gives it, several in one
 * stdout write when asked, so they reach Gram in one read.
 */
const wireAgent = () => {
  const prompts: Array<{ readonly id: number; readonly text: string }> = [];
  const notified: Array<string> = [];
  const answers = new Map<unknown, unknown>();
  const sent: Array<() => void> = [];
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
  const write = (...frames: ReadonlyArray<Frame>) =>
    child.stdout.write(
      frames.map((frame) => `${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`).join(""),
    );
  let buffered = "";
  child.stdin.setEncoding("utf8");
  child.stdin.on("data", (data: string) => {
    buffered += data;
    for (let at = buffered.indexOf("\n"); at >= 0; at = buffered.indexOf("\n")) {
      const message = JSON.parse(buffered.slice(0, at)) as Record<string, unknown>;
      buffered = buffered.slice(at + 1);
      const method = message["method"];
      const id = message["id"];
      if (method === undefined) {
        answers.set(id, message["result"] ?? message["error"]);
        continue;
      }
      if (id === undefined) {
        notified.push(String(method));
        continue;
      }
      if (method === "session/prompt") {
        const params = message["params"] as { prompt: ReadonlyArray<{ text?: string }> };
        prompts.push({ id: Number(id), text: params.prompt.map((b) => b.text ?? "").join("\n") });
        for (const wake of sent.splice(0)) wake();
      } else if (method === "session/new") write({ id, result: { sessionId: SESSION } });
      else write({ id, result: {} });
    }
  });
  const idOf = (index: number) => {
    const prompt = prompts[index];
    if (prompt === undefined) throw new Error(`no prompt ${index}`);
    return prompt.id;
  };
  return {
    prompts,
    notified,
    answers,
    start: (input: StartAcpAgent) => connectAcp(child as unknown as ChildProcess, input.handlers),
    /** Resolves once Gram has sent `count` prompts. */
    promptsSent: async (count: number) => {
      while (prompts.length < count) await new Promise<void>((wake) => sent.push(wake));
    },
    write,
    exit: (code: number) => {
      child.exitCode = code;
      child.emit("exit", code, null);
    },
    endTurn: (index: number, usage?: Json): Frame => ({
      id: idOf(index),
      result: { stopReason: "end_turn", ...(usage === undefined ? {} : { usage }) },
    }),
    fail: (index: number, error: Json): Frame => ({ id: idOf(index), error }),
    update: (update: Json): Frame => ({
      method: "session/update",
      params: { sessionId: SESSION, update },
    }),
    say: (said: string): Frame => ({
      method: "session/update",
      params: {
        sessionId: SESSION,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: said } },
      },
    }),
    askPermission: (requestId: number, toolCallId: string): Frame => ({
      id: `permission-${requestId}`,
      method: "session/request_permission",
      params: {
        sessionId: SESSION,
        toolCall: { toolCallId, title: "Bash" },
        options: [{ optionId: "allow", kind: "allow_once" }],
      },
    }),
  };
};

type Outcome = "delivered" | "refused" | "unconfirmed";

const outcomeOf = (exit: Exit.Exit<void>): Outcome => {
  if (Exit.isSuccess(exit)) return "delivered";
  return isSteerUnconfirmed(Cause.squash(exit.cause)) ? "unconfirmed" : "refused";
};

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Opens a session over `agent`, runs `body`, and returns every event the session emitted. */
const withSession = async (
  agent: ReturnType<typeof wireAgent>,
  body: (ctx: {
    readonly session: AgentSession;
    readonly events: Array<AgentEvent>;
    readonly turnEnds: (count: number) => Promise<void>;
    readonly until: (seen: (event: AgentEvent) => boolean) => Promise<AgentEvent>;
    readonly steer: (input: UserInput) => Promise<Outcome>;
  }) => Promise<void>,
  spec: AcpAgentSpec = SPEC,
): Promise<ReadonlyArray<AgentEvent>> => {
  const scope = await Effect.runPromise(Scope.make());
  try {
    const session = await Effect.runPromise(
      openAcpSession(
        {
          binary: Effect.succeed("agent"),
          env: Effect.succeed({}),
          start: agent.start,
          newMessageId: () => MessageId.make("m1"),
        },
        spec,
        { threadId: ThreadId.make("t"), cwd: "/work", permissionMode: "default" },
      ).pipe(Scope.provide(scope)),
    );
    const events: Array<AgentEvent> = [];
    const waiters: Array<() => void> = [];
    void Effect.runPromise(
      Stream.runForEach(session.events, (event) =>
        Effect.sync(() => {
          events.push(event);
          for (const wake of waiters.splice(0)) wake();
        }),
      ).pipe(Effect.forkIn(scope)),
    );
    const turnEnds = async (count: number) => {
      while (events.filter((e) => e.type === "turnEnd").length < count)
        await new Promise<void>((wake) => waiters.push(wake));
    };
    const until = async (seen: (event: AgentEvent) => boolean) => {
      for (;;) {
        const found = events.find(seen);
        if (found !== undefined) return found;
        await new Promise<void>((wake) => waiters.push(wake));
      }
    };
    const steer = (input: UserInput) => Effect.runPromiseExit(session.steer(input)).then(outcomeOf);
    await body({ session, events, turnEnds, until, steer });
    return events;
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
};

const send = (session: AgentSession, said: string) =>
  Effect.runPromise(session.send({ text: said }));

const textsOf = (agent: ReturnType<typeof wireAgent>, said: string) =>
  agent.prompts.filter((prompt) => prompt.text === said).length;

const turnEndsOf = (events: ReadonlyArray<AgentEvent>) =>
  events.filter((event) => event.type === "turnEnd");

/**
 * Plays one steer B into prompt A's turn, with A's answer, B's output and B's answer arriving in
 * `order`, all in one stdout read or each in a read of its own. A refused steer is delivered again
 * the way Gram's queue does, as the next turn. Returns what the steer decided.
 */
const playSteer = async (
  order: ReadonlyArray<"aEnds" | "bOutput" | "bAnswers">,
  bAnswer: "error" | "result",
  reads: "one" | "several",
) => {
  const agent = wireAgent();
  let outcome: Outcome | undefined;
  const events = await withSession(agent, async ({ session, steer, turnEnds }) => {
    await send(session, "A");
    await agent.promptsSent(1);
    const steered = steer({ text: "B" });
    await agent.promptsSent(2);
    const frames: Record<(typeof order)[number], Frame> = {
      aEnds: agent.endTurn(0),
      bOutput: agent.say("b-out"),
      bAnswers:
        bAnswer === "error"
          ? agent.fail(1, { code: -32603, message: "provider error" })
          : agent.endTurn(1),
    };
    if (reads === "one") agent.write(...order.map((step) => frames[step]));
    else
      for (const step of order) {
        agent.write(frames[step]);
        await settle();
      }
    outcome = await steered;
    await turnEnds(1);
    if (outcome === "refused") {
      // Gram's queue: the refused message is the next turn.
      await send(session, "B");
      await agent.promptsSent(3);
      agent.write(agent.endTurn(2));
      await turnEnds(2);
    }
  });
  return { agent, events, outcome: outcome! };
};

/**
 * Every order of A's answer, B's output and B's answer, for each way B is answered. The steer is
 * decided by wire order alone: B's error before A's answer is a refusal (agy answers the running
 * prompt first when it takes a new one); B's error after A's answer with no output between can't
 * say whether B ran; output after A's answer, or a result, says it did.
 */
const ORDERS: ReadonlyArray<{
  readonly order: ReadonlyArray<"aEnds" | "bOutput" | "bAnswers">;
  readonly error: Outcome;
  readonly result: Outcome;
}> = [
  { order: ["aEnds", "bOutput", "bAnswers"], error: "delivered", result: "delivered" },
  { order: ["aEnds", "bAnswers", "bOutput"], error: "unconfirmed", result: "delivered" },
  { order: ["bOutput", "aEnds", "bAnswers"], error: "unconfirmed", result: "delivered" },
  { order: ["bOutput", "bAnswers", "aEnds"], error: "refused", result: "delivered" },
  { order: ["bAnswers", "aEnds", "bOutput"], error: "refused", result: "delivered" },
  { order: ["bAnswers", "bOutput", "aEnds"], error: "refused", result: "delivered" },
];

describe("ACP steering by prompt: every frame order delivers B once, or reports it", () => {
  for (const { order, error, result } of ORDERS) {
    for (const bAnswer of ["error", "result"] as const) {
      for (const reads of ["one", "several"] as const) {
        const expected = bAnswer === "error" ? error : result;
        it(`${order.join(", ")} (B answers with an ${bAnswer}, ${reads} read${reads === "one" ? "" : "s"}): ${expected}`, async () => {
          const { agent, events, outcome } = await playSteer(order, bAnswer, reads);
          expect(outcome).toBe(expected);
          // Delivered: sent once and taken. Refused: the agent turned it down, so Gram's queue
          // sent it once more. Unconfirmed: sent once, never again, and the sender is told.
          expect(textsOf(agent, "B")).toBe(expected === "refused" ? 2 : 1);
          expect(turnEndsOf(events)).toHaveLength(expected === "refused" ? 2 : 1);
          expect(agent.notified).not.toContain("session/cancel");
        });
      }
    }
  }
});

describe("ACP steering by prompt: what the review rounds found", () => {
  it("delivers B once when A's end, B's output and B's -32603 arrive in one read, and fails the turn with B's error", async () => {
    const { agent, events, outcome } = await playSteer(
      ["aEnds", "bOutput", "bAnswers"],
      "error",
      "one",
    );
    expect(outcome).toBe("delivered");
    expect(textsOf(agent, "B")).toBe(1);
    expect(turnEndsOf(events)).toEqual([
      expect.objectContaining({ type: "turnEnd", reason: "error" }),
    ]);
  });

  it("never sends B again on an unrelated error after A's end (Connection refused), and says so", async () => {
    const agent = wireAgent();
    let outcome: Outcome | undefined;
    const events = await withSession(agent, async ({ session, steer, turnEnds }) => {
      await send(session, "A");
      await agent.promptsSent(1);
      const steered = steer({ text: "B" });
      await agent.promptsSent(2);
      agent.write(agent.endTurn(0), agent.fail(1, { code: -32603, message: "Connection refused" }));
      outcome = await steered;
      await turnEnds(1);
    });
    expect(outcome).toBe("unconfirmed");
    expect(textsOf(agent, "B")).toBe(1);
    expect(turnEndsOf(events)).toEqual([{ type: "turnEnd", reason: "completed" }]);
  });

  it("reads a refusal by wire order, not its words: a reason only in error.data still refuses before A's end", async () => {
    for (const aFirst of [false, true]) {
      const agent = wireAgent();
      let outcome: Outcome | undefined;
      await withSession(agent, async ({ session, steer, turnEnds }) => {
        await send(session, "A");
        await agent.promptsSent(1);
        const steered = steer({ text: "B" });
        await agent.promptsSent(2);
        const refusal = agent.fail(1, {
          code: -32603,
          message: "Internal error",
          data: { message: "Can't add this prompt: waiting for answer" },
        });
        agent.write(...(aFirst ? [agent.endTurn(0), refusal] : [refusal]));
        outcome = await steered;
        if (!aFirst) agent.write(agent.endTurn(0));
        await turnEnds(1);
      });
      expect(outcome).toBe(aFirst ? "unconfirmed" : "refused");
      expect(textsOf(agent, "B")).toBe(1);
    }
  });

  it("takes agy's real refusal, sent while its permission request crosses B on the wire, as refused and leaves A running", async () => {
    const agent = wireAgent();
    let outcome: Outcome | undefined;
    const events = await withSession(
      agent,
      async ({ session, steer, events: seen, turnEnds, until }) => {
        await send(session, "A");
        await agent.promptsSent(1);
        const steered = steer({ text: "B" });
        await agent.promptsSent(2);
        agent.write(agent.askPermission(1, "call-1"), agent.fail(1, AGY_REFUSAL));
        outcome = await steered;
        const asked = await until((event) => event.type === "request");
        expect(turnEndsOf(seen)).toHaveLength(0);
        // While Gram holds the agent's permission request, a steer isn't even sent.
        expect(await steer({ text: "C" })).toBe("refused");
        expect(agent.prompts).toHaveLength(2);
        if (asked.type !== "request") return;
        await Effect.runPromise(
          session.respond(asked.request.id, { kind: "approval", decision: "allow", scope: "once" }),
        );
        agent.write(agent.endTurn(0));
        await turnEnds(1);
      },
    );
    expect(outcome).toBe("refused");
    expect(turnEndsOf(events)).toEqual([{ type: "turnEnd", reason: "completed" }]);
  });
  it("doesn't take an update about A's own tool, after A's end, as B's: B's later -32603 leaves it unconfirmed", async () => {
    const agent = wireAgent();
    let outcome: Outcome | undefined;
    const events = await withSession(agent, async ({ session, steer, turnEnds }) => {
      await send(session, "A");
      await agent.promptsSent(1);
      agent.write(agent.update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Bash" }));
      const steered = steer({ text: "B" });
      await agent.promptsSent(2);
      agent.write(
        agent.endTurn(0),
        agent.update({
          sessionUpdate: "tool_call_update",
          toolCallId: "t1",
          status: "completed",
          output: "ok",
        }),
        agent.fail(1, AGY_REFUSAL),
      );
      outcome = await steered;
      await turnEnds(1);
    });
    expect(outcome).toBe("unconfirmed");
    expect(textsOf(agent, "B")).toBe(1);
    expect(turnEndsOf(events)).toEqual([{ type: "turnEnd", reason: "completed" }]);
  });

  it("takes a tool B started, after A's end, as B's first activity", async () => {
    const agent = wireAgent();
    let outcome: Outcome | undefined;
    await withSession(agent, async ({ session, steer, turnEnds }) => {
      await send(session, "A");
      await agent.promptsSent(1);
      agent.write(agent.update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Bash" }));
      const steered = steer({ text: "B" });
      await agent.promptsSent(2);
      agent.write(
        agent.endTurn(0),
        agent.update({ sessionUpdate: "tool_call", toolCallId: "t2", title: "Bash" }),
        agent.fail(1, AGY_REFUSAL),
      );
      outcome = await steered;
      await turnEnds(1);
    });
    expect(outcome).toBe("delivered");
    expect(textsOf(agent, "B")).toBe(1);
  });
});

describe("ACP steering by prompt: a steer the agent never answers", () => {
  for (const aEnds of [false, true]) {
    it(`is unconfirmed after its bound, never sent again, and frees the turn (${aEnds ? "after A's end" : "while A runs"})`, async () => {
      const agent = wireAgent();
      let outcome: Outcome | undefined;
      let next: Outcome | undefined;
      const events = await withSession(
        agent,
        async ({ session, steer, turnEnds }) => {
          await send(session, "A");
          await agent.promptsSent(1);
          const steered = steer({ text: "B" });
          await agent.promptsSent(2);
          if (aEnds) agent.write(agent.endTurn(0));
          outcome = await steered;
          if (aEnds) {
            await turnEnds(1);
            return;
          }
          // The turn takes no more steers after one that wasn't delivered: C is refused unsent.
          next = await steer({ text: "C" });
          agent.write(agent.endTurn(0));
          await turnEnds(1);
        },
        { ...SPEC, steerAnswerWithinMs: 30 },
      );
      expect(outcome).toBe("unconfirmed");
      expect(textsOf(agent, "B")).toBe(1);
      expect(turnEndsOf(events)).toEqual([{ type: "turnEnd", reason: "completed" }]);
      if (!aEnds) {
        expect(next).toBe("refused");
        expect(textsOf(agent, "C")).toBe(0);
      }
    });
  }
});

describe("ACP steering by prompt: the handover", () => {
  it("keeps one turn across the handover, lets A's tool finish, sums both prompts' usage, and cancels nothing", async () => {
    const agent = wireAgent();
    const events = await withSession(agent, async ({ session, steer, turnEnds }) => {
      await send(session, "A");
      await agent.promptsSent(1);
      agent.write(agent.update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Bash" }));
      const steered = steer({ text: "B" });
      await agent.promptsSent(2);
      agent.write(agent.endTurn(0, { inputTokens: 100, outputTokens: 20 }));
      await settle();
      agent.write(
        agent.update({
          sessionUpdate: "tool_call_update",
          toolCallId: "t1",
          status: "completed",
          output: "ok",
        }),
      );
      await settle();
      expect(agent.prompts).toHaveLength(2);
      agent.write(agent.say("steered reply"));
      expect(await steered).toBe("delivered");
      agent.write(agent.endTurn(1, { inputTokens: 40, outputTokens: 15 }));
      await turnEnds(1);
    });
    expect(turnEndsOf(events)).toEqual([{ type: "turnEnd", reason: "completed" }]);
    expect(events.find((e) => e.type === "usage")).toMatchObject({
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
    expect(agent.notified).not.toContain("session/cancel");
  });

  it("takes a permission request after A's end as B's first activity", async () => {
    const agent = wireAgent();
    let outcome: Outcome | undefined;
    await withSession(agent, async ({ session, steer, turnEnds, until }) => {
      await send(session, "A");
      await agent.promptsSent(1);
      const steered = steer({ text: "B" });
      await agent.promptsSent(2);
      agent.write(agent.endTurn(0), agent.askPermission(1, "b-call"));
      outcome = await steered;
      const asked = await until((event) => event.type === "request");
      if (asked.type !== "request") return;
      await Effect.runPromise(
        session.respond(asked.request.id, { kind: "approval", decision: "allow", scope: "once" }),
      );
      agent.write(agent.endTurn(1));
      await turnEnds(1);
    });
    expect(outcome).toBe("delivered");
    expect(textsOf(agent, "B")).toBe(1);
  });

  it("reports B unconfirmed when the agent's process ends under it, before or after A's end", async () => {
    for (const aFirst of [false, true]) {
      const agent = wireAgent();
      let outcome: Outcome | undefined;
      await withSession(agent, async ({ session, steer, until }) => {
        await send(session, "A");
        await agent.promptsSent(1);
        const steered = steer({ text: "B" });
        await agent.promptsSent(2);
        if (aFirst) {
          agent.write(agent.endTurn(0));
          await settle();
        }
        agent.exit(1);
        outcome = await steered;
        await until((event) => event.type === "ended");
      });
      expect(outcome).toBe("unconfirmed");
      expect(textsOf(agent, "B")).toBe(1);
    }
  });

  it("refuses a steer while idle or after the turn is cancelled, sending nothing", async () => {
    const agent = wireAgent();
    await withSession(agent, async ({ session, steer, turnEnds }) => {
      expect(await steer({ text: "idle" })).toBe("refused");
      await send(session, "A");
      await agent.promptsSent(1);
      await Effect.runPromise(session.interrupt);
      expect(await steer({ text: "after cancel" })).toBe("refused");
      agent.write({ id: agent.prompts[0]!.id, result: { stopReason: "cancelled" } });
      await turnEnds(1);
    });
    expect(agent.prompts.map((prompt) => prompt.text)).toEqual(["A"]);
  });

  it("stops the turn and starts B afresh on an interrupting steer, also while a steer is undecided", async () => {
    const agent = wireAgent();
    const events = await withSession(agent, async ({ session, steer, turnEnds }) => {
      await send(session, "A");
      await agent.promptsSent(1);
      const steered = steer({ text: "B" });
      await agent.promptsSent(2);
      const interrupting = Effect.runPromise(
        session.steer({ text: "stop now" }, { interrupt: true }),
      );
      await settle();
      expect(agent.notified).toContain("session/cancel");
      agent.write(
        { id: agent.prompts[0]!.id, result: { stopReason: "cancelled" } },
        { id: agent.prompts[1]!.id, result: { stopReason: "cancelled" } },
      );
      expect(await steered).toBe("delivered");
      await interrupting;
      await agent.promptsSent(3);
      expect(agent.prompts[2]!.text).toContain("stop now");
      agent.write(agent.endTurn(2));
      await turnEnds(2);
    });
    expect(turnEndsOf(events)).toEqual([
      { type: "turnEnd", reason: "interrupted" },
      { type: "turnEnd", reason: "completed" },
    ]);
  });
});

describe("ACP steering by prompt: chained steers B, then C", () => {
  it("steers C on top of a delivered B: A, B and C each run once, in one turn", async () => {
    const agent = wireAgent();
    const events = await withSession(agent, async ({ session, steer, turnEnds }) => {
      await send(session, "A");
      await agent.promptsSent(1);
      const b = steer({ text: "B" });
      await agent.promptsSent(2);
      agent.write(agent.endTurn(0), agent.say("b-out"));
      expect(await b).toBe("delivered");
      const c = steer({ text: "C" });
      await agent.promptsSent(3);
      agent.write(agent.endTurn(1), agent.say("c-out"));
      expect(await c).toBe("delivered");
      agent.write(agent.endTurn(2));
      await turnEnds(1);
    });
    expect(agent.prompts.map((prompt) => prompt.text)).toEqual(["A", "B", "C"]);
    expect(turnEndsOf(events)).toEqual([{ type: "turnEnd", reason: "completed" }]);
  });

  it("holds C until B is decided, then sends it once B is delivered", async () => {
    const agent = wireAgent();
    await withSession(agent, async ({ session, steer, turnEnds }) => {
      await send(session, "A");
      await agent.promptsSent(1);
      const b = steer({ text: "B" });
      await agent.promptsSent(2);
      agent.write(agent.endTurn(0));
      await settle();
      const c = steer({ text: "C" });
      await settle();
      expect(agent.prompts.map((prompt) => prompt.text)).toEqual(["A", "B"]);
      agent.write(agent.say("b-out"));
      expect(await b).toBe("delivered");
      await agent.promptsSent(3);
      agent.write(agent.endTurn(1), agent.say("c-out"));
      expect(await c).toBe("delivered");
      agent.write(agent.endTurn(2));
      await turnEnds(1);
    });
    expect(agent.prompts.map((prompt) => prompt.text)).toEqual(["A", "B", "C"]);
  });

  it("refuses C unsent when B is refused, so the queue delivers B, then C, each once", async () => {
    const agent = wireAgent();
    await withSession(agent, async ({ session, steer, turnEnds }) => {
      await send(session, "A");
      await agent.promptsSent(1);
      const b = steer({ text: "B" });
      await agent.promptsSent(2);
      const c = steer({ text: "C" });
      agent.write(agent.fail(1, AGY_REFUSAL));
      expect(await b).toBe("refused");
      expect(await c).toBe("refused");
      expect(agent.prompts.map((prompt) => prompt.text)).toEqual(["A", "B"]);
      agent.write(agent.endTurn(0));
      await turnEnds(1);
      for (const [index, queued] of ["B", "C"].entries()) {
        await send(session, queued);
        await agent.promptsSent(3 + index);
        agent.write(agent.endTurn(2 + index));
        await turnEnds(2 + index);
      }
    });
    // The refused B never ran; the queue ran B, then C.
    expect(agent.prompts.map((prompt) => prompt.text)).toEqual(["A", "B", "B", "C"]);
  });

  it("reports B and refuses C unsent when B is unconfirmed: B runs at most once, C once", async () => {
    // Round two's chain: A ends, B is pending, C arrives, then B fails.
    const agent = wireAgent();
    await withSession(agent, async ({ session, steer, turnEnds }) => {
      await send(session, "A");
      await agent.promptsSent(1);
      const b = steer({ text: "B" });
      await agent.promptsSent(2);
      agent.write(agent.endTurn(0));
      await settle();
      const c = steer({ text: "C" });
      agent.write(agent.fail(1, AGY_REFUSAL));
      expect(await b).toBe("unconfirmed");
      expect(await c).toBe("refused");
      await turnEnds(1);
      await send(session, "C");
      await agent.promptsSent(3);
      agent.write(agent.endTurn(2));
      await turnEnds(2);
    });
    expect(agent.prompts.map((prompt) => prompt.text)).toEqual(["A", "B", "C"]);
  });
});
