import { describe, expect, it } from "@effect/vitest";
import {
  type AgentEvent,
  MessageId,
  type SideChatEvent,
  type SideChatMessage,
  type ThreadId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { EventHub } from "../events/event-hub.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import { SIDE_CHAT_IDLE } from "./side-chats.ts";
import { ClonedRuntimeTestLayer as RuntimeTestLayer, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const answered = Effect.gen(function* () {
  const runtimes = yield* ThreadRuntimes;
  const fake = yield* FakeAgentControl;
  const thread = yield* runtimes.create({
    projectRoot: "/work/repo",
    checkout: { kind: "main", path: "/work/repo" },
    input: { text: "build the parser" },
  });
  const session = yield* waitFor(
    "the first send",
    fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
  );
  yield* session.completeTurn("the parser is built");
  yield* waitFor("idle", runtimes.status(thread.id).pipe(Effect.map((s) => s === "idle")));
  return { runtimes, fake, thread, session };
});

const stateOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const { sideChats } = yield* ThreadRuntimes;
    const [first] = yield* sideChats.watch(threadId).pipe(Stream.take(1), Stream.runCollect);
    if (first?.type !== "state") return yield* Effect.die("a watch starts with the state");
    return first;
  });

const settled = (threadId: ThreadId, count: number) =>
  waitFor(
    `${count} settled messages`,
    stateOf(threadId).pipe(
      Effect.map((state) => state.status === "idle" && state.messages.length === count && state),
    ),
  );

const sideSession = (sent = 1, but: ReadonlyArray<unknown> = []) =>
  Effect.gen(function* () {
    const fake = yield* FakeAgentControl;
    return yield* waitFor(
      "the side chat's session",
      Effect.sync(() =>
        fake.sessions.findLast(
          (s) => s.options.sideOf !== undefined && s.sent.length === sent && !but.includes(s),
        ),
      ),
    );
  });

const last = (state: { readonly messages: ReadonlyArray<SideChatMessage> }) =>
  state.messages.at(-1);

const M = MessageId.make("m");
const HALF_ANSWER: ReadonlyArray<AgentEvent> = [
  { type: "chunk", messageId: M, chunk: { type: "start", messageId: M } },
  { type: "chunk", messageId: M, chunk: { type: "text-start", id: "t" } },
  { type: "chunk", messageId: M, chunk: { type: "text-delta", id: "t", delta: "half an ans" } },
];

const usage = (inputTokens: number, costUsd?: number): AgentEvent => ({
  type: "usage",
  tokens: { inputTokens, outputTokens: 5 },
  ...(costUsd === undefined ? {} : { costUsd }),
});

describe("a side chat", () => {
  it.effect("answers while the thread's agent works, and nothing reaches that agent", () =>
    Effect.gen(function* () {
      const { runtimes, thread, session } = yield* answered;
      yield* runtimes.send(thread.id, { text: "now the lexer" });
      yield* waitFor(
        "the second send",
        Effect.sync(() => session.sent.length === 2),
      );
      yield* runtimes.sideChats.ask(thread.id, { text: "why a parser?", about: "the parser" });
      const side = yield* sideSession();
      expect(side.options).toMatchObject({
        sideOf: thread.id,
        readOnly: true,
        confineWrites: true,
        permissionMode: "default",
        cwd: "/work/repo",
        resumeId: session.agentSessionId,
        fork: true,
      });
      expect(side.options.resumeAt).toMatch(/^sdk-reply-/);
      expect(side.options.threadId).not.toBe(thread.id);
      expect(side.options.appTools).toBeUndefined();
      const [asked] = side.sent;
      expect(asked?.text).toContain("why a parser?");
      expect(asked?.text).toContain("the parser");
      // The turn under way isn't in the fork, so it is told in words.
      expect(asked?.text).toContain("now the lexer");

      yield* side.completeTurn("because of the grammar");
      const state = yield* settled(thread.id, 2);
      expect(state.messages).toMatchObject([
        { role: "user", text: "why a parser?", about: "the parser" },
        { role: "assistant", text: "because of the grammar" },
      ]);
      expect(session.sent).toHaveLength(2);
      expect(session.steered).toEqual([]);
      expect(yield* runtimes.status(thread.id)).toBe("running");
      const store = yield* ThreadStore;
      const kept = yield* store.lastMessages(thread.id, 50);
      expect(JSON.stringify(kept)).not.toContain("why a parser?");
      expect((yield* store.listThreads).map((each) => each.id)).toEqual([thread.id]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("keeps its session for the next question, then closes it and resumes its own", () =>
    Effect.gen(function* () {
      const { runtimes, thread, session } = yield* answered;
      const { sideChats } = runtimes;
      yield* sideChats.ask(thread.id, { text: "one" });
      const side = yield* sideSession();
      yield* side.completeTurn("first");
      yield* settled(thread.id, 2);

      yield* runtimes.send(thread.id, { text: "write the docs" });
      yield* waitFor(
        "the thread's send",
        Effect.sync(() => session.sent.length === 2),
      );
      yield* session.completeTurn("the docs are written");
      yield* waitFor("idle", runtimes.status(thread.id).pipe(Effect.map((s) => s === "idle")));

      yield* sideChats.ask(thread.id, { text: "two" });
      expect(yield* sideSession(2)).toBe(side);
      expect(side.sent[1]?.text).toContain("the docs are written");
      expect(side.sent[1]?.text).not.toContain("the parser is built");
      yield* side.completeTurn("second");
      yield* settled(thread.id, 4);
      expect(side.closed).toBe(false);
      yield* TestClock.adjust(SIDE_CHAT_IDLE);
      yield* waitFor(
        "the session to close",
        Effect.sync(() => side.closed),
      );

      yield* sideChats.ask(thread.id, { text: "three" });
      const again = yield* sideSession(1, [side]);
      expect(again.options.resumeId).toBe(side.agentSessionId);
      expect(again.options.fork).toBeUndefined();
      expect(again.sent[0]?.text).not.toContain("the docs are written");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("starts afresh with the conversation as text when the thread can't be forked", () =>
    Effect.gen(function* () {
      const { runtimes, fake, thread } = yield* answered;
      yield* fake.setResumeNeedsTranscript(true);
      const store = yield* ThreadStore;
      yield* store.updateThread(thread.id, (each) => ({ ...each, agentSessionId: "gone" }));
      yield* runtimes.sideChats.ask(thread.id, { text: "what was built?" });
      const side = yield* sideSession();
      expect(side.options.resumeId).toBeUndefined();
      expect(side.sent[0]?.text).toContain("build the parser");
      expect(side.sent[0]?.text).toContain("the parser is built");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("refuses a second question until the first is answered or stopped", () =>
    Effect.gen(function* () {
      const { runtimes, thread } = yield* answered;
      const { sideChats } = runtimes;
      yield* sideChats.ask(thread.id, { text: "one" });
      const side = yield* sideSession();
      expect(sideChats.answering()).toEqual([thread.id]);
      const refused = yield* Effect.flip(sideChats.ask(thread.id, { text: "two" }));
      expect(refused.message).toBe("The side chat is still answering.");
      yield* sideChats.stop(thread.id);
      const state = yield* settled(thread.id, 2);
      expect(side.interrupts).toBe(1);
      expect(last(state)?.ended).toEqual({ kind: "stopped" });
      expect(sideChats.answering()).toEqual([]);
      yield* sideChats.ask(thread.id, { text: "two" });
      expect(yield* sideSession(2)).toBe(side);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("ends the session when the agent doesn't stop in time", () =>
    Effect.gen(function* () {
      const { runtimes, fake, thread } = yield* answered;
      yield* runtimes.sideChats.ask(thread.id, { text: "one" });
      const side = yield* sideSession();
      yield* fake.setInterruptBehavior("hang");
      const stopping = yield* Effect.forkScoped(runtimes.sideChats.stop(thread.id));
      yield* waitFor(
        "the interrupt",
        Effect.sync(() => side.interrupts === 1),
      );
      yield* TestClock.adjust("5 seconds");
      yield* Fiber.join(stopping);
      expect(last(yield* settled(thread.id, 2))?.ended).toEqual({ kind: "stopped" });
      expect(side.closed).toBe(true);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("says why an answer failed, and takes the next question", () =>
    Effect.gen(function* () {
      const { runtimes, fake, thread } = yield* answered;
      yield* fake.setUnavailable("Sign in first.");
      yield* runtimes.sideChats.ask(thread.id, { text: "one" });
      expect(last(yield* settled(thread.id, 2))?.ended).toEqual({
        kind: "failed",
        message: "Sign in first.",
      });
      yield* fake.setUnavailable(undefined);
      yield* runtimes.sideChats.ask(thread.id, { text: "two" });
      const side = yield* sideSession();
      yield* side.end({ type: "ended", reason: "the agent exited" });
      expect(last(yield* settled(thread.id, 4))?.ended).toEqual({
        kind: "failed",
        message: "the agent exited",
      });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("denies whatever its agent asks for", () =>
    Effect.gen(function* () {
      const { runtimes, thread } = yield* answered;
      yield* runtimes.sideChats.ask(thread.id, { text: "one" });
      const side = yield* sideSession();
      yield* side.emit({
        type: "request",
        request: {
          kind: "approval",
          id: "r-1" as never,
          toolName: "Bash",
          input: { command: "rm -rf ." },
        } as never,
      });
      yield* waitFor(
        "the denial",
        Effect.sync(() => side.responses.length === 1),
      );
      expect(side.responses[0]?.answer).toMatchObject({ kind: "approval", decision: "deny" });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("forgets everything when cleared, an answer under way included", () =>
    Effect.gen(function* () {
      const { runtimes, fake, thread } = yield* answered;
      yield* runtimes.sideChats.ask(thread.id, { text: "one" });
      const side = yield* sideSession();
      yield* side.emit(...HALF_ANSWER);
      yield* waitFor(
        "the half answer",
        stateOf(thread.id).pipe(Effect.map((state) => last(state)?.text === "half an ans")),
      );
      yield* runtimes.sideChats.clear(thread.id);
      expect(yield* stateOf(thread.id)).toMatchObject({ messages: [], status: "idle" });
      expect(side.closed).toBe(true);
      const store = yield* ThreadStore;
      expect(yield* store.sideChat(thread.id)).toBeUndefined();
      yield* waitFor(
        "the session's file to go",
        Effect.sync(() => fake.deletedSessions.includes(side.agentSessionId)),
      );
      yield* runtimes.sideChats.ask(thread.id, { text: "two" });
      const next = yield* sideSession(1, [side]);
      expect(next.options.fork).toBe(true);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("adds what each answer used to the usage overview, a cleared one's included", () =>
    Effect.gen(function* () {
      const { runtimes, thread } = yield* answered;
      const store = yield* ThreadStore;
      const used = store
        .usageOverview({ days: 1 })
        .pipe(Effect.map((overview) => overview.breakdown?.sideChats));
      yield* TestClock.adjust("1 second");
      yield* runtimes.sideChats.ask(thread.id, { text: "one" });
      const side = yield* sideSession();
      yield* side.emit(usage(10), usage(100));
      yield* side.completeTurn("first");
      yield* settled(thread.id, 2);
      yield* TestClock.adjust("1 second");
      expect(yield* used).toMatchObject({ answers: 1, totals: { totalTokens: 105 } });

      yield* runtimes.sideChats.ask(thread.id, { text: "two" });
      yield* sideSession(2);
      yield* side.emit(...HALF_ANSWER, usage(40));
      yield* waitFor(
        "the half answer",
        stateOf(thread.id).pipe(Effect.map((state) => last(state)?.text === "half an ans")),
      );
      yield* runtimes.sideChats.clear(thread.id);
      yield* TestClock.adjust("1 second");
      expect(yield* used).toMatchObject({ answers: 2, totals: { totalTokens: 150 } });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("tells the server what each answer used, at that answer's own cost", () =>
    Effect.gen(function* () {
      const { runtimes, thread } = yield* answered;
      const hub = yield* EventHub;
      const heard = yield* hub
        .ownEvents((event) => event.type === "sideChat.used", "test")
        .pipe(Stream.take(2), Stream.runCollect, Effect.forkScoped({ startImmediately: true }));
      yield* runtimes.sideChats.ask(thread.id, { text: "one" });
      const side = yield* sideSession();
      yield* side.emit(usage(10, 0.1), usage(100, 0.5));
      yield* side.completeTurn("first");
      yield* settled(thread.id, 2);
      yield* runtimes.sideChats.ask(thread.id, { text: "two" });
      yield* sideSession(2);
      yield* side.emit(usage(40, 0.75));
      yield* side.completeTurn("second");
      expect(yield* Fiber.join(heard)).toMatchObject([
        {
          threadId: thread.id,
          tokens: { inputTokens: 100, outputTokens: 5 },
          costUsd: 0.5,
        },
        { threadId: thread.id, tokens: { inputTokens: 40 }, costUsd: 0.25 },
      ]);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.effect("ends with its thread", () =>
    Effect.gen(function* () {
      const { runtimes, thread } = yield* answered;
      yield* runtimes.sideChats.ask(thread.id, { text: "one" });
      const side = yield* sideSession();
      yield* (yield* ThreadStore).removeThread(thread.id);
      yield* (yield* EventHub).publish({ type: "thread.removed", threadId: thread.id });
      yield* waitFor(
        "the session to close",
        Effect.sync(() => side.closed),
      );
      const error = yield* Effect.flip(runtimes.sideChats.ask(thread.id, { text: "two" }));
      expect(error._tag).toBe("ThreadNotFound");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("tells whoever watches the answer as it comes", () =>
    Effect.gen(function* () {
      const { runtimes, thread } = yield* answered;
      const seen: Array<SideChatEvent> = [];
      yield* runtimes.sideChats.watch(thread.id).pipe(
        Stream.runForEach((event) => Effect.sync(() => void seen.push(event))),
        Effect.forkScoped,
      );
      yield* waitFor(
        "the first state",
        Effect.sync(() => seen.length === 1),
      );
      yield* runtimes.sideChats.ask(thread.id, { text: "one" });
      const side = yield* sideSession();
      yield* side.emit(...HALF_ANSWER);
      for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
      yield* TestClock.adjust("100 millis");
      yield* waitFor(
        "the half answer",
        Effect.sync(() =>
          seen.some((e) => e.type === "message" && e.message.text === "half an ans"),
        ),
      );
      expect(last(yield* stateOf(thread.id))?.text).toBe("half an ans");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("says an answer was cut off when Gram closed under it", () =>
    Effect.gen(function* () {
      const { thread } = yield* answered;
      const store = yield* ThreadStore;
      yield* store.saveSideChat(thread.id, {
        messages: [{ id: "q", role: "user", text: "one", at: 1 }],
      });
      const state = yield* stateOf(thread.id);
      expect(last(state)?.ended).toEqual({
        kind: "failed",
        message: "Gram closed before this was answered. Ask again.",
      });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("isn't there for an agent that can't be held to reading", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const thread = yield* runtimes.create({
        projectRoot: "/work/repo",
        checkout: { kind: "main", path: "/work/repo" },
        model: { agent: "grok", model: "default" },
        input: { text: "hi" },
      });
      const why = "Side chats work with Claude Code, Codex and OpenCode for now.";
      expect((yield* stateOf(thread.id)).unavailable).toBe(why);
      const error = yield* Effect.flip(runtimes.sideChats.ask(thread.id, { text: "one" }));
      expect(error.message).toBe(why);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("runs no commands beside a thread that runs none", () =>
    Effect.gen(function* () {
      const { runtimes, thread } = yield* answered;
      const store = yield* ThreadStore;
      yield* store.updateThread(thread.id, (t) => ({
        ...t,
        profile: { charter: "", commands: "none" as const },
      }));
      yield* runtimes.sideChats.ask(thread.id, { text: "why a parser?" });
      const { options } = yield* sideSession();
      expect(options.commands).toBe("none");
      expect(options.additionalDirectories).toBeUndefined();
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
