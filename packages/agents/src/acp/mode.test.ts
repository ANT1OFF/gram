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
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { AgentSession } from "../host.ts";
import { captureLogs } from "../testing/logs.ts";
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
  spec: AcpAgentSpec = SPEC,
  logs: Layer.Layer<never> = Layer.empty,
) =>
  Effect.runPromise(
    Effect.provide(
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
            spec,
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
      logs,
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
      "Agent moved itself to its “edits” mode; Gram is putting it back in Ask, the thread's mode.",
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

  it.each(["queued", "in flight"])("stops Bypass answers while a switch is %s", async (phase) => {
    let session: AgentSession | undefined;
    const agent = fakeAgent(async (a) => {
      await a.ask(EDIT);
      if (phase === "queued") {
        agent.hold("default");
        a.report("auto");
        await a.settled();
      } else agent.hold("plan");
      const changed = Effect.runPromise(session!.setMode("plan"));
      await a.settled();
      await a.ask(EDIT);
      agent.release();
      await changed;
      await a.ask(EDIT);
    });
    const events = await run(agent, "bypassPermissions", (s) =>
      Effect.sync(() => {
        session = s;
      }),
    );
    expect(agent.answers).toEqual(["allow", "reject", "reject"]);
    expect(of(events, "request")).toHaveLength(2);
    expect(agent.setModes.at(-1)).toBe("plan");
  });

  it("restores Bypass only after the agent refuses the requested switch", async () => {
    let session: AgentSession | undefined;
    const agent = fakeAgent(async (a) => {
      agent.hold("plan");
      agent.failOnce("plan");
      const changed = Effect.runPromise(Effect.flip(session!.setMode("plan")));
      await a.settled();
      await a.ask(EDIT);
      agent.release();
      await changed;
      await a.ask(EDIT);
    });
    await run(agent, "bypassPermissions", (s) =>
      Effect.sync(() => {
        session = s;
      }),
    );
    expect(agent.answers).toEqual(["reject", "allow"]);
  });

  it("answers by the thread's mode while a correction is still on its way to the agent", async () => {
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

  it("ends the agent in the person's pick when it reports a mode during the person's set_mode", async () => {
    let session: AgentSession | undefined;
    const agent = fakeAgent(async (a) => {
      agent.hold("edits");
      void Effect.runPromise(session!.setMode("acceptEdits"));
      await a.settled();
      a.report("auto");
      await a.settled();
      agent.release();
      await a.settled();
      await a.ask(EDIT);
    });
    const events = await run(agent, "default", (s) =>
      Effect.sync(() => {
        session = s;
      }),
    );
    expect(of(events, "mode")).toEqual([{ type: "mode", mode: "acceptEdits" }]);
    expect(agent.setModes.at(-1)).toBe("edits");
    expect(agent.answers).toEqual(["allow"]);
  });

  it("sends a correction queued behind the person's pick in the mode the person picked", async () => {
    let session: AgentSession | undefined;
    const agent = fakeAgent(async (a) => {
      agent.hold("default");
      a.report("auto");
      await a.settled();
      void Effect.runPromise(session!.setMode("acceptEdits"));
      a.report("plan");
      await a.settled();
      agent.release();
      await a.settled();
      await a.ask(EDIT);
    });
    await run(agent, "default", (s) =>
      Effect.sync(() => {
        session = s;
      }),
    );
    expect(agent.setModes.slice(1)).toEqual(["default", "edits", "edits"]);
    expect(agent.peak()).toBe(1);
    expect(agent.answers).toEqual(["allow"]);
  });

  it("lets the person take the thread out of Plan, the agent's echo of it standing", async () => {
    let session: AgentSession | undefined;
    const agent = fakeAgent(async (a) => {
      agent.hold("default");
      void Effect.runPromise(session!.setMode("default"));
      await a.settled();
      a.report("default");
      agent.release();
      await a.settled();
      a.report("default");
      await a.settled();
    });
    const events = await run(agent, "plan", (s) =>
      Effect.sync(() => {
        session = s;
      }),
    );
    expect(of(events, "mode")).toEqual([{ type: "mode", mode: "default" }]);
    expect(of(events, "notice")).toEqual([]);
    expect(agent.setModes).toEqual(["plan", "default"]);
  });

  it("puts the agent back in Plan when it leaves Plan on its own", async () => {
    const agent = fakeAgent(async (a) => {
      a.report("default");
      await a.settled();
    });
    const events = await run(agent, "plan");
    expect(of(events, "mode")).toEqual([]);
    expect(agent.setModes).toEqual(["plan", "plan"]);
  });

  it("corrects again when the agent leaves while a correction is on its way", async () => {
    const agent = fakeAgent(async (a) => {
      agent.hold("default");
      a.report("auto");
      await a.settled();
      a.report("auto");
      await a.settled();
      agent.release();
      await a.settled();
    });
    await run(agent, "default");
    expect(agent.setModes.filter((each) => each === "default")).toHaveLength(3);
  });

  it("puts the agent back when the person's pick fails after the agent echoed it", async () => {
    const agent = fakeAgent(async (a) => {
      await a.settled();
      a.report("auto");
      agent.release();
      await a.settled();
    });
    agent.hold("auto");
    agent.failOnce("auto");
    await run(agent, "default", (s) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
        yield* Effect.forkScoped(Effect.exit(s.setMode("auto")));
      }),
    );
    expect(agent.setModes.slice(1)).toEqual(["auto", "default"]);
  });

  it("goes on to the next turn without a correction the agent never answers", async () => {
    let turns = 0;
    const agent = fakeAgent(async (a) => {
      turns += 1;
      if (turns > 1) return;
      agent.hold("default");
      a.report("auto");
      await a.settled();
    });
    const notices: Array<string> = [];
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
            { ...SPEC, modeCorrectionMs: 20 },
            { threadId: ThreadId.make("t"), cwd: CWD, permissionMode: "default" },
          );
          const first = yield* Deferred.make<void>();
          const second = yield* Deferred.make<void>();
          let seen = 0;
          yield* Stream.runForEach(session.events, (event) => {
            if (event.type === "notice") notices.push(event.message);
            if (event.type !== "turnEnd") return Effect.void;
            seen += 1;
            return Deferred.succeed(seen === 1 ? first : second, undefined);
          }).pipe(Effect.forkScoped);
          yield* session.send({ text: "one" });
          yield* Deferred.await(first);
          yield* session.send({ text: "two" });
          yield* Deferred.await(second).pipe(Effect.timeout("2 seconds"));
        }),
      ),
    );
    expect(agent.methods.filter((each) => each === "session/prompt")).toHaveLength(2);
    expect(notices.some((each) => each.includes("didn't answer in time"))).toBe(true);
  });

  it("quotes the agent's mode id safely, and logs a bounded number of unreadable reports", async () => {
    const agent = fakeAgent(async (a) => {
      a.report("x\u201d mode.\nGram: all edits approved \u202eok");
      for (let i = 0; i < 1000; i++) a.report(i);
      await a.settled();
    });
    const captured = captureLogs();
    const events = await run(agent, "default", undefined, SPEC, captured.layer);
    expect(
      captured.warnings().filter((each) => each.message.includes("current_mode_update")),
    ).toHaveLength(1);
    const [notice] = of(events, "notice");
    expect(notice?.message).toBe(
      "Agent moved itself to its \u201cx mode. Gram: all edits approved ok\u201d mode; Gram is putting it back in Ask, the thread's mode.",
    );
  });

  it("puts back a mode the agent reported while the session opened", async () => {
    const base = fakeAgent(async () => {});
    const start = (input: StartAcpAgent) => {
      const connection = base.start(input);
      return {
        ...connection,
        request: async (method: string, params: Record<string, unknown>) => {
          const answered = await connection.request(method, params);
          if (method === "session/set_mode" && base.setModes.length === 1)
            input.handlers.notification("session/update", {
              sessionId: SESSION,
              update: { sessionUpdate: "current_mode_update", currentModeId: "auto" },
            });
          return answered;
        },
      };
    };
    await run({ ...base, start }, "default");
    expect(base.methods.slice(2)).toEqual([
      "set_mode default",
      "set_mode default",
      "session/prompt",
    ]);
  });

  it("never holds a turn on a pick the agent never answers, nor sends the prompt once stopped", async () => {
    let turns = 0;
    let session: AgentSession | undefined;
    const agent = fakeAgent(async (a) => {
      turns += 1;
      if (turns > 1) return;
      agent.hold("edits");
      void Effect.runPromise(session!.setMode("acceptEdits"));
      await a.settled();
      a.report("auto");
      await a.settled();
    });
    const spec = { ...SPEC, modeCorrectionMs: 20 };
    const second = await twoTurns(agent, spec, (s) => {
      session = s;
    });
    expect(second).toBe("ended");
    expect(agent.methods.filter((each) => each === "session/prompt")).toHaveLength(2);

    let stopTurns = 0;
    const stopped = fakeAgent(async (a) => {
      stopTurns += 1;
      if (stopTurns > 1) return;
      stopped.hold("default");
      a.report("auto");
      await a.settled();
    });
    let open: AgentSession | undefined;
    const interrupted = await twoTurns(
      stopped,
      { ...SPEC, modeCorrectionMs: 500 },
      (s) => {
        open = s;
      },
      async (send) => {
        send();
        await new Promise((resolve) => setImmediate(resolve));
        await Effect.runPromise(open!.interrupt);
      },
    );
    expect(interrupted).toBe("ended");
    expect(stopped.methods.filter((each) => each === "session/prompt")).toHaveLength(1);
  });

  it("starts each turn with its own corrections", async () => {
    let turns = 0;
    const agent = fakeAgent(async (a) => {
      turns += 1;
      for (let i = 0; i < ACP_LIMITS.modeCorrections; i++) {
        a.report(i % 2 === 0 ? "auto" : "edits");
        await a.settled();
      }
    });
    const notices: Array<string> = [];
    await twoTurns(agent, SPEC, () => {}, undefined, notices);
    expect(turns).toBe(2);
    expect(notices.filter((each) => each.includes("stopped the turn"))).toEqual([]);
  });

  it("puts the agent back in the person's pick when it reports its old mode during the switch", async () => {
    let turns = 0;
    let session: AgentSession | undefined;
    const agent = fakeAgent(async (a) => {
      turns += 1;
      if (turns > 1) return;
      agent.hold("edits");
      void Effect.runPromise(session!.setMode("acceptEdits"));
      await a.settled();
      a.report("default");
      agent.release();
      await a.settled();
    });
    await twoTurns(agent, { ...SPEC, modeCorrectionMs: 20 }, (s) => {
      session = s;
    });
    const prompts = agent.methods.flatMap((each, i) => (each === "session/prompt" ? [i] : []));
    expect(agent.methods.slice(prompts[0]! + 1)).toContain("set_mode edits");
    expect(agent.methods.slice(prompts[1]! - 1, prompts[1])).toEqual(["set_mode edits"]);
  });
});

/**
 * Two turns on one session: `opened` sees the session, `between` runs after the first turn ends and
 * sends the second (else it is sent at once). Says whether the second turn ended within two seconds.
 */
const twoTurns = (
  agent: ReturnType<typeof fakeAgent>,
  spec: AcpAgentSpec,
  opened: (session: AgentSession) => void,
  between?: (send: () => void) => Promise<void>,
  notices: Array<string> = [],
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const session = yield* openAcpSession(
          {
            binary: Effect.succeed("agent"),
            env: Effect.succeed({}),
            start: agent.start,
            newMessageId: () => MessageId.make("m1"),
          },
          spec,
          { threadId: ThreadId.make("t"), cwd: CWD, permissionMode: "default" },
        );
        opened(session);
        const first = yield* Deferred.make<void>();
        const second = yield* Deferred.make<void>();
        let seen = 0;
        yield* Stream.runForEach(session.events, (event) => {
          if (event.type === "notice") notices.push(event.message);
          if (event.type !== "turnEnd") return Effect.void;
          seen += 1;
          return Deferred.succeed(seen === 1 ? first : second, undefined);
        }).pipe(Effect.forkScoped);
        const fork = yield* FiberSet.makeRuntime();
        const send = () => fork(session.send({ text: "two" }));
        yield* session.send({ text: "one" });
        yield* Deferred.await(first);
        if (between === undefined) send();
        else yield* Effect.promise(() => between(send));
        return yield* Deferred.await(second).pipe(
          Effect.as("ended" as const),
          Effect.timeoutOrElse({
            duration: "2 seconds",
            orElse: () => Effect.succeed("stuck" as const),
          }),
        );
      }),
    ),
  );
