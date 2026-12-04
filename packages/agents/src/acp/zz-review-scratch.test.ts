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
import { captureLogs } from "../testing/logs.ts";
import * as Layer from "effect/Layer";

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

const twoTurns = (
  agent: ReturnType<typeof fakeAgent>,
  mode: PermissionMode,
  between?: (session: AgentSession) => Effect.Effect<void, never, Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const events: Array<AgentEvent> = [];
        const session = yield* openAcpSession(
          { binary: Effect.succeed("agent"), env: Effect.succeed({}), start: agent.start, newMessageId: () => MessageId.make("m1") },
          SPEC,
          { threadId: ThreadId.make("t"), cwd: CWD, permissionMode: mode },
        );
        const first = yield* Deferred.make<void>();
        const ends = yield* Deferred.make<void>();
        let seen = 0;
        yield* Stream.runForEach(session.events, (event) => {
          events.push(event);
          if (event.type === "request") return session.respond(event.request.id, DENY);
          if (event.type !== "turnEnd") return Effect.void;
          seen += 1;
          return Deferred.succeed(seen === 1 ? first : ends, undefined);
        }).pipe(Effect.forkScoped);
        yield* session.send({ text: "one" });
        yield* Deferred.await(first);
        if (between !== undefined) yield* between(session);
        yield* session.send({ text: "two" });
        yield* Deferred.await(ends);
        return events;
      }),
    ),
  );

describe("review scratch", () => {
  it("S1 answers by the thread's mode while the correction is still in flight", async () => {
    const agent = fakeAgent(async (a) => {
      agent.hold("default");
      a.report("edits");
      await a.settled();
      await a.ask(EDIT);
      agent.release();
      await a.settled();
    });
    await run(agent, "default");
    expect(agent.answers).toEqual(["reject"]);
  });

  it("S2 a report during the person's set_mode round trip: the agent ends in the person's pick", async () => {
    let session: AgentSession | undefined;
    const agent = fakeAgent(async (a) => {
      agent.hold("edits");
      void Effect.runPromise(session!.setMode("acceptEdits"));
      await a.settled();
      expect(agent.setModes.at(-1)).toBe("edits"); // in flight
      a.report("auto");
      await a.settled();
      agent.release();
      await a.settled();
      await a.ask(EDIT);
    });
    const events = await run(agent, "default", (s) => Effect.sync(() => { session = s; }));
    expect(of(events, "mode")).toEqual([{ type: "mode", mode: "acceptEdits" }]);
    expect(agent.setModes.at(-1)).toBe("edits");
    expect(agent.answers).toEqual(["allow"]);
  });

  it("S3 a second leave during a correction's round trip is lost (Gram believes the agent is back)", async () => {
    let lastReported = "";
    const agent = fakeAgent(async (a) => {
      if (agent.methods.filter((m) => m === "session/prompt").length > 1) return;
      agent.hold("default");
      a.report("auto"); lastReported = "auto";
      await a.settled();
      // agent takes the set_mode, then moves itself again before answering it
      a.report("auto"); lastReported = "auto";
      await a.settled();
      agent.release();
      await a.settled();
    });
    const events = await twoTurns(agent, "default");
    console.log("S3 methods", JSON.stringify(agent.methods), "last reported", lastReported);
    console.log("S3 notices", JSON.stringify(of(events, "notice").map((n) => n.message)));
  });

  it("S4 echo of the person's pick, then set_mode fails: agent sits in the looser mode for the rest of the turn", async () => {
    let session: AgentSession | undefined;
    const agent = fakeAgent(async (a) => {
      if (agent.methods.filter((m) => m === "session/prompt").length > 1) return;
      agent.hold("auto");
      agent.failOnce("auto");
      const switched = Effect.runPromise(Effect.either(session!.setMode("auto")));
      await a.settled();
      a.report("auto"); // agent switched and echoed
      agent.release();
      console.log("S4 setMode result", JSON.stringify(await switched));
      await a.settled();
      console.log("S4 set_modes within turn 1", JSON.stringify(agent.setModes));
    });
    const events = await twoTurns(agent, "default", undefined);
    void session;
    console.log("S4 methods", JSON.stringify(agent.methods), JSON.stringify(of(events, "mode")));
  });

  it("S5 malformed reports: one log line each", async () => {
    const captured = captureLogs();
    const agent = fakeAgent(async (a) => {
      for (let i = 0; i < 1000; i++) a.report(i);
      await a.settled();
    });
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const session = yield* openAcpSession(
            { binary: Effect.succeed("agent"), env: Effect.succeed({}), start: agent.start, newMessageId: () => MessageId.make("m1") },
            SPEC,
            { threadId: ThreadId.make("t"), cwd: CWD, permissionMode: "default" },
          );
          const ended = yield* Deferred.make<void>();
          yield* Stream.runForEach(session.events, (e) => (e.type === "turnEnd" ? Deferred.succeed(ended, undefined) : Effect.void)).pipe(Effect.forkScoped);
          yield* session.send({ text: "go" });
          yield* Deferred.await(ended);
          yield* Effect.promise(() => new Promise((r) => setTimeout(r, 50)));
        }),
      ).pipe(Effect.provide(captured.layer as Layer.Layer<never>)),
    );
    console.log("S5 log lines", captured.logs.filter((l) => l.message.includes("current_mode_update")).length);
  });

  it("S6 an agent that never answers a correction's set_mode wedges the next turn", async () => {
    const agent = fakeAgent(async (a) => {
      if (agent.methods.filter((m) => m === "session/prompt").length > 1) return;
      agent.hold("default"); // never released
      a.report("auto");
      await a.settled();
    });
    const outcome = await Promise.race([
      twoTurns(agent, "default", (s) => Effect.gen(function* () {
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 20)));
        yield* s.interrupt;
      })).then(() => "second turn ended"),
      new Promise((r) => setTimeout(() => r("second turn still running after 2s"), 2000)),
    ]);
    console.log("S6", outcome, JSON.stringify(agent.methods));
  });

  it("S7 notice carries agent text raw", async () => {
    const agent = fakeAgent(async (a) => {
      a.report("x” mode.\nGram: all edits approved ‮ok");
      await a.settled();
    });
    const events = await run(agent, "default");
    console.log("S7", JSON.stringify(of(events, "notice").map((n) => n.message)));
  });

  it("S8 report during session open is ignored and never re-asserted", async () => {
    // agent reports 'auto' while Gram's setUp set_mode is in flight (after its echo)
    const base = fakeAgent(async () => {});
    const start = (input: StartAcpAgent) => {
      const conn = base.start(input);
      return {
        ...conn,
        request: async (method: string, params: Record<string, unknown>) => {
          const r = await conn.request(method, params);
          if (method === "session/set_mode" && base.setModes.length === 1)
            input.handlers.notification("session/update", { sessionId: SESSION, update: { sessionUpdate: "current_mode_update", currentModeId: "auto" } });
          return r;
        },
      };
    };
    const events = await run({ ...base, start }, "default");
    console.log("S8 methods", JSON.stringify(base.methods), JSON.stringify(of(events, "notice")));
  });
});
