import { describe, expect, it } from "@effect/vitest";
import {
  applyToolOutput,
  FEED_WINDOW_TURNS,
  isOutputDeferred,
  type GramUIMessage,
  type GramUIMessageChunk,
  type MessageId,
  type ThreadFeedEvent,
  type ThreadId,
  type ToolOutputEvent,
  type TurnId,
} from "@gram/contracts";
import { longTranscript } from "@gram/contracts/testing";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { gitPlatformTest } from "../../git/platform.ts";
import { ThreadStore } from "../../persistence/thread-store.ts";
import { FakeAgentControl } from "../../runtime/fake-agent.ts";
import { RuntimeTestLayer, waitFor } from "../../runtime/test-harness.ts";
import { ThreadRuntimes } from "../../runtime/thread-runtimes.ts";
import { threadHandlers } from "./threads.ts";

// What a thread may send, in bytes of JSON. A budget here is raised only by a change that means to
// send more; see "Data a thread sends" in docs/VERIFICATION.md.
const BUDGET = {
  /** A command printing 1 MB in 2,000 pieces, its row closed. */
  closedRow: 5_000,
  /** The same, its row open: about what the command printed. */
  openRow: 1_200_000,
  /** A page of 20 turns, each with a command that printed 100 kB, an edit and a reply. */
  historyPage: 200_000,
};

const callsOf = (list: ReadonlyArray<GramUIMessage>) =>
  list.flatMap((m) =>
    m.parts.flatMap((part) =>
      isOutputDeferred(part) && "toolCallId" in part
        ? [{ messageId: m.id as MessageId, toolCallId: part.toolCallId }]
        : [],
    ),
  );

const TestLayer = Layer.merge(RuntimeTestLayer, gitPlatformTest());
const REPLY = "reply" as MessageId;
const CALL = "call-1";
const PIECES = 2_000;
const KEPT = 64_000;

const bytes = (value: unknown) => JSON.stringify(value).length;
const line = (i: number) => `${String(i).padStart(6, "0")} ${"retry clock queue ".repeat(28)}\n`;
const printed = (pieces: number) =>
  Array.from({ length: pieces }, (_, i) => line(i))
    .join("")
    .slice(-KEPT);

const chunk = (value: GramUIMessageChunk) =>
  ({ type: "chunk", messageId: REPLY, chunk: value }) as const;
const result = (stdout: string, more: Record<string, unknown> = { preliminary: true }) =>
  chunk({
    type: "tool-output-available",
    toolCallId: CALL,
    dynamic: true,
    providerExecuted: true,
    output: {
      stdout,
      stderr: "",
      interrupted: false,
      ...(more["preliminary"] === true ? {} : { exitCode: 0 }),
    },
    ...more,
  });

const runningCommand = Effect.gen(function* () {
  const runtimes = yield* ThreadRuntimes;
  const fake = yield* FakeAgentControl;
  const thread = yield* runtimes.create({
    projectRoot: "/work/repo",
    checkout: { kind: "main", path: "/work/repo" },
    input: { text: "run the tests" },
  });
  const session = yield* waitFor(
    "the first send",
    fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
  );
  yield* session.emit(
    chunk({ type: "start", messageId: REPLY }),
    chunk({
      type: "tool-input-available",
      toolCallId: CALL,
      toolName: "Bash",
      input: { command: "bun test" },
      dynamic: true,
      providerExecuted: true,
    }),
  );
  return { threadId: thread.id, session };
});

const subscribe = (threadId: ThreadId, deferOutputs?: boolean) =>
  Effect.gen(function* () {
    const handlers = yield* threadHandlers;
    const events: Array<ThreadFeedEvent> = [];
    yield* Effect.forkScoped(
      Stream.runForEach(
        handlers["thread.subscribe"]({
          threadId,
          ...(deferOutputs === undefined ? {} : { deferOutputs }),
        }),
        (event) => Effect.sync(() => void events.push(event)),
      ),
    );
    yield* waitFor(
      "caughtUp",
      Effect.sync(() => events.some((event) => event.type === "caughtUp")),
    );
    return events;
  });

const outputsIn = (events: ReadonlyArray<ThreadFeedEvent>) =>
  events.flatMap((event) =>
    event.type === "chunk" && event.chunk.type === "tool-output-available" ? [event.chunk] : [],
  );

describe("tool output left out of a feed", () => {
  it.effect("a closed row costs next to nothing, and an open one what the command printed", () =>
    Effect.gen(function* () {
      const { threadId, session } = yield* runningCommand;
      const handlers = yield* threadHandlers;
      const closed = yield* subscribe(threadId, true);
      const whole = yield* subscribe(threadId);

      yield* session.emit(result(printed(1)));
      const watched: Array<ToolOutputEvent> = [];
      const watching = yield* Effect.forkScoped(
        Stream.runForEach(
          handlers["thread.watchToolOutput"]({ threadId, messageId: REPLY, toolCallId: CALL }),
          (event) => Effect.sync(() => void watched.push(event)),
        ),
      );
      let text = line(0);
      for (let i = 1; i < PIECES; i++) {
        text = (text + line(i)).slice(-KEPT);
        yield* session.emit(result(text));
        if (i % 20 === 0) {
          yield* waitFor(
            "the piece",
            Effect.sync(() => outputsIn(whole).length === i + 1),
          );
          yield* TestClock.adjust("100 millis");
        }
      }
      yield* waitFor(
        "every piece",
        Effect.sync(() => outputsIn(whole).length === PIECES),
      );
      yield* TestClock.adjust("100 millis");
      const seen = () =>
        watched.reduce<unknown>((output, event) => applyToolOutput(output, event), undefined);
      expect(seen()).toMatchObject({ stdout: printed(PIECES) });
      expect(bytes(watched)).toBeLessThan(BUDGET.openRow);

      yield* session.emit(result(printed(PIECES), {}));
      yield* waitFor(
        "the result",
        Effect.sync(() => outputsIn(whole).length === PIECES + 1),
      );
      yield* TestClock.adjust("100 millis");
      yield* Fiber.join(watching);

      // Once to say it is running, once to say it ended.
      expect(outputsIn(closed).map((each) => each.preliminary === true)).toEqual([true, false]);
      expect(outputsIn(closed).every(isOutputDeferred)).toBe(true);
      expect(outputsIn(closed)[1]!.output).toMatchObject({ stdout: "", exitCode: 0 });
      expect(bytes(closed)).toBeLessThan(BUDGET.closedRow);

      const [answer] = yield* handlers["thread.toolOutputs"]({
        threadId,
        calls: [{ messageId: REPLY, toolCallId: CALL }],
      });
      expect(answer!.output).toEqual(outputsIn(whole).at(-1)!.output);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("a client that opens the thread halfway has the output so far, then the rest", () =>
    Effect.gen(function* () {
      const { threadId, session } = yield* runningCommand;
      const handlers = yield* threadHandlers;
      yield* session.emit(result(printed(1)), result(printed(200)));
      const runtimes = yield* ThreadRuntimes;
      yield* waitFor(
        "the output",
        runtimes
          .liveMessages(threadId)
          .pipe(Effect.map((live) => JSON.stringify(live).includes("000199"))),
      );

      const events = yield* subscribe(threadId, true);
      expect(outputsIn(events)).toMatchObject([{ preliminary: true, outputDeferred: true }]);

      let output: unknown;
      yield* Effect.forkScoped(
        Stream.runForEach(
          handlers["thread.watchToolOutput"]({ threadId, messageId: REPLY, toolCallId: CALL }),
          (event) => Effect.sync(() => void (output = applyToolOutput(output, event))),
        ),
      );
      const shows = (stdout: string) =>
        Effect.sync(() => (output as { stdout?: string } | undefined)?.stdout === stdout);
      yield* waitFor("the output so far", shows(printed(200)));
      yield* session.emit(result(printed(201)));
      yield* waitFor(
        "the next line",
        TestClock.adjust("100 millis").pipe(Effect.andThen(shows(printed(201)))),
      );
      // The row still reads as running, and nothing more was said of it.
      expect(outputsIn(events)).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("history leaves long output out only for a client that asks for that", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const store = yield* ThreadStore;
      const handlers = yield* threadHandlers;
      const thread = yield* runtimes.create({
        projectRoot: "/work/repo",
        checkout: { kind: "main", path: "/work/repo" },
      });
      const messages = longTranscript({
        threadId: thread.id,
        turns: FEED_WINDOW_TURNS * 2,
        toolOutputBytes: 100_000,
      });
      yield* Effect.forEach(messages, (message) =>
        store.upsertMessage(thread.id, message, message.metadata?.turnId as TurnId),
      );
      const before = messages[FEED_WINDOW_TURNS * 2]!.id as MessageId;
      const whole = yield* handlers["thread.history"]({ threadId: thread.id, before });
      expect(whole.messages).toEqual(messages.slice(0, FEED_WINDOW_TURNS * 2));

      const page = yield* handlers["thread.history"]({
        threadId: thread.id,
        before,
        deferOutputs: true,
      });
      expect(page.earlier).toBe(whole.earlier);
      expect(page.messages.map((m) => m.id)).toEqual(whole.messages.map((m) => m.id));
      expect(bytes(page)).toBeLessThan(BUDGET.historyPage);
      const head = (yield* subscribe(thread.id, true))[0]!;
      expect(head.type).toBe("messages");
      expect(bytes(head)).toBeLessThan(BUDGET.historyPage);

      const calls = callsOf(page.messages);
      expect(calls).toHaveLength(FEED_WINDOW_TURNS);
      const outputs = yield* handlers["thread.toolOutputs"]({ threadId: thread.id, calls });
      const stored = whole.messages.flatMap((m) =>
        m.parts.flatMap((part) =>
          part.type === "tool-Bash" && "output" in part ? [part.output] : [],
        ),
      );
      expect(outputs.map((each) => each.output)).toEqual(stored);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );
});
