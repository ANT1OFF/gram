import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import { takeSessionMarks } from "./session-arrival.ts";
import { RuntimeTestLayer, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const moved = { from: "laptop", to: "worker-1", session: "rebuilt" } as const;

/** A thread with one answered message whose session has since been closed for being idle. */
const evicted = Effect.gen(function* () {
  const runtimes = yield* ThreadRuntimes;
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
  /** Sends to the thread, and answers its second session once that has read the message. */
  const send = (text: string) =>
    Effect.andThen(
      runtimes.send(thread.id, { text }),
      waitFor(
        "the second session's send",
        Effect.sync(() => fake.sessions[1]?.sent.length === 1 && fake.sessions[1]),
      ),
    );
  return { thread, first, reaches, send };
});

/** The marks a thread holds once its evicted session was opened again, and answered twice. */
const reopened = (forget: boolean) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const fake = yield* FakeAgentControl;
    const { thread, first, reaches, send } = yield* evicted;
    if (forget) yield* fake.forgetTranscript(first.agentSessionId);
    const second = yield* send("which word?");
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

const marks = (...args: Parameters<typeof takeSessionMarks>) =>
  takeSessionMarks(...args).map(({ data }) => data);

describe("takeSessionMarks", () => {
  const machineRestart = { machine: "build box", continued: "turn" } as const;
  const waiting = () => ({ machineRestart, restartMarker: "mcpConfig" as const });
  const none = { machineRestart: undefined, restartMarker: undefined };

  it("marks nothing where the session is the same conversation in the same place", () => {
    expect(marks({ ...none }, { conversationLost: undefined }, 5)).toEqual([]);
  });

  it("marks each restart once", () => {
    const rt = waiting();
    expect(marks(rt, { conversationLost: undefined }, 5)).toEqual([
      { at: 5, machineRestart },
      { at: 5, reason: "mcpConfig" },
    ]);
    expect(rt).toEqual(none);
  });

  it("never calls it the same conversation where that wasn't found", () => {
    const rt = waiting();
    expect(marks(rt, { conversationLost: "empty" }, 5)).toEqual([
      { at: 5, conversationLost: "empty" },
    ]);
    expect(rt).toEqual(none);
    expect(marks({ ...none }, { marker: moved, conversationLost: "rebuilt" }, 5)).toEqual([
      { at: 5, relocated: moved },
    ]);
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

  it.effect.each([
    { because: "wasn't found", mark: { at: 0, conversationLost: "rebuilt" as const } },
    { because: "didn't come with a move", mark: { at: 0, relocated: moved } },
  ])(
    "gives the turns again when the conversation $because and the session closed unused",
    ({ mark }) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { thread, send } = yield* evicted;
        // As a Gram that restarted finds it: marked, unused, and the turns gone with its memory.
        yield* store.upsertMessage(thread.id, {
          id: "data-lost",
          role: "assistant",
          parts: [{ type: "data-session-restart", id: "r1", data: mark }],
        });
        yield* store.updateThread(thread.id, (t) => ({ ...t, agentSessionUnused: true }));
        const second = yield* send("which word?");
        expect(second.sent[0]!.text).toContain("heron");
        expect(second.sent[0]!.text.endsWith("which word?")).toBe(true);
      }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
