import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import { sessionArrivalPart } from "./session-arrival.ts";
import { RuntimeTestLayer, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const moved = { from: "laptop", to: "worker-1", session: "rebuilt" } as const;

/** The marks a thread holds once its evicted session was opened again, and answered twice. */
const reopened = (forget: boolean) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const fake = yield* FakeAgentControl;
    yield* fake.setResumeNeedsTranscript(true);
    const thread = yield* runtimes.create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
      input: { text: "remember the word heron" },
    });
    const reaches = (status: string) =>
      waitFor(status, runtimes.status(thread.id).pipe(Effect.map((s) => s === status)));
    const first = yield* waitFor(
      "the first send",
      fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
    );
    yield* first.completeTurn();
    yield* reaches("idle");
    yield* TestClock.adjust("15 minutes");
    yield* reaches("cold");
    if (forget) yield* fake.forgetTranscript(first.agentSessionId);
    yield* runtimes.send(thread.id, { text: "which word?" });
    const second = yield* waitFor(
      "the second session's send",
      Effect.sync(() => fake.sessions[1]?.sent.length === 1 && fake.sessions[1]),
    );
    yield* second.completeTurn();
    yield* reaches("idle");
    yield* runtimes.send(thread.id, { text: "and again" });
    yield* waitFor(
      "the next send",
      Effect.sync(() => second.sent.length === 2),
    );
    const messages = yield* store.lastMessages(thread.id, 20);
    return messages.flatMap((message) =>
      message.parts.filter((part) => part.type === "data-session-restart"),
    );
  });

describe("sessionArrivalPart", () => {
  it("marks nothing where the session is the same conversation in the same place", () => {
    expect(sessionArrivalPart(undefined, undefined, 5)).toBeUndefined();
  });

  it("says a conversation wasn't found, and leaves it to a move's own mark", () => {
    expect(sessionArrivalPart(undefined, "empty", 5)?.data).toEqual({
      at: 5,
      conversationLost: "empty",
    });
    expect(sessionArrivalPart(moved, "rebuilt", 5)?.data).toEqual({ at: 5, relocated: moved });
  });
});

describe("a thread reopened after its session closed", () => {
  it.effect("keeps one mark in its transcript that the conversation wasn't found", () =>
    Effect.gen(function* () {
      expect(yield* reopened(true)).toMatchObject([{ data: { conversationLost: "rebuilt" } }]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("keeps no mark when the conversation was resumed", () =>
    Effect.gen(function* () {
      expect(yield* reopened(false)).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
