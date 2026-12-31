// A card outlives a restart of a hosted server: the thread stays with its question, whoever answers
// it reaches the thread's next session, and a yes lets the same call through once.

import { describe, expect, it } from "@effect/vitest";
import {
  type ApprovalRequest,
  type GramUIMessage,
  InvalidState,
  type PendingRequest,
  type RequestAnswer,
  RequestId,
  RequestNotFound,
  type ThreadId,
  TurnId,
} from "@gram/contracts";
import type { SinkBatch, SinkEvent } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  endpoint,
  eventually,
  serverLayer,
  sessionOf,
  setHosted,
  settledAt,
  startThread,
} from "../embedding/acceptance-harness.ts";
import { answerAsMemberForTests } from "../embedding/ask-answer-kit.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { EventHub } from "../events/event-hub.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import {
  KeptAnswersRecord,
  type KeptAnswersRecordShape,
  type KeptCardsDeps,
  makeKeptCards,
  OnlyAsItIsNow,
} from "./kept-cards.ts";
import type { Runtime } from "./runtime-state.ts";
import type { SystemDelivery } from "./system-delivery.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const sinkAt = Effect.gen(function* () {
  const held: Array<SinkEvent> = [];
  const { url } = yield* endpoint<SinkBatch>((batch) => {
    for (const event of batch.events) if (event.seq === held.length + 1) held.push(event);
    return { json: { ack: held.length } };
  });
  return { held, url };
});

const folder = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-kept-cards-"))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);

const cardOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return yield* eventually(
      "the card",
      store.listRequests(threadId).pipe(Effect.map((requests) => requests[0])),
    );
  });

const said = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const messages = yield* store.listMessages(threadId);
    return messages.map((message: GramUIMessage) => JSON.stringify(message.parts)).join("\n");
  });

const resolved = (held: ReadonlyArray<SinkEvent>, id: RequestId) =>
  held.filter((event) => event.type === "ask.resolved" && event.data["id"] === id);

const allow: RequestAnswer = { kind: "approval", decision: "allow", scope: "once" };

/** Stops the server as it stops itself, with its sessions' cards still open. */
const stops = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const done = yield* work;
    yield* (yield* ThreadRuntimes).shutdown;
    return done;
  });

/** Runs `first` on a server, and `then` on the server that starts after it over the same data. */
const restarted = <A, E, R, B, F, S>(
  first: Effect.Effect<A, E, R>,
  then: (left: A, held: ReadonlyArray<SinkEvent>) => Effect.Effect<B, F, S>,
) =>
  Effect.gen(function* () {
    const dir = yield* folder;
    const { held, url } = yield* sinkAt;
    const boot = () => serverLayer(undefined, url, false, dir);
    const left = yield* setHosted(true).pipe(
      Effect.andThen(stops(first)),
      Effect.provide(boot()),
      Effect.scoped,
    );
    return yield* Effect.scoped(then(left, held).pipe(Effect.provide(boot())));
  });

const asked = (text: string) =>
  Effect.gen(function* () {
    const thread = yield* startThread(text);
    return { threadId: thread.id, card: yield* cardOf(thread.id) };
  });

const asking = (request: PendingRequest) =>
  Effect.gen(function* () {
    const thread = yield* startThread("look /approve{sleep}");
    const { id } = yield* cardOf(thread.id);
    const runtimes = yield* ThreadRuntimes;
    const session = yield* sessionOf(thread.id);
    yield* session.emit({ type: "requestResolved", requestId: id }, { type: "request", request });
    const store = yield* ThreadStore;
    const card = yield* eventually(
      "the other card",
      store
        .listRequests(thread.id)
        .pipe(Effect.map((all) => all.find((each) => each.id === request.id))),
    );
    expect(yield* runtimes.status(thread.id)).not.toBe("cold");
    return { threadId: thread.id, card };
  });

describe("a card that outlives a restart", () => {
  it.live("stays open under its own key, and is never reported withdrawn", () =>
    restarted(asked("look /approve{echo hi}"), ({ threadId, card }, held) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        expect(yield* store.listRequests(threadId)).toEqual([card]);
        const events = yield* settledAt({ held });
        expect(resolved(events, card.id)).toEqual([]);
        const started = events.filter((event) => event.type === "sink.started").at(-1);
        expect(started?.data["openAsks"]).toEqual([{ id: card.id, shown: card.shown }]);
      }),
    ),
  );

  it.live("tells the thread's next session a yes, and lets the same call through once", () =>
    restarted(asked("look /approve{echo hi}"), ({ threadId, card }, held) =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        expect(yield* answerAsMemberForTests(threadId, card, "allow")).toEqual({
          status: 200,
          body: {},
        });
        expect(yield* store.listRequests(threadId)).toEqual([]);
        const text = yield* eventually(
          "the answer in the thread",
          said(threadId).pipe(
            Effect.map((all) => (all.includes("allowed once") ? all : undefined)),
          ),
        );
        expect(text).toContain("echo hi");
        const [answered] = yield* eventually(
          "the ask's end",
          Effect.sync(() => {
            const ends = resolved(held, card.id);
            return ends.length > 0 ? ends : undefined;
          }),
        );
        expect(answered?.data).toMatchObject({
          how: "answered",
          decision: "approve",
          answeredBy: "member-1",
        });
        yield* eventually(
          "the thread at rest",
          runtimes.status(threadId).pipe(Effect.map((status) => status === "idle")),
        );
        yield* runtimes.send(threadId, { text: "again /approve{echo hi}" });
        yield* eventually(
          "the call let through",
          sessionOf(threadId).pipe(
            Effect.map((session) => session.responses.length > 0 || undefined),
          ),
        );
        expect(yield* store.listRequests(threadId)).toEqual([]);
        yield* eventually(
          "the thread at rest",
          runtimes.status(threadId).pipe(Effect.map((status) => status === "idle")),
        );
        yield* runtimes.send(threadId, { text: "again /approve{echo hi}" });
        expect((yield* cardOf(threadId)).kind).toBe("approval");
      }),
    ),
  );

  it.live("is not a yes to another call, nor a no to anything", () =>
    restarted(asked("look /approve{echo hi}"), ({ threadId, card }) =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        yield* runtimes.respond(threadId, card.id, allow, card.shown);
        yield* eventually(
          "the thread at rest",
          runtimes.status(threadId).pipe(Effect.map((status) => status === "idle")),
        );
        yield* runtimes.send(threadId, { text: "again /approve{echo other}" });
        const other = yield* cardOf(threadId);
        expect(other.kind === "approval" && other.input).toMatchObject({ command: "echo other" });
      }),
    ),
  );

  it.live("takes one answer, of its own kind and for its own key", () =>
    restarted(asked("look /approve{echo hi}"), ({ threadId, card }) =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const answer = (given: RequestAnswer, shown: string | undefined) =>
          runtimes.respond(threadId, card.id, given, shown).pipe(Effect.flip);
        expect(yield* answer(allow, "another")).toBeInstanceOf(RequestNotFound);
        expect(yield* answer(allow, undefined)).toBeInstanceOf(InvalidState);
        expect(yield* answer({ kind: "plan", decision: "approve" }, card.shown)).toBeInstanceOf(
          InvalidState,
        );
        yield* runtimes.respond(threadId, card.id, allow, card.shown);
        expect(yield* answer(allow, card.shown)).toBeInstanceOf(RequestNotFound);
      }),
    ),
  );

  it.live("is withdrawn once the thread goes on without it", () =>
    restarted(asked("look /approve{echo hi}"), ({ threadId, card }, held) =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        yield* runtimes.send(threadId, { text: "never mind" });
        yield* eventually(
          "the card gone",
          store.listRequests(threadId).pipe(Effect.map((requests) => requests.length === 0)),
        );
        const [end] = yield* eventually(
          "the ask's end",
          Effect.sync(() => {
            const ends = resolved(held, card.id);
            return ends.length > 0 ? ends : undefined;
          }),
        );
        expect(end?.data).toMatchObject({ how: "withdrawn" });
      }),
    ),
  );

  it.live("takes a question's answer to the thread, in the person's words", () =>
    restarted(
      asking({
        kind: "question",
        id: RequestId.make("q-1"),
        questions: [
          { question: "Which month?", header: "", options: [], multiSelect: false },
          { question: "Which close?", header: "", options: [], multiSelect: true },
        ],
      }),
      ({ threadId, card }) =>
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          yield* runtimes.respond(
            threadId,
            card.id,
            {
              kind: "question",
              answers: { "Which month?": ["October"], "Which close?": ["Soft", "Hard"] },
            },
            card.shown,
          );
          const text = yield* eventually(
            "the answer in the thread",
            said(threadId).pipe(
              Effect.map((all) => (all.includes("The answer: October") ? all : undefined)),
            ),
          );
          expect(text).toContain("The answer: Soft, Hard");
        }),
    ),
  );

  it.live("takes a plan's approval, and the thread leaves plan mode as it would have", () =>
    restarted(
      asking({ kind: "plan", id: RequestId.make("p-1"), plan: "Do it" }),
      ({ threadId, card }) =>
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const store = yield* ThreadStore;
          yield* runtimes.setMode(threadId, "plan");
          yield* runtimes.respond(
            threadId,
            card.id,
            { kind: "plan", decision: "approve" },
            card.shown,
          );
          expect((yield* store.getThread(threadId)).mode).toBe("acceptEdits");
          yield* eventually(
            "the answer in the thread",
            said(threadId).pipe(Effect.map((all) => all.includes("was approved. Carry it out."))),
          );
        }),
    ),
  );

  const fields = {
    toolName: "mcp__gram__start",
    displayName: "start",
    input: { name: "one" },
    suggestions: [],
  };

  it.live("keeps a card of the server's own that anyone in the thread may answer", () =>
    restarted(
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const thread = yield* startThread("hello");
        yield* eventually(
          "the thread at rest",
          runtimes.status(thread.id).pipe(Effect.map((status) => status === "idle")),
        );
        yield* Effect.forkScoped(runtimes.requestApproval(thread.id, "anyone", fields));
        const card = yield* cardOf(thread.id);
        yield* Effect.forkScoped(runtimes.requestApproval(thread.id, "deployment", fields));
        const store = yield* ThreadStore;
        yield* eventually(
          "both cards",
          store.listRequests(thread.id).pipe(Effect.map((all) => all.length === 2)),
        );
        return { threadId: thread.id, card };
      }),
      ({ threadId, card }) =>
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const store = yield* ThreadStore;
          expect(yield* store.listRequests(threadId)).toEqual([card]);
          yield* runtimes.respond(threadId, card.id, allow);
          yield* eventually(
            "the thread at rest",
            runtimes.status(threadId).pipe(Effect.map((status) => status === "idle")),
          );
          expect(yield* runtimes.requestApproval(threadId, "anyone", fields)).toMatchObject({
            decision: "allow",
            scope: "once",
          });
          yield* Effect.forkScoped(runtimes.requestApproval(threadId, "anyone", fields));
          expect((yield* cardOf(threadId)).id).not.toBe(card.id);
        }),
    ),
  );

  it.live("keeps an answer its thread hasn't heard through another restart", () =>
    Effect.gen(function* () {
      const dir = yield* folder;
      const { url } = yield* sinkAt;
      const boot = () => serverLayer(undefined, url, false, dir);
      const { threadId, card } = yield* setHosted(true).pipe(
        Effect.andThen(stops(asked("look /approve{echo hi}"))),
        Effect.provide(boot()),
        Effect.scoped,
      );
      yield* Effect.gen(function* () {
        const control = yield* FakeAgentControl;
        yield* control.setUnavailable("no machine");
        const runtimes = yield* ThreadRuntimes;
        yield* runtimes.respond(threadId, card.id, allow, card.shown);
      }).pipe(Effect.provide(boot()), Effect.scoped);
      yield* Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        yield* runtimes.sendQueuedAtBoot;
        yield* eventually(
          "the answer in the thread",
          said(threadId).pipe(Effect.map((all) => all.includes("allowed once"))),
        );
      }).pipe(Effect.provide(boot()), Effect.scoped);
    }),
  );

  it.live("tells an answer that couldn't go with the thread's next turn", () =>
    restarted(asked("look /approve{echo hi}"), ({ threadId, card }) =>
      Effect.gen(function* () {
        const control = yield* FakeAgentControl;
        const runtimes = yield* ThreadRuntimes;
        yield* control.setUnavailable("no machine");
        yield* runtimes.respond(threadId, card.id, allow, card.shown);
        yield* eventually(
          "the failure",
          runtimes.status(threadId).pipe(Effect.map((status) => status === "error")),
        );
        yield* control.setUnavailable(undefined);
        yield* runtimes.send(threadId, { text: "are you there?" });
        yield* eventually(
          "the answer in the thread",
          said(threadId).pipe(Effect.map((all) => all.includes("allowed once"))),
        );
      }),
    ),
  );

  it.live("doesn't keep a card that stands for one call as it is now", () =>
    restarted(
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const thread = yield* startThread("hello");
        yield* eventually(
          "the thread at rest",
          runtimes.status(thread.id).pipe(Effect.map((status) => status === "idle")),
        );
        yield* Effect.forkScoped(
          runtimes
            .requestApproval(thread.id, "anyone", fields)
            .pipe(Effect.provideService(OnlyAsItIsNow, true)),
        );
        yield* cardOf(thread.id);
        return thread.id;
      }),
      (threadId) =>
        Effect.gen(function* () {
          expect(yield* (yield* ThreadStore).listRequests(threadId)).toEqual([]);
        }),
    ),
  );

  const heldCard: ApprovalRequest = {
    kind: "approval",
    id: RequestId.make("c-1"),
    toolName: "Bash",
    displayName: "Bash",
    input: { command: "ls" },
    suggestions: [],
    shown: "s-1",
    outlives: "anyone",
  };
  /** The kept cards of a server whose record can fail to write. */
  const keptOver = (record: KeptAnswersRecordShape, card: ApprovalRequest = heldCard) =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const thread = yield* startThread("hello");
      yield* store.putRequest(thread.id, card, 1);
      const deps: KeptCardsDeps = {
        store,
        hub: yield* EventHub,
        record,
        cards: [{ threadId: thread.id, request: card }],
        survivors: new Set(),
        getRuntime: () => Effect.succeed({ lock: Semaphore.makeUnsafe(1) } as unknown as Runtime),
        noteAnswer: () => Effect.void,
        setMode: () => Effect.void,
        requestSystemDelivery: () => Effect.void,
        later: () => Effect.void,
      };
      return { threadId: thread.id, store, deps, kept: makeKeptCards(deps) };
    });

  it.live("takes no answer, and uses no yes, that it can't write down", () =>
    Effect.gen(function* () {
      let full = true;
      const memory = KeptAnswersRecord.inMemory();
      const record: KeptAnswersRecordShape = {
        read: memory.read,
        write: (answers) => {
          if (full) throw new Error("disk full");
          memory.write(answers);
        },
      };
      const { threadId, store, kept } = yield* keptOver(record);
      const answer = kept.answer(threadId, heldCard.id, allow, heldCard.shown);
      expect((yield* Effect.exit(answer))._tag).toBe("Failure");
      expect(yield* store.listRequests(threadId)).toHaveLength(1);
      full = false;
      yield* answer;
      full = true;
      expect(yield* kept.takeYes(threadId, heldCard)).toBeUndefined();
      full = false;
      expect(yield* kept.takeYes(threadId, heldCard)).toEqual({});
      expect(yield* kept.takeYes(threadId, heldCard)).toBeUndefined();
    }).pipe(Effect.provide(serverLayer(undefined, undefined, false))),
  );

  it.live("is no yes to another prompt of the same connector", () =>
    Effect.gen(function* () {
      const { threadId, kept } = yield* keptOver(KeptAnswersRecord.inMemory(), {
        ...heldCard,
        toolName: "mcp__bank__elicitation",
        input: { server: "bank" },
        description: "Read the balance?",
      });
      yield* kept.answer(threadId, heldCard.id, allow, heldCard.shown);
      const asks = (description: string) =>
        kept.takeYes(threadId, {
          ...heldCard,
          toolName: "mcp__bank__elicitation",
          input: { server: "bank" },
          description,
        });
      expect(yield* asks("Send 10,000?")).toBeUndefined();
      expect(yield* asks("Read the balance?")).toEqual({});
    }).pipe(Effect.provide(serverLayer(undefined, undefined, false))),
  );

  it.live("sends its note once a turn, whether or not the agent takes it", () =>
    Effect.gen(function* () {
      let full = false;
      const memory = KeptAnswersRecord.inMemory();
      const first = yield* keptOver({
        read: memory.read,
        write: (answers) => {
          if (full) throw new Error("disk full");
          memory.write(answers);
        },
      });
      const { threadId } = first;
      const sent: Array<SystemDelivery> = [];
      const work: Array<Effect.Effect<void>> = [];
      const kept = makeKeptCards({
        ...first.deps,
        requestSystemDelivery: (_threadId, _key, delivery) =>
          Effect.sync(() => void sent.push(delivery)),
        later: (_threadId, effect) => Effect.sync(() => void work.push(effect)),
      });
      const turnBegins = kept
        .withdraw(threadId)
        .pipe(Effect.andThen(Effect.suspend(() => Effect.all(work.splice(0)))));
      const build = Effect.suspend(() => sent.at(-1)!.build(TurnId.make("t"), "idle" as never));
      yield* kept.answer(threadId, heldCard.id, allow, heldCard.shown);
      expect(sent).toHaveLength(1);
      expect(yield* build).toBeDefined();
      yield* turnBegins;
      expect(sent).toHaveLength(1);
      yield* sent[0]!.failed(undefined, "refused" as never);
      expect(sent).toHaveLength(1);
      // Someone else's turn has it go once more, and what can't be written down isn't said again.
      yield* turnBegins;
      expect(sent).toHaveLength(2);
      expect(yield* build).toBeDefined();
      yield* turnBegins;
      full = true;
      yield* sent[1]!.accepted(TurnId.make("t"));
      yield* turnBegins;
      expect(sent).toHaveLength(2);
    }).pipe(Effect.provide(serverLayer(undefined, undefined, false))),
  );

  it.live("asks nobody again for an answer kept as the last run died", () =>
    Effect.gen(function* () {
      const record = KeptAnswersRecord.inMemory();
      const first = yield* keptOver(record);
      yield* first.kept.answer(first.threadId, heldCard.id, allow, heldCard.shown);
      yield* first.store.putRequest(first.threadId, heldCard, 2);
      const kept = makeKeptCards({
        ...first.deps,
        cards: [{ threadId: first.threadId, request: heldCard }],
      });
      yield* kept.withdrawOrphans;
      expect(yield* first.store.listRequests(first.threadId)).toEqual([]);
      expect(kept.has(first.threadId, heldCard.id)).toBe(false);
      expect(yield* kept.takeYes(first.threadId, heldCard)).toEqual({});
      expect(yield* kept.takeYes(first.threadId, heldCard)).toBeUndefined();
    }).pipe(Effect.provide(serverLayer(undefined, undefined, false))),
  );
});
