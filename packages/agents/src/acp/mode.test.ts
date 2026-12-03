import {
  MessageId,
  ThreadId,
  type AgentEvent,
  type PermissionMode,
  type RequestAnswer,
} from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { AgentSession } from "../host.ts";
import type { AcpAgentSpec } from "./agent.ts";
import { ACP_LIMITS } from "./bounds.ts";
import type { AcpConnection, AcpHandlers, StartAcpAgent } from "./connection.ts";
import { commandsOf } from "./content.ts";
import { type Json, record, text } from "./json.ts";
import { makeAcpMapper } from "./mapper.ts";
import { answerItself } from "./permissions.ts";
import { openAcpSession } from "./session.ts";

const SESSION = "s1";
const CWD = tmpdir();
const INSIDE = join(CWD, "a.ts");

const AGENT_MODE: Readonly<Record<PermissionMode, string>> = {
  default: "default",
  acceptEdits: "edits",
  plan: "plan",
  auto: "auto",
  dontAsk: "default",
  bypassPermissions: "default",
};

/** An ACP agent whose calls Gram answers by the thread's mode, as Antigravity's are. */
const SPEC: AcpAgentSpec = {
  kind: "antigravity",
  name: "Agent",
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
      agentName: "Agent",
      sessionId,
      newMessageId,
      toolOf: (update) => ({ name: text(update["title"]) ?? "tool", input: {} }),
      outputOf: () => "",
      refusal: "Declined.",
      log,
    }),
  autoAnswer: (mode, gate, call, roots) =>
    answerItself(mode, gate, call, roots, { appTool: false, command: undefined }),
  modeIdFor: (mode) => AGENT_MODE[mode],
  sessionParams: () => ({}),
  instructionsMeta: () => ({}),
  transcriptToolName: () => "tool",
  setUp: ({ connection, sessionId, mode }) =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        connection.request("session/set_mode", { sessionId, modeId: AGENT_MODE[mode] }),
      );
      return {
        model: "m",
        setMode: async (next) => {
          await connection.request("session/set_mode", { sessionId, modeId: AGENT_MODE[next] });
        },
        setModel: () => Effect.void,
      };
    }),
};

const EDIT = {
  sessionId: SESSION,
  toolCall: { toolCallId: "e1", title: "Edit", kind: "edit", locations: [{ path: INSIDE }] },
  options: [
    { optionId: "allow", kind: "allow_once" },
    { optionId: "reject", kind: "reject_once" },
  ],
};

interface Agent {
  readonly report: (modeId: unknown) => void;
  readonly ask: (params: Json) => Promise<unknown>;
  readonly settled: () => Promise<void>;
}

/**
 * A stand-in agent: each prompt runs `script`. `holdSetMode` keeps a `session/set_mode` for that
 * mode id waiting until the script lets it go.
 */
const fakeAgent = (script: (agent: Agent) => Promise<void>) => {
  const setModes: Array<string> = [];
  const methods: Array<string> = [];
  const failing = new Set<string>();
  const answers: Array<unknown> = [];
  let handlers: AcpHandlers | undefined;
  let inFlight = 0;
  let peak = 0;
  const waiting: Array<() => void> = [];
  const start = (input: StartAcpAgent): AcpConnection => {
    handlers = input.handlers;
    const agent: Agent = {
      report: (modeId) =>
        handlers!.notification("session/update", {
          sessionId: SESSION,
          update: { sessionUpdate: "current_mode_update", currentModeId: modeId },
        }),
      ask: async (params) => {
        const answer = await handlers!.request("session/request_permission", params);
        answers.push(record(record(answer)["outcome"])["optionId"]);
        return answer;
      },
      settled: async () => {
        for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
      },
    };
    return {
      request: async (method, params) => {
        methods.push(
          method === "session/set_mode" ? `set_mode ${String(params["modeId"])}` : method,
        );
        if (method === "initialize") return {};
        if (method === "session/new") return { sessionId: SESSION };
        if (method === "session/set_mode") {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          setModes.push(String(params["modeId"]));
          if (holds.has(String(params["modeId"])))
            await new Promise<void>((resolve) => waiting.push(resolve));
          inFlight -= 1;
          if (failing.delete(String(params["modeId"]))) throw new Error("busy");
          return {};
        }
        if (method === "session/prompt") {
          await script(agent);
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
  const holds = new Set<string>();
  return {
    start,
    setModes,
    answers,
    peak: () => peak,
    methods,
    failOnce: (modeId: string) => failing.add(modeId),
    hold: (modeId: string) => holds.add(modeId),
    release: () => {
      holds.clear();
      for (const each of waiting.splice(0)) each();
    },
  };
};

const DENY: RequestAnswer = { kind: "approval", decision: "deny", scope: "once" };

const run = (
  agent: ReturnType<typeof fakeAgent>,
  mode: PermissionMode,
  during?: (session: AgentSession) => Effect.Effect<void, never, Scope.Scope>,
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
          { threadId: ThreadId.make("t"), cwd: CWD, permissionMode: mode },
        );
        const ended = yield* Deferred.make<void>();
        const fiber = yield* Stream.runForEach(session.events, (event) =>
          Effect.gen(function* () {
            events.push(event);
            if (event.type === "request") yield* session.respond(event.request.id, DENY);
            if (event.type === "turnEnd") yield* Deferred.succeed(ended, undefined);
          }),
        ).pipe(Effect.forkScoped);
        yield* session.send({ text: "go" });
        if (during !== undefined) yield* during(session);
        yield* Deferred.await(ended);
        yield* Fiber.interrupt(fiber);
        return events;
      }),
    ),
  );

const of = <T extends AgentEvent["type"]>(events: ReadonlyArray<AgentEvent>, type: T) =>
  events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type);

describe("ACP mode: the thread's mode is the only authority", () => {
  it("never takes on the agent's own mode: it says so, puts the agent back, and answers by the thread's", async () => {
    const agent = fakeAgent(async (a) => {
      a.report("edits");
      await a.settled();
      await a.ask(EDIT);
      a.report("default");
      a.report(42);
    });
    const events = await run(agent, "default");
    expect(of(events, "mode")).toEqual([]);
    expect(agent.answers).toEqual(["reject"]);
    expect(agent.setModes).toEqual(["default", "default"]);
    expect(of(events, "notice").map((each) => each.message)).toEqual([
      "Agent moved itself to its “edits” mode; Gram put it back in Ask, the thread's mode.",
    ]);
  });

  it("keeps the thread, the agent and Gram's answers on the person's pick when a report races it", async () => {
    const agent = fakeAgent(async (a) => {
      a.report("plan");
      await a.settled();
      agent.release();
      await a.settled();
      await a.ask(EDIT);
    });
    agent.hold("edits");
    const events = await run(agent, "default", (session) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
        yield* session.setMode("acceptEdits").pipe(Effect.forkScoped);
      }),
    );
    expect(of(events, "mode")).toEqual([{ type: "mode", mode: "acceptEdits" }]);
    expect(agent.setModes.at(-1)).toBe("edits");
    expect(agent.answers).toEqual(["allow"]);
  });

  it("sends one correction at a time, and stops a turn whose agent keeps leaving the thread's mode", async () => {
    const agent = fakeAgent(async (a) => {
      for (let i = 0; i < 200; i++) a.report(i % 2 === 0 ? "auto" : "edits");
      await a.settled();
    });
    const events = await run(agent, "default");
    expect(agent.peak()).toBe(1);
    expect(agent.setModes.length).toBeLessThanOrEqual(1 + ACP_LIMITS.modeCorrections);
    expect(of(events, "notice")).toHaveLength(ACP_LIMITS.modeCorrections + 1);
    expect(of(events, "notice").at(-1)?.message).toBe(
      "Agent kept leaving the thread's mode, so Gram stopped the turn.",
    );
    expect(of(events, "mode")).toEqual([]);
  });

  it("puts the agent back in the thread's mode before the next turn when a correction didn't take", async () => {
    let turns = 0;
    const agent = fakeAgent(async (a) => {
      turns += 1;
      if (turns > 1) return;
      agent.failOnce("default");
      a.report("auto");
      await a.settled();
    });
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const session = yield* openAcpSession(
            {
              binary: Effect.succeed("agent"),
              env: Effect.succeed({}),
              start: agent.start,
              newMessageId: () => MessageId.make("m1"),
            },
            SPEC,
            { threadId: ThreadId.make("t"), cwd: CWD, permissionMode: "default" },
          );
          const first = yield* Deferred.make<void>();
          const ends = yield* Deferred.make<void>();
          let seen = 0;
          yield* Stream.runForEach(session.events, (event) => {
            if (event.type !== "turnEnd") return Effect.void;
            seen += 1;
            return Deferred.succeed(seen === 1 ? first : ends, undefined);
          }).pipe(Effect.forkScoped);
          yield* session.send({ text: "one" });
          yield* Deferred.await(first);
          yield* session.send({ text: "two" });
          yield* Deferred.await(ends);
        }),
      ),
    );
    const prompts = agent.methods.flatMap((each, i) => (each === "session/prompt" ? [i] : []));
    expect(prompts).toHaveLength(2);
    expect(agent.methods.slice(prompts[0]! + 1, prompts[1])).toEqual([
      "set_mode default",
      "set_mode default",
    ]);
  });
});
