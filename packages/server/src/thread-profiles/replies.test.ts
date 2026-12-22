// How a thread whose profile has it send its answers is given the tool and reminded to use it,
// over the runtime and the fake agent.
import { describe, expect, it } from "@effect/vitest";
import {
  MESSAGE_USER,
  MESSAGE_USER_TOOL,
  REPLY_REMINDER,
  type AgentEvent,
  type GramUIMessageChunk,
  type MessageId,
  type OrchestrationDigest,
  type ThreadProfileBinding,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl, type FakeSession } from "../runtime/fake-agent.ts";
import { replyStart, RuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { ReplyRemindersLive } from "./replies.ts";

const TestLayer = ReplyRemindersLive.pipe(Layer.provideMerge(RuntimeTestLayer));

const SENDS: ThreadProfileBinding = { charter: "Help.", replies: "sent" };

const createAsked = (profile: ThreadProfileBinding | undefined) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const fake = yield* FakeAgentControl;
    const thread = yield* runtimes.create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
      ...(profile === undefined ? {} : { profile }),
      input: { text: "How many?" },
    });
    const session = yield* waitFor(
      "the first send",
      fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
    );
    return { thread, session };
  });

const call = (toolName: string, input: unknown): ReadonlyArray<GramUIMessageChunk> => {
  const toolCallId = `${toolName}-call`;
  return [
    { type: "tool-input-available", toolCallId, toolName, input, dynamic: true },
    { type: "tool-output-available", toolCallId, output: "ok", dynamic: true },
  ];
};
const words = (text: string): ReadonlyArray<GramUIMessageChunk> => [
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: text },
  { type: "text-end", id: "t" },
];
const LOOK = call("mcp__crm__search", { query: "customers" });

let made = 0;
/** A turn that streams `chunks` as its reply and ends by itself, or as `reason` says. */
const turn = (
  session: FakeSession,
  chunks: ReadonlyArray<GramUIMessageChunk>,
  reason: "completed" | "interrupted" | "error" = "completed",
  opened: "by the prompt" | "by the agent" = "by the prompt",
) => {
  const id = `reply-${++made}` as MessageId;
  const start: GramUIMessageChunk =
    opened === "by the prompt"
      ? replyStart(id)
      : {
          type: "start",
          messageId: id,
          messageMetadata: { agent: "claude", initiator: "agent" },
        };
  const all: ReadonlyArray<GramUIMessageChunk> = [start, ...chunks, { type: "finish" }];
  return session.emit(
    ...all.map((chunk): AgentEvent => ({ type: "chunk", messageId: id, chunk })),
    { type: "turnEnd", reason },
    { type: "status", status: "idle" },
  );
};

const sent = (session: FakeSession) => session.sent.map((input) => input.text);
const settle = Effect.gen(function* () {
  for (let i = 0; i < 200; i++) yield* Effect.yieldNow;
});

describe("a thread that sends its answers", () => {
  it.effect("alone is offered message_user, and is told how to answer", () =>
    Effect.gen(function* () {
      const registry = yield* AppToolRegistry;
      const plain = yield* createAsked({ charter: "Help." });
      const sends = yield* createAsked(SENDS);
      const offered = (thread: typeof plain.thread) =>
        registry
          .boundFor(thread.id)
          .pipe(
            Effect.map((bound) =>
              bound
                .forTransport(thread.id, "plain")
                .some((tool) => tool.descriptor.name === MESSAGE_USER_TOOL),
            ),
          );
      expect(yield* offered(plain.thread)).toBe(false);
      expect(yield* offered(sends.thread)).toBe(true);

      expect(plain.session.options.instructions).not.toContain(MESSAGE_USER_TOOL);
      expect(sends.session.options.instructions).toContain(MESSAGE_USER_TOOL);
      const message = { text: "Twelve." };
      yield* Effect.flip(plain.session.callTool(MESSAGE_USER_TOOL, message));
      expect(yield* sends.session.callTool(MESSAGE_USER_TOOL, message)).toEqual({ sent: true });
      yield* Effect.flip(sends.session.callTool(MESSAGE_USER_TOOL, { text: "  " }));
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("is reminded once when it stops without a word", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const { thread, session } = yield* createAsked(SENDS);
      yield* turn(session, LOOK);
      yield* waitFor(
        "the reminder",
        Effect.sync(() => session.sent.length === 2),
      );
      expect(sent(session)).toEqual(["How many?", REPLY_REMINDER]);
      const prompts = (yield* store.listMessages(thread.id)).filter((m) => m.role === "user");
      expect(prompts.at(-1)?.metadata?.author).toBe("server");

      yield* turn(session, LOOK);
      yield* settle;
      expect(session.sent).toHaveLength(2);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("is reminded again for a later question it leaves unanswered", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { thread, session } = yield* createAsked(SENDS);
      yield* turn(session, [
        ...call(MESSAGE_USER, { text: "On it.", more: true }),
        ...call("mcp__crm__search", {}),
      ]);
      yield* waitFor(
        "the first reminder",
        Effect.sync(() => session.sent.length === 2),
      );
      yield* turn(session, call(MESSAGE_USER, { text: "Twelve." }));
      yield* settle;
      yield* runtimes.send(thread.id, { text: "And last year?" });
      yield* turn(session, LOOK);
      yield* waitFor(
        "the second reminder",
        Effect.sync(() => session.sent.length === 4),
      );
      expect(sent(session)).toEqual([
        "How many?",
        REPLY_REMINDER,
        "And last year?",
        REPLY_REMINDER,
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  const quiet: ReadonlyArray<
    readonly [
      string,
      ThreadProfileBinding,
      ReadonlyArray<GramUIMessageChunk>,
      ("completed" | "interrupted" | "error")?,
    ]
  > = [
    ["it sent its answer", SENDS, [...LOOK, ...call(MESSAGE_USER, { text: "Twelve." })]],
    ["it wrote its answer in plain words", SENDS, [...LOOK, ...words("Twelve.")]],
    ["its turn was stopped", SENDS, LOOK, "interrupted"],
    ["its turn failed", SENDS, LOOK, "error"],
    [
      "it said it would be back and set a wake",
      SENDS,
      [
        ...call(MESSAGE_USER, { text: "I'll tell you when it's built.", more: true }),
        ...call("mcp__gram__schedule_wake", {}),
      ],
    ],
    ["its profile doesn't ask it to send", { charter: "Help." }, LOOK],
  ];
  for (const [why, profile, chunks, reason] of quiet) {
    it.effect(`isn't reminded when ${why}`, () =>
      Effect.gen(function* () {
        const { session } = yield* createAsked(profile);
        yield* turn(session, chunks, reason);
        yield* settle;
        expect(sent(session)).toEqual(["How many?"]);
      }).pipe(Effect.provide(TestLayer)),
    );
  }

  it.effect("isn't reminded after a command that prints nothing", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { thread, session } = yield* createAsked(SENDS);
      yield* turn(session, call(MESSAGE_USER, { text: "Twelve." }));
      yield* settle;
      yield* runtimes.send(thread.id, { text: "/compact" });
      yield* turn(session, []);
      yield* settle;
      expect(sent(session)).toEqual(["How many?", "/compact"]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("is reminded when it promised more and its own next turn brings nothing", () =>
    Effect.gen(function* () {
      const { session } = yield* createAsked(SENDS);
      yield* turn(session, [
        ...call(MESSAGE_USER, { text: "I'll be back.", more: true }),
        ...call("mcp__gram__schedule_wake", {}),
      ]);
      yield* settle;
      expect(session.sent).toHaveLength(1);
      yield* turn(session, LOOK, "completed", "by the agent");
      yield* waitFor(
        "the reminder",
        Effect.sync(() => session.sent.length === 2),
      );
      expect(sent(session)).toEqual(["How many?", REPLY_REMINDER]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "isn't reminded by its own next turn after the person stopped the one they asked in",
    () =>
      Effect.gen(function* () {
        const { session } = yield* createAsked(SENDS);
        yield* turn(session, LOOK, "interrupted");
        yield* settle;
        yield* turn(session, LOOK, "completed", "by the agent");
        yield* settle;
        expect(sent(session)).toEqual(["How many?"]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("isn't reminded by a command after the person stopped the turn they asked in", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { thread, session } = yield* createAsked(SENDS);
      yield* turn(session, LOOK, "interrupted");
      yield* settle;
      yield* runtimes.send(thread.id, { text: "/compact" });
      yield* turn(session, []);
      yield* settle;
      yield* turn(session, LOOK, "completed", "by the agent");
      yield* settle;
      expect(sent(session)).toEqual(["How many?", "/compact"]);
    }).pipe(Effect.provide(TestLayer)),
  );

  const beforeADigest: ReadonlyArray<readonly ["completed" | "error", boolean]> = [
    ["completed", true],
    ["error", false],
  ];
  for (const [reason, reminded] of beforeADigest) {
    it.effect(
      `is ${reminded ? "" : "not "}reminded after a digest's quiet turn, where its own ended ${reason}`,
      () =>
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const { thread, session } = yield* createAsked(SENDS);
          yield* runtimes.requestSystemDelivery(thread.id, "digest", {
            build: () =>
              Effect.succeed({
                text: "A worker is running.",
                notice: { kind: "orchestration" } as OrchestrationDigest,
              }),
            accepted: () => Effect.void,
            failed: () => Effect.void,
          });
          yield* turn(session, LOOK, reason);
          yield* waitFor(
            "the digest",
            Effect.sync(() => session.sent.length === 2),
          );
          yield* turn(session, LOOK);
          yield* settle;
          expect(sent(session)).toEqual([
            "How many?",
            "A worker is running.",
            ...(reminded ? [REPLY_REMINDER] : []),
          ]);
        }).pipe(Effect.provide(TestLayer)),
    );
  }

  const afterAStop: ReadonlyArray<readonly [string, string | undefined]> = [
    ["its own next turn", undefined],
    ["a notice", "The wake you set is due."],
  ];
  for (const [what, notice] of afterAStop) {
    it.effect(`isn't reminded by ${what} of a question the person stopped`, () =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const { thread, session } = yield* createAsked(SENDS);
        const stopping = yield* runtimes
          .interrupt(thread.id, { by: { kind: "user" } })
          .pipe(Effect.forkScoped);
        yield* waitFor(
          "the stop",
          Effect.sync(() => session.interrupts === 1),
        );
        yield* turn(session, LOOK, "interrupted");
        yield* Fiber.join(stopping);
        yield* settle;
        const before = session.sent.length;
        if (notice !== undefined)
          yield* runtimes.send(thread.id, { text: notice, author: "server" });
        yield* turn(
          session,
          LOOK,
          "completed",
          notice === undefined ? "by the agent" : "by the prompt",
        );
        yield* settle;
        expect(session.sent.length - before).toBe(notice === undefined ? 0 : 1);
        expect(sent(session)).not.toContain(REPLY_REMINDER);
      }).pipe(Effect.scoped, Effect.provide(TestLayer)),
    );
  }

  it.effect("is reminded past a command queued behind the question", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { thread, session } = yield* createAsked(SENDS);
      yield* runtimes.send(thread.id, { text: "/compact" });
      yield* turn(session, LOOK);
      yield* waitFor(
        "the command",
        Effect.sync(() => session.sent.length === 2),
      );
      yield* turn(session, []);
      yield* waitFor(
        "the reminder",
        Effect.sync(() => session.sent.length === 3),
      );
      expect(sent(session)).toEqual(["How many?", "/compact", REPLY_REMINDER]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("is reminded of a promise past a command the person stopped", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { thread, session } = yield* createAsked(SENDS);
      yield* turn(session, [
        ...call(MESSAGE_USER, { text: "I'll be back.", more: true }),
        ...call("mcp__gram__schedule_wake", {}),
      ]);
      yield* settle;
      yield* runtimes.send(thread.id, { text: "/compact" });
      yield* turn(session, [], "interrupted");
      yield* settle;
      yield* turn(session, LOOK, "completed", "by the agent");
      yield* waitFor(
        "the reminder",
        Effect.sync(() => session.sent.length === 3),
      );
      expect(sent(session)).toEqual(["How many?", "/compact", REPLY_REMINDER]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("is reminded when Gram carried on a turn that was cut", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { thread, session } = yield* createAsked(SENDS);
      yield* turn(session, LOOK, "interrupted");
      yield* settle;
      yield* runtimes.send(thread.id, { text: "Carry on.", author: "server" });
      yield* turn(session, LOOK);
      yield* waitFor(
        "the reminder",
        Effect.sync(() => session.sent.length === 3),
      );
      expect(sent(session)).toEqual(["How many?", "Carry on.", REPLY_REMINDER]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("is reminded after a turn longer than the first look back", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const { thread, session } = yield* createAsked(SENDS);
      const turnId = (yield* store.listMessages(thread.id))[0]?.metadata?.turnId;
      for (let i = 0; i < 210; i++)
        yield* store.upsertMessage(thread.id, {
          id: `step-${i}`,
          role: "assistant",
          parts: [{ type: "reasoning", text: "hm", state: "done" }],
          metadata: turnId === undefined ? {} : { turnId },
        });
      yield* turn(session, LOOK);
      yield* waitFor(
        "the reminder",
        Effect.sync(() => session.sent.length === 2),
      );
      expect(sent(session)).toEqual(["How many?", REPLY_REMINDER]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("isn't reminded past a message the person already sent", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { thread, session } = yield* createAsked(SENDS);
      yield* runtimes.send(thread.id, { text: "Never mind." });
      yield* turn(session, LOOK);
      yield* settle;
      expect(sent(session)).toEqual(["How many?", "Never mind."]);
    }).pipe(Effect.provide(TestLayer)),
  );
});
