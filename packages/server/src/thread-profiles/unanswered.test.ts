// What becomes of a card nobody answers, over the runtime and the fake agent.
import { describe, expect, it } from "@effect/vitest";
import type { AgentEvent, RequestId, ThreadProfileBinding } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { RuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { NOBODY_ANSWERED, UNANSWERED_AFTER_MS, UnansweredCardsLive } from "./unanswered.ts";

const TestLayer = UnansweredCardsLive.pipe(Layer.provideMerge(RuntimeTestLayer));

const ALONE: ThreadProfileBinding = { charter: "Check.", unattended: true };
const LOOK_MS = 15_000;

const approval = (id: string): AgentEvent => ({
  type: "request",
  request: {
    kind: "approval",
    id: id as RequestId,
    toolName: "Bash",
    displayName: "Bash",
    input: { command: "gh pr comment 1 --body ok" },
    suggestions: [],
  },
});

const asking = (profile: ThreadProfileBinding, ...events: ReadonlyArray<AgentEvent>) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const fake = yield* FakeAgentControl;
    yield* store.updateSettings((settings) => ({ ...settings, hosting: { enabled: true } }));
    const thread = yield* runtimes.create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
      profile,
      input: { text: "Check it." },
    });
    const session = yield* waitFor(
      "the first send",
      fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
    );
    yield* session.emit(...events);
    yield* waitFor(
      "the cards",
      store.listRequests(thread.id).pipe(Effect.map((cards) => cards.length === events.length)),
    );
    yield* TestClock.adjust(LOOK_MS);
    return { thread, session, cards: store.listRequests(thread.id) };
  });

describe("a card nobody answers", () => {
  it.effect("is declined after its time in a thread nobody follows, and the turn goes on", () =>
    Effect.gen(function* () {
      const { session, cards, thread } = yield* asking(ALONE, approval("r1"));
      yield* TestClock.adjust(UNANSWERED_AFTER_MS - LOOK_MS);
      expect(yield* cards).toHaveLength(1);
      expect(session.responses).toEqual([]);

      yield* TestClock.adjust(LOOK_MS);
      yield* waitFor("the answer", cards.pipe(Effect.map((left) => left.length === 0)));
      expect(session.responses).toEqual([
        {
          requestId: "r1",
          answer: { kind: "approval", decision: "deny", scope: "once", message: NOBODY_ANSWERED },
        },
      ]);
      const status = yield* (yield* ThreadRuntimes).status(thread.id);
      expect(status).toBe("running");
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("waits as long as it takes in any other thread", () =>
    Effect.gen(function* () {
      const { session, cards } = yield* asking({ charter: "Check." }, approval("r1"));
      yield* TestClock.adjust(UNANSWERED_AFTER_MS * 4);
      expect(yield* cards).toHaveLength(1);
      expect(session.responses).toEqual([]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("has its own time, whenever it came, and a form is left to a person", () =>
    Effect.gen(function* () {
      const form: AgentEvent = {
        type: "request",
        request: {
          kind: "question",
          id: "form" as RequestId,
          questions: [{ question: "Name?", header: "Name", options: [], multiSelect: false }],
          personOnly: true,
        },
      };
      const { session, cards } = yield* asking(ALONE, approval("r1"), form);
      yield* TestClock.adjust(UNANSWERED_AFTER_MS / 2);
      yield* session.emit(approval("r2"));
      yield* waitFor("the third card", cards.pipe(Effect.map((left) => left.length === 3)));
      yield* TestClock.adjust(UNANSWERED_AFTER_MS / 2 + LOOK_MS);
      expect((yield* cards).map(({ id }) => id)).toEqual(["form", "r2"]);
      yield* TestClock.adjust(UNANSWERED_AFTER_MS);
      expect((yield* cards).map(({ id }) => id)).toEqual(["form"]);
    }).pipe(Effect.provide(TestLayer)),
  );
});
