// A turn that waits for an answer when its machine stops or is lost: the thread rests with its
// card open, wants no machine, and the first answer carries it on.

import { describe, expect, it } from "@effect/vitest";
import {
  type AgentEvent,
  MessageId,
  type PendingRequest,
  type RequestAnswer,
  RequestId,
  type ThreadId,
} from "@gram/contracts";
import type { SinkBatch } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import {
  endpoint,
  eventually,
  serverLayer,
  sessionOf,
  setHosted,
  startThread,
} from "../embedding/acceptance-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import { replyStart } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const allow: RequestAnswer = { kind: "approval", decision: "allow", scope: "once" };
const NAME = "sandbox";

const cards = (threadId: ThreadId) =>
  Effect.flatMap(ThreadStore, (store) => store.listRequests(threadId));

const statusIs = (threadId: ThreadId, wanted: string) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    yield* eventually(
      wanted,
      runtimes.status(threadId).pipe(Effect.map((now) => now === wanted || undefined)),
    );
  });

const opened = (threadId: ThreadId) =>
  Effect.map(
    FakeAgentControl,
    (fake) => fake.sessions.filter((each) => each.options.threadId === threadId).length,
  );

const waiting = (command = "echo hi") =>
  Effect.gen(function* () {
    const thread = yield* startThread(`look /approve{${command}}`);
    yield* statusIs(thread.id, "needsApproval");
    const [card] = yield* cards(thread.id);
    return { threadId: thread.id, card: card! };
  });

const hosted = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const { url } = yield* endpoint<SinkBatch>((batch) => ({
      json: { ack: batch.events.at(-1)?.seq ?? 0 },
    }));
    return yield* setHosted(true).pipe(
      Effect.andThen(work),
      Effect.provide(serverLayer(undefined, url)),
    );
  }).pipe(Effect.scoped);

const TOOL = {
  toolName: "mcp__gram__send",
  displayName: "Send",
  input: { to: "a" },
  suggestions: [],
};

const besideGramsOwn = (card: PendingRequest, threadId: ThreadId) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const asked = yield* Effect.forkScoped(runtimes.requestApproval(threadId, "anyone", TOOL));
    const both = yield* eventually(
      "both cards",
      cards(threadId).pipe(Effect.map((all) => (all.length === 2 ? all : undefined))),
    );
    return { asked, both, own: both.find((each) => each.id !== card.id)! };
  });

const rests = (threadId: ThreadId, open: ReadonlyArray<PendingRequest>) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* statusIs(threadId, "cold");
    expect(yield* store.listRequests(threadId)).toEqual(open);
    expect((yield* store.getThread(threadId)).lastError).toBeUndefined();
    expect((yield* store.lastTurn(threadId))?.reason).toBe("interrupted");
    yield* Effect.sleep("100 millis");
    expect(yield* opened(threadId)).toBe(1);
  });

const saysAllowedOnce = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* eventually(
      "the answer in the thread",
      store
        .listMessages(threadId)
        .pipe(Effect.map((all) => JSON.stringify(all).includes("allowed once") || undefined)),
    );
  });

const goesOnWithOneYes = (threadId: ThreadId, card: PendingRequest, command = "echo hi") =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    yield* runtimes.respond(threadId, card.id, allow, card.shown);
    yield* saysAllowedOnce(threadId);
    yield* statusIs(threadId, "idle");
    expect(yield* opened(threadId)).toBe(2);
    yield* runtimes.send(threadId, { text: `again /approve{${command}}` });
    yield* eventually(
      "the call let through",
      sessionOf(threadId).pipe(Effect.map((session) => session.responses.length > 0 || undefined)),
    );
    expect(yield* cards(threadId)).toEqual([]);
    yield* statusIs(threadId, "idle");
    yield* runtimes.send(threadId, { text: `again /approve{${command}}` });
    yield* statusIs(threadId, "needsApproval");
  });

const lost: ReadonlyArray<readonly [string, Extract<AgentEvent, { type: "ended" }>]> = [
  ["is lost", { type: "ended", reason: "gone", lostMachine: NAME }],
  ["restarts", { type: "ended", reason: "gone", restartedMachine: NAME }],
  ["is replaced", { type: "ended", reason: "gone", restartedMachine: NAME, moved: true }],
];

describe("a turn that waits for an answer when its machine goes", () => {
  it.live("rests for a stop with its card open, and one yes carries it on", () =>
    hosted(
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const { threadId, card } = yield* waiting();
        expect(yield* runtimes.restSession(threadId)).toBe("working");
        expect(yield* runtimes.restSession(threadId, { keepingCards: true })).toBe("rested");
        yield* rests(threadId, [card]);
        yield* goesOnWithOneYes(threadId, card);
      }),
    ),
  );

  it.live.each(lost)("rests when the machine %s, and one yes carries it on", ([, ended]) =>
    hosted(
      Effect.gen(function* () {
        const { threadId, card } = yield* waiting();
        yield* (yield* sessionOf(threadId)).end(ended);
        yield* rests(threadId, [card]);
        yield* goesOnWithOneYes(threadId, card);
      }),
    ),
  );

  it.live("says of the call that waited that it hasn't run", () =>
    hosted(
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const { threadId, card } = yield* waiting();
        const session = yield* sessionOf(threadId);
        const messageId = MessageId.make("reply-1");
        yield* session.emit({ type: "chunk", messageId, chunk: replyStart("reply-1") });
        for (const id of ["asked", "other"])
          yield* session.emit({
            type: "chunk",
            messageId,
            chunk: {
              type: "tool-input-available",
              toolCallId: id,
              toolName: "Bash",
              input: { command: id },
            },
          });
        yield* session.emit(
          { type: "requestResolved", requestId: card.id },
          { type: "request", request: { ...card, shown: undefined, toolUseId: "asked" } as never },
        );
        yield* eventually(
          "the card of the call",
          cards(threadId).pipe(
            Effect.map((all) => all.some((each) => each.toolUseId === "asked") || undefined),
          ),
        );
        expect(yield* runtimes.restSession(threadId, { keepingCards: true })).toBe("rested");
        const parts = (yield* store.listMessages(threadId)).flatMap(
          (message) => message.parts as ReadonlyArray<Record<string, unknown>>,
        );
        const said = (id: string) => parts.find((each) => each["toolCallId"] === id)?.["errorText"];
        expect(said("asked")).toContain("Not run yet");
        expect(said("other")).toContain("unknown");
      }),
    ),
  );

  it.live("keeps the card when a session opened meanwhile is put to rest again", () =>
    hosted(
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const { threadId, card } = yield* waiting();
        yield* runtimes.restSession(threadId, { keepingCards: true });
        yield* runtimes.startSession(threadId);
        yield* statusIs(threadId, "idle");
        expect(yield* runtimes.restSession(threadId)).toBe("rested");
        expect(yield* cards(threadId)).toEqual([card]);
      }),
    ),
  );

  it.live("keeps a card Gram raised for a tool of its own beside it, and tells both at once", () =>
    hosted(
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const { threadId, card } = yield* waiting();
        const { asked, both, own } = yield* besideGramsOwn(card, threadId);
        expect(yield* runtimes.restSession(threadId, { keepingCards: true })).toBe("rested");
        expect(yield* Fiber.join(asked)).toMatchObject({ decision: "deny" });
        yield* rests(threadId, both);
        yield* runtimes.respond(threadId, own.id, allow, own.shown);
        expect(yield* cards(threadId)).toEqual([card]);
        yield* Effect.sleep("100 millis");
        expect(yield* runtimes.status(threadId)).toBe("cold");
        yield* runtimes.respond(threadId, card.id, allow, card.shown);
        yield* eventually(
          "both answers",
          store.listMessages(threadId).pipe(
            Effect.map((all) => {
              const text = JSON.stringify(all);
              return (text.includes("echo hi\\nIf the work") && text.includes("send")) || undefined;
            }),
          ),
        );
        expect(yield* runtimes.requestApproval(threadId, "anyone", TOOL)).toMatchObject({
          decision: "allow",
        });
      }),
    ),
  );

  it.live(
    "takes an answer that waited on the thread's lock behind the stop to its next session",
    () =>
      hosted(
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const { threadId, card } = yield* waiting();
          const session = yield* sessionOf(threadId);
          yield* (yield* FakeAgentControl).setModeDelay("acceptEdits", "400 millis");
          yield* Effect.forkScoped(runtimes.setMode(threadId, "acceptEdits"));
          yield* Effect.sleep("50 millis");
          const stop = yield* Effect.forkScoped(
            runtimes.restSession(threadId, { keepingCards: true }),
          );
          yield* Effect.sleep("50 millis");
          yield* Effect.forkScoped(runtimes.setMode(threadId, "acceptEdits"));
          yield* Effect.sleep("500 millis");
          const answer = yield* Effect.forkScoped(
            runtimes.respond(threadId, card.id, allow, card.shown),
          );
          expect(yield* Fiber.join(stop)).toBe("rested");
          yield* Fiber.join(answer);
          expect(session.responses).toEqual([]);
          yield* saysAllowedOnce(threadId);
        }),
      ),
  );

  it.live("takes an answer on though whoever asked for the stop gave up on it", () =>
    hosted(
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const { threadId, card } = yield* waiting();
        yield* (yield* FakeAgentControl).setCloseDelay("400 millis");
        yield* runtimes
          .restSession(threadId, { keepingCards: true })
          .pipe(Effect.timeoutOption("50 millis"));
        yield* runtimes.respond(threadId, card.id, allow, card.shown);
        yield* saysAllowedOnce(threadId);
      }),
    ),
  );

  it.live.each(["a stop", "a rewind"])("withdraws the card at %s of the resting thread", (what) =>
    hosted(
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const { threadId, card } = yield* waiting();
        yield* runtimes.restSession(threadId, { keepingCards: true });
        const [first] = yield* store.listMessages(threadId);
        yield* what === "a stop"
          ? runtimes.interrupt(threadId)
          : Effect.flatMap(runtimes.rewindTarget(threadId, first!.id), (plan) =>
              runtimes.rewind(threadId, plan),
            );
        expect(yield* cards(threadId)).toEqual([]);
        expect(
          (yield* Effect.exit(runtimes.respond(threadId, card.id, allow, card.shown)))._tag,
        ).toBe("Failure");
      }),
    ),
  );

  it.live.each(["a stop", "a rewind", "a fresh session"])(
    "starts nothing at %s when one of two cards was answered, and forgets its yes",
    (what) =>
      hosted(
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const store = yield* ThreadStore;
          const { threadId, card } = yield* waiting();
          const { own } = yield* besideGramsOwn(card, threadId);
          yield* runtimes.restSession(threadId, { keepingCards: true });
          yield* runtimes.respond(threadId, own.id, allow, own.shown);
          const [first] = yield* store.listMessages(threadId);
          if (what === "a stop") yield* runtimes.interrupt(threadId);
          else if (what === "a fresh session") yield* runtimes.freshSession(threadId);
          else yield* runtimes.rewind(threadId, yield* runtimes.rewindTarget(threadId, first!.id));
          yield* Effect.sleep("300 millis");
          expect(yield* opened(threadId)).toBe(what === "a stop" ? 1 : 2);
          expect(JSON.stringify(yield* store.listMessages(threadId))).not.toContain("allowed once");
          expect(yield* cards(threadId)).toEqual([]);
          yield* Effect.forkScoped(runtimes.requestApproval(threadId, "anyone", TOOL));
          yield* eventually(
            "the call asked about again",
            cards(threadId).pipe(Effect.map((all) => all.length === 1 || undefined)),
          );
        }),
      ),
  );

  it.live("takes a no to the thread too", () =>
    hosted(
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const { threadId, card } = yield* waiting();
        yield* runtimes.restSession(threadId, { keepingCards: true });
        yield* runtimes.respond(
          threadId,
          card.id,
          { kind: "approval", decision: "deny", scope: "once" },
          card.shown,
        );
        yield* eventually(
          "the refusal in the thread",
          store
            .listMessages(threadId)
            .pipe(Effect.map((all) => JSON.stringify(all).includes("was refused") || undefined)),
        );
      }),
    ),
  );

  it.live("doesn't rest with a card that means nothing once its agent is gone", () =>
    hosted(
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const { threadId, card } = yield* waiting();
        const session = yield* sessionOf(threadId);
        const { shown: _shown, outlives: _outlives, ...plain } = card;
        yield* session.emit({
          type: "request",
          request: {
            ...plain,
            id: RequestId.make("device"),
            onDevice: { requestId: "r", place: false, person: "member-1", machine: "Mac" },
          } as never,
        });
        yield* eventually(
          "both cards",
          cards(threadId).pipe(Effect.map((all) => all.length === 2 || undefined)),
        );
        expect(yield* runtimes.restSession(threadId, { keepingCards: true })).toBe("working");
        yield* session.end({ type: "ended", reason: "gone", lostMachine: NAME });
        yield* statusIs(threadId, "error");
        expect(yield* cards(threadId)).toEqual([]);
      }),
    ),
  );
});
