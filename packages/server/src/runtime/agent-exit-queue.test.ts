import { describe, expect, it } from "@effect/vitest";
import { makeGrokMapper } from "@gram/agents/grok";
import { MessageId, type AgentEvent, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";

import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import { RuntimeTestLayer, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const running = Effect.gen(function* () {
  const runtimes = yield* ThreadRuntimes;
  const fake = yield* FakeAgentControl;
  const thread = yield* runtimes.create({
    projectRoot: "/work/repo",
    checkout: { kind: "main", path: "/work/repo" },
    input: { text: "one" },
  });
  const session = yield* waitFor(
    "the first send",
    fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
  );
  return { thread, session, runtimes, fake };
});

const letGo = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const fake = yield* FakeAgentControl;
    yield* waitFor("the session let go", fake.latest(threadId).pipe(Effect.map((s) => s.closed)));
    for (let i = 0; i < 50; i++) yield* Effect.yieldNow;
    return yield* runtimes.status(threadId);
  });

// What an ACP session emits when its agent's process ends mid-turn (acp/session.ts): the mapper's
// flush of what it had open, why, then `ended`, then its stream ends, with no turn end of its own.
describe("an ACP agent process that ends", () => {
  it.effect("keeps a queued message, and the next send reopens the session with it first", () =>
    Effect.gen(function* () {
      const { thread, session: first, runtimes, fake } = yield* running;
      yield* runtimes.send(thread.id, { text: "two" });
      yield* first.end(
        { type: "notice", level: "error", message: "The agent stopped." },
        { type: "ended", reason: "The agent stopped." },
      );
      yield* letGo(thread.id);
      const store = yield* ThreadStore;
      expect((yield* store.listQueue(thread.id)).map((item) => item.input.text)).toEqual(["two"]);
      expect(first.sent.map((each) => each.text)).toEqual(["one"]);

      yield* runtimes.send(thread.id, { text: "three" });
      const next = yield* waitFor(
        "a new session sent the kept message",
        fake.latest(thread.id).pipe(Effect.map((s) => s !== first && s.sent.length > 0 && s)),
      );
      expect(next.sent[0]?.text).toContain("two");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("leaves no call it was running shown as running", () =>
    Effect.gen(function* () {
      const { thread, session } = yield* running;
      const mapper = makeGrokMapper({
        sessionId: "s",
        newMessageId: () => MessageId.make("acp-1"),
      });
      const opened = [
        ...mapper.started(),
        ...mapper.update({
          sessionUpdate: "tool_call",
          toolCallId: "call-1",
          title: "run_terminal_command",
          rawInput: { command: "sleep 100" },
        }),
      ].filter((event) => event.type === "chunk");
      yield* session.emit(...opened);
      const flushed: ReadonlyArray<AgentEvent> = mapper.exited();
      yield* session.end(...flushed, { type: "ended", reason: "The agent exited (code 1)" });
      yield* letGo(thread.id);
      const store = yield* ThreadStore;
      const parts = (yield* store.listMessages(thread.id)).flatMap((message) => message.parts);
      const tool = parts.find((part) => "toolCallId" in part && part.toolCallId === "call-1") as
        | { state?: string }
        | undefined;
      expect(tool?.state).toBe("output-error");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("rests after a clean exit between turns, and the next send reopens it", () =>
    Effect.gen(function* () {
      const { thread, session: first, runtimes, fake } = yield* running;
      yield* first.completeTurn();
      yield* waitFor("idle", runtimes.status(thread.id).pipe(Effect.map((s) => s === "idle")));
      yield* first.end({ type: "ended", reason: "The agent exited (code 0)", clean: true });
      expect(yield* letGo(thread.id)).not.toBe("error");
      const store = yield* ThreadStore;
      expect((yield* store.getThread(thread.id)).lastError).toBeUndefined();
      yield* runtimes.send(thread.id, { text: "again" });
      yield* waitFor(
        "a new session",
        fake.latest(thread.id).pipe(Effect.map((s) => s !== first && s.sent.length === 1)),
      );
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("still shows an exit between turns that wasn't clean", () =>
    Effect.gen(function* () {
      const { thread, session: first, runtimes } = yield* running;
      yield* first.completeTurn();
      yield* waitFor("idle", runtimes.status(thread.id).pipe(Effect.map((s) => s === "idle")));
      yield* first.end({ type: "ended", reason: "The agent exited (code 1)" });
      expect(yield* letGo(thread.id)).toBe("error");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
