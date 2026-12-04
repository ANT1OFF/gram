import {
  MessageId,
  ThreadId,
  type AgentEvent,
  type PermissionMode,
  type QuestionRequest,
  type RequestAnswer,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vitest";

import type { AgentSession, OpenSessionOptions } from "../host.ts";
import type { AcpAgentSpec } from "./agent.ts";
import type { AcpConnection, AcpHandlers, StartAcpAgent } from "./connection.ts";
import { commandsOf } from "./content.ts";
import { FORM_LIMITS } from "./elicitation.ts";
import { type Json, record, text } from "./json.ts";
import { makeAcpMapper } from "./mapper.ts";
import { openAcpSession } from "./session.ts";

const SESSION = "s1";

/** An agent whose every call Gram would allow on its own, as in Bypass. */
const SPEC: AcpAgentSpec = {
  kind: "antigravity",
  name: "Agent",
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
      agentName: "Agent",
      sessionId,
      newMessageId,
      toolOf: (update) => ({ name: text(update["title"]) ?? "tool", input: {} }),
      outputOf: () => "",
      refusal: "Declined.",
      log,
    }),
  autoAnswer: () => "allow",
  modeIdFor: () => "default",
  sessionParams: () => ({}),
  instructionsMeta: () => ({}),
  transcriptToolName: () => "tool",
  setUp: () => Effect.succeed({ model: "m", setMode: async () => {}, setModel: () => Effect.void }),
};

const FORM = {
  sessionId: SESSION,
  mode: "form",
  message: "Which port?",
  requestedSchema: {
    type: "object",
    properties: { port: { type: "string", title: "Port" } },
    required: ["port"],
  },
};

const EDIT = {
  sessionId: SESSION,
  toolCall: { toolCallId: "e1", title: "Edit", kind: "edit" },
  options: [
    { optionId: "allow", kind: "allow_once" },
    { optionId: "reject", kind: "reject_once" },
  ],
};

interface Asked {
  readonly answer: Promise<unknown>;
  readonly settled: () => unknown;
}

const track = (answer: Promise<unknown>): Asked => {
  let result: unknown = "pending";
  answer.then(
    (value) => {
      result = value;
    },
    (error: unknown) => {
      result = { error: record(error)["code"] };
    },
  );
  return { answer, settled: () => result };
};

/**
 * A stand-in agent. Each prompt waits until `finishTurn`; `form` asks a form and `ask` an approval,
 * each tracked until the client answers. `exit` ends its process; `onStop` runs as Gram stops it.
 */
const fakeAgent = () => {
  let handlers: AcpHandlers | undefined;
  let initialize: Json | undefined;
  let finishTurn: (() => void) | undefined;
  let exit: ((reason: string) => void) | undefined;
  const ended = new Promise<string>((resolve) => {
    exit = resolve;
  });
  const notified: Array<string> = [];
  let onStop: (() => void) | undefined;
  const start = (input: StartAcpAgent): AcpConnection => {
    handlers = input.handlers;
    return {
      request: async (method, params) => {
        if (method === "initialize") {
          initialize = params;
          return {};
        }
        if (method === "session/new") return { sessionId: SESSION };
        if (method === "session/prompt") {
          await new Promise<void>((resolve) => {
            finishTurn = resolve;
          });
          return { stopReason: "end_turn" };
        }
        return {};
      },
      notify: (method) => {
        notified.push(method);
      },
      ended,
      pid: 1,
      stop: async () => {
        onStop?.();
      },
    };
  };
  return {
    start,
    notified,
    initialize: () => initialize,
    form: (params: Json = {}) =>
      track(handlers!.request("elicitation/create", { ...FORM, ...params })),
    ask: () => track(handlers!.request("session/request_permission", EDIT)),
    finishTurn: () => finishTurn?.(),
    exit: (reason: string) => exit?.(reason),
    stopping: (run: () => void) => {
      onStop = run;
    },
  };
};

type Agent = ReturnType<typeof fakeAgent>;

const tick = Effect.promise(async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
});

const cards = (events: ReadonlyArray<AgentEvent>) =>
  events.flatMap((event) =>
    event.type === "request" && event.request.kind === "question" ? [event.request] : [],
  );

const approvals = (events: ReadonlyArray<AgentEvent>) =>
  events.flatMap((event) =>
    event.type === "request" && event.request.kind === "approval" ? [event.request] : [],
  );

const sendAnswer = (card: QuestionRequest, port: string, choice = "Send"): RequestAnswer => ({
  kind: "question",
  answers: Object.fromEntries(
    card.questions.map((q, i) => [q.question, i === card.questions.length - 1 ? [choice] : [port]]),
  ),
});

const ALLOW: RequestAnswer = { kind: "approval", decision: "allow", scope: "once" };

const CANCEL = { action: "cancel" };

const inSession = <A>(
  agent: Agent,
  body: (
    session: AgentSession,
    events: Array<AgentEvent>,
  ) => Effect.Effect<A, unknown, Scope.Scope>,
  open: Partial<OpenSessionOptions> = {},
  spec: AcpAgentSpec = SPEC,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { personAnswersForms = true, ...rest } = open;
        const session = yield* openAcpSession(
          {
            binary: Effect.succeed("agent"),
            env: Effect.succeed({}),
            start: agent.start,
            newMessageId: () => MessageId.make("m1"),
          },
          spec,
          {
            threadId: ThreadId.make("t"),
            cwd: "/work",
            permissionMode: "default",
            ...(personAnswersForms ? { personAnswersForms } : {}),
            ...rest,
          },
        );
        const events: Array<AgentEvent> = [];
        yield* Stream.runForEach(session.events, (event) =>
          Effect.sync(() => events.push(event)),
        ).pipe(Effect.forkScoped);
        return yield* body(session, events);
      }),
    ),
  );

const turn = (session: AgentSession) => Effect.andThen(session.send({ text: "go" }), tick);

describe("an ACP agent's forms", () => {
  it("are offered only where the control plane lets only a person answer them", async () => {
    const offered = (open: Partial<OpenSessionOptions>, spec: AcpAgentSpec = SPEC) => {
      const agent = fakeAgent();
      return inSession(agent, () => Effect.sync(() => agent.initialize()), open, spec).then(
        (sent) => record(record(sent)["clientCapabilities"])["elicitation"],
      );
    };
    expect(await offered({})).toEqual({ form: {} });
    expect(await offered({ personAnswersForms: false })).toBeUndefined();
    expect(await offered({ noBlockingAsk: true })).toBeUndefined();
    expect(
      await offered({}, { ...SPEC, capabilities: { ...SPEC.capabilities, userQuestions: false } }),
    ).toBeUndefined();
  });

  it("refuses a form it never offered, a URL request and another session's form", async () => {
    const agent = fakeAgent();
    const [unoffered] = await inSession(
      agent,
      (session, events) =>
        Effect.gen(function* () {
          yield* turn(session);
          const asked = agent.form();
          yield* tick;
          return [asked.settled(), cards(events)] as const;
        }),
      { personAnswersForms: false },
    );
    expect(unoffered).toEqual({ error: -32602 });

    const other = fakeAgent();
    const results = await inSession(other, (session, events) =>
      Effect.gen(function* () {
        yield* turn(session);
        const url = other.form({ mode: "url", url: "https://example.com", elicitationId: "x" });
        const foreign = other.form({ sessionId: "child" });
        yield* tick;
        return { url: url.settled(), foreign: foreign.settled(), cards: cards(events) };
      }),
    );
    expect(results).toEqual({ url: { error: -32602 }, foreign: { error: -32602 }, cards: [] });
  });

  it("asks the person in every mode, Bypass included, and takes no approval for an answer", async () => {
    const modes: ReadonlyArray<PermissionMode> = [
      "default",
      "acceptEdits",
      "plan",
      "auto",
      "dontAsk",
      "bypassPermissions",
    ];
    for (const permissionMode of modes) {
      const agent = fakeAgent();
      const seen = await inSession(
        agent,
        (session, events) =>
          Effect.gen(function* () {
            yield* turn(session);
            const asked = agent.form();
            yield* tick;
            const [card] = cards(events);
            const refused = yield* Effect.flip(session.respond(card!.id, ALLOW));
            yield* tick;
            const before = asked.settled();
            yield* session.respond(card!.id, sendAnswer(card!, "2525"));
            yield* tick;
            return { card, refused: refused.message, before, after: asked.settled() };
          }),
        { permissionMode },
      );
      expect(seen.card?.personOnly, permissionMode).toBe(true);
      expect(seen.refused, permissionMode).toBe("Agent asked for a form, not an approval.");
      expect(seen.before, permissionMode).toBe("pending");
      expect(seen.after, permissionMode).toEqual({
        action: "accept",
        content: { port: "2525" },
      });
    }
  });

  it("takes no form answer for an approval", async () => {
    const agent = fakeAgent();
    const seen = await inSession(
      agent,
      (session, events) =>
        Effect.gen(function* () {
          yield* turn(session);
          const asked = agent.ask();
          yield* tick;
          const [card] = approvals(events);
          const refused = yield* Effect.flip(
            session.respond(card!.id, { kind: "question", answers: {} }),
          );
          return { refused: refused.message, settled: asked.settled() };
        }),
      {},
      { ...SPEC, autoAnswer: () => undefined },
    );
    expect(seen).toEqual({
      refused: "Agent asked for an approval, not a form.",
      settled: "pending",
    });
  });

  it("sends the person's decline", async () => {
    const agent = fakeAgent();
    const settled = await inSession(agent, (session, events) =>
      Effect.gen(function* () {
        yield* turn(session);
        const asked = agent.form();
        yield* tick;
        const [card] = cards(events);
        yield* session.respond(card!.id, sendAnswer(card!, "", "Decline"));
        yield* tick;
        return asked.settled();
      }),
    );
    expect(settled).toEqual({ action: "decline" });
  });

  it("carries a field-less form's message apart from Gram's step", async () => {
    const agent = fakeAgent();
    const card = await inSession(agent, (session, events) =>
      Effect.gen(function* () {
        yield* turn(session);
        agent.form({ message: "Deploy now?", requestedSchema: { type: "object", properties: {} } });
        yield* tick;
        return cards(events)[0];
      }),
    );
    expect(card).toMatchObject({
      formMessage: "Deploy now?",
      questions: [{ question: "Continue Agent's form, or decline it?" }],
    });
  });

  it("cancels a form still open when the turn ends, and one asked after it", async () => {
    const agent = fakeAgent();
    const seen = await inSession(agent, (session, events) =>
      Effect.gen(function* () {
        yield* turn(session);
        const asked = agent.form();
        yield* tick;
        const [card] = cards(events);
        agent.finishTurn();
        yield* tick;
        const late = agent.form();
        yield* tick;
        return {
          asked: asked.settled(),
          late: late.settled(),
          cards: cards(events).length,
          resolved: events.some(
            (event) => event.type === "requestResolved" && event.requestId === card!.id,
          ),
          answer: (yield* Effect.flip(session.respond(card!.id, sendAnswer(card!, "1")))).message,
        };
      }),
    );
    expect(seen).toEqual({
      asked: CANCEL,
      late: CANCEL,
      cards: 1,
      resolved: true,
      answer: "Agent isn't asking that now.",
    });
  });

  it("cancels open forms on interrupt, and one asked while the turn stops", async () => {
    const agent = fakeAgent();
    const seen = await inSession(agent, (session) =>
      Effect.gen(function* () {
        yield* turn(session);
        const asked = agent.form();
        yield* tick;
        yield* session.interrupt;
        yield* tick;
        const late = agent.form();
        yield* tick;
        return { asked: asked.settled(), late: late.settled(), notified: agent.notified };
      }),
    );
    expect(seen).toEqual({ asked: CANCEL, late: CANCEL, notified: ["session/cancel"] });
  });

  it("cancels open forms on close, and one asked while Gram stops the agent", async () => {
    const agent = fakeAgent();
    let late: Asked | undefined;
    agent.stopping(() => {
      late = agent.form();
    });
    const asked = await inSession(agent, (session) =>
      Effect.gen(function* () {
        yield* turn(session);
        const form = agent.form();
        yield* tick;
        expect(form.settled()).toBe("pending");
        return form;
      }),
    );
    await Effect.runPromise(tick);
    expect(asked.settled()).toEqual(CANCEL);
    expect(late?.settled()).toEqual(CANCEL);
  });

  it("withdraws open forms when the agent's process ends, and takes none after", async () => {
    const agent = fakeAgent();
    const seen = await inSession(agent, (session, events) =>
      Effect.gen(function* () {
        yield* turn(session);
        const asked = agent.form();
        yield* tick;
        const [card] = cards(events);
        agent.exit("gone");
        yield* tick;
        const late = agent.form();
        yield* tick;
        return {
          asked: asked.settled(),
          late: late.settled(),
          cards: cards(events).length,
          answer: (yield* Effect.flip(session.respond(card!.id, sendAnswer(card!, "1")))).message,
        };
      }),
    );
    expect(seen).toEqual({
      asked: CANCEL,
      late: CANCEL,
      cards: 1,
      answer: "Agent isn't asking that now.",
    });
  });

  it("cancels a form asked outside a turn", async () => {
    const agent = fakeAgent();
    const seen = await inSession(agent, (_session, events) =>
      Effect.gen(function* () {
        const asked = agent.form();
        yield* tick;
        return { asked: asked.settled(), cards: cards(events).length };
      }),
    );
    expect(seen).toEqual({ asked: CANCEL, cards: 0 });
  });

  it("keeps at most so many forms open, and asks at most so many a turn", async () => {
    const agent = fakeAgent();
    const seen = await inSession(agent, (session, events) =>
      Effect.gen(function* () {
        yield* turn(session);
        const open = Array.from({ length: FORM_LIMITS.open + 1 }, () => agent.form());
        yield* tick;
        const atOnce = open.map((each) => each.settled());
        for (const card of cards(events)) yield* session.respond(card.id, sendAnswer(card, "1"));
        let asked = FORM_LIMITS.open;
        while (asked < FORM_LIMITS.perTurn) {
          agent.form();
          yield* tick;
          const card = cards(events).at(-1)!;
          yield* session.respond(card.id, sendAnswer(card, "1"));
          asked += 1;
        }
        const over = agent.form();
        yield* tick;
        const shown = cards(events).length;
        agent.finishTurn();
        yield* tick;
        yield* turn(session);
        const next = agent.form();
        yield* tick;
        return { atOnce, over: over.settled(), shown, next: next.settled() };
      }),
    );
    expect(seen.atOnce.filter((each) => each === "pending")).toHaveLength(FORM_LIMITS.open);
    expect(seen.atOnce.at(-1)).toEqual(CANCEL);
    expect(seen.over).toEqual(CANCEL);
    expect(seen.shown).toBe(FORM_LIMITS.perTurn);
    expect(seen.next).toBe("pending");
  });
});
