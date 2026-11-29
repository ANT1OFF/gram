// Waiting on you reaches the sink's receiver as asks (`wt:<threadId>:<waitId>`): an item opens
// one, an edit shows it again under a new key, and it resolves however the item ends, in Gram or
// through `asks/answer`. A restart lists the items still open, so a receiver doesn't withdraw them.

import { describe, expect, it } from "@effect/vitest";
import type { Thread, ThreadId, WaitId, WaitItem } from "@gram/contracts";
import type { SinkBatch, SinkEvent } from "@gram/contracts/server";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest, HttpServerResponse } from "../platform/unstable.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadWaits } from "../waits/service.ts";
import { endpoint, eventually, serverLayer, setHosted, startThread } from "./acceptance-harness.ts";
import { answerAsk } from "./ask-answer.ts";
import { notifyRepeatsAsk } from "./ask-notices.ts";
import { EventSink, makeEventSink } from "./event-sink.ts";
import { ActingPerson } from "./person.ts";
import { waitAskId, waitResolution } from "./wait-asks.ts";

const receiver = Effect.gen(function* () {
  const held: Array<SinkEvent> = [];
  const server = yield* endpoint<SinkBatch>((batch) => {
    for (const event of batch.events) if (event.seq === held.length + 1) held.push(event);
    return { json: { ack: held.length } };
  });
  return { held, url: server.url };
});

const asksOf = (held: ReadonlyArray<SinkEvent>, id: string, type: string) =>
  held.filter((event) => event.type === type && event.data["id"] === id);

/** A Done posted to `asks/answer` as an embedding posts it, and what the route said. */
const postDone = (threadId: ThreadId, askId: string, shown: string) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const waits = yield* ThreadWaits;
    const sink = yield* EventSink;
    const body = JSON.stringify({
      threadId,
      requestId: askId,
      shown,
      answer: { kind: "wait", ending: "done" },
    });
    const response = yield* answerAsk(
      {
        runtimes: { respond: () => Effect.die("not a card") },
        store,
        waits: { resolve: waits.resolve, mayReach: () => Effect.succeed(true) },
        noteAnswer: (id, note) => sink.noteAnswer(id as never, note),
      },
      HttpServerRequest.fromWeb(
        new Request("http://127.0.0.1/asks/answer", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
          },
          body,
        }),
      ),
      { id: "person-7", name: "P", role: "member" },
      "signed-statement",
    );
    return HttpServerResponse.toWeb(response).status;
  });

describe("Waiting on you as asks", () => {
  it.live("an item opens an ask, an edit shows it again, and Done in Gram resolves it", () =>
    Effect.gen(function* () {
      const to = yield* receiver;
      yield* Effect.gen(function* () {
        yield* setHosted(true);
        const waits = yield* ThreadWaits;
        const thread = yield* startThread("draft it").pipe(
          Effect.provideService(ActingPerson, "person-1"),
        );
        const { item } = yield* waits.put(
          thread.id,
          { kind: "draft", title: "Mail to Kari", body: "the rollout", copy: "Hi Kari, …" },
          "agent",
        );
        const id = waitAskId(thread.id, item.id);
        const [opened] = yield* eventually(
          "the item's ask",
          Effect.sync(() => asksOf(to.held, id, "ask.opened").length === 1 && to.held),
        ).pipe(Effect.map((held) => asksOf(held, id, "ask.opened")));
        expect(opened).toMatchObject({
          threadId: thread.id,
          data: {
            id,
            kind: "wait",
            wait: "draft",
            shown: "r0",
            title: "Mail to Kari",
            body: "the rollout",
            copy: "Hi Kari, …",
            assignees: [{ kind: "person", id: "person-1" }],
          },
        });

        yield* waits.put(
          thread.id,
          { id: item.id, kind: "draft", title: "Mail to Kari, v2" },
          "agent",
        );
        const again = yield* eventually(
          "the edited item's ask",
          Effect.sync(() => asksOf(to.held, id, "ask.opened")[1]),
        );
        expect(again.data).toMatchObject({ id, shown: "r1", title: "Mail to Kari, v2" });

        yield* waits.resolve(thread.id, item.id, { by: "user", at: Date.now() });
        const resolved = yield* eventually(
          "the item's resolution",
          Effect.sync(() => asksOf(to.held, id, "ask.resolved")[0]),
        );
        // Done in Gram's own tray: how it ended, and no claim of who did it.
        expect(resolved.data).toEqual({ id, how: "done", ending: "done" });
        expect(resolved.actor).toBeUndefined();
      }).pipe(Effect.provide(serverLayer(undefined, to.url)));
    }),
  );

  it.live("an embedding's Done resolves the item as that person's, with the proof", () =>
    Effect.gen(function* () {
      const to = yield* receiver;
      yield* Effect.gen(function* () {
        yield* setHosted(true);
        const waits = yield* ThreadWaits;
        const store = yield* ThreadStore;
        const thread = yield* startThread("review it");
        const { item } = yield* waits.put(
          thread.id,
          { kind: "review", title: "Read the PR", link: "https://example.com/pr/1" },
          "agent",
        );
        const id = waitAskId(thread.id, item.id);
        yield* eventually(
          "the item's ask",
          Effect.sync(() => asksOf(to.held, id, "ask.opened").length === 1),
        );

        // A Done given to the item as it read before an edit is refused, and changes nothing.
        expect(yield* postDone(thread.id, id, "r7")).toBe(409);
        expect((yield* store.getWait(thread.id, item.id)).resolvedAt).toBeUndefined();
        // Nor is another thread's item reached through this thread's id.
        expect(yield* postDone("thread-other" as ThreadId, id, "r0")).toBe(404);

        expect(yield* postDone(thread.id, id, "r0")).toBe(200);
        const stored = yield* store.getWait(thread.id, item.id);
        expect(stored).toMatchObject({ resolvedBy: "user" });
        expect(stored.resolvedAt).toBeDefined();
        const resolved = yield* eventually(
          "the item's resolution",
          Effect.sync(() => asksOf(to.held, id, "ask.resolved")[0]),
        );
        expect(resolved).toMatchObject({
          actor: { kind: "person", id: "person-7" },
          data: {
            id,
            how: "answered",
            ending: "done",
            answeredBy: "person-7",
            proof: { statement: "signed-statement", method: "POST" },
          },
        });
        // Done twice is refused: the item no longer waits.
        expect(yield* postDone(thread.id, id, "r1")).toBe(409);
      }).pipe(Effect.provide(serverLayer(undefined, to.url)));
    }),
  );

  it.live("one member of a shared thread can't settle another member's item, here or there", () =>
    Effect.gen(function* () {
      const to = yield* receiver;
      yield* Effect.gen(function* () {
        yield* setHosted(true);
        const waits = yield* ThreadWaits;
        const store = yield* ThreadStore;
        // Ada wrote the thread's latest message, so what the agent adds waits on Ada.
        const thread = yield* startThread("ask ada").pipe(
          Effect.provideService(ActingPerson, "person-1"),
        );
        const { item } = yield* waits.put(thread.id, { kind: "action", title: "Rotate" }, "agent");
        expect(item.person).toBe("person-1");
        const id = waitAskId(thread.id, item.id);

        // Grace, who may write in the thread and reads the chip's id, is refused both ways.
        expect(yield* postDone(thread.id, id, "r0")).toBe(404);
        const tray = yield* waits
          .resolve(thread.id, item.id, { by: "user", at: Date.now() }, undefined, "person-7")
          .pipe(Effect.flip);
        expect(tray._tag).toBe("NotFound");
        expect((yield* store.getWait(thread.id, item.id)).resolvedAt).toBeUndefined();

        // Ada herself may.
        const own = yield* waits.resolve(
          thread.id,
          item.id,
          { by: "user", at: Date.now() },
          undefined,
          "person-1",
        );
        expect(own.changed).toBe(true);
      }).pipe(Effect.provide(serverLayer(undefined, to.url)));
    }),
  );

  it.live("an answer to a desktop's ask is refused, saying where it is answered", () =>
    Effect.gen(function* () {
      const to = yield* receiver;
      yield* Effect.gen(function* () {
        const store = yield* ThreadStore;
        const thread = yield* startThread("anything");
        const body = JSON.stringify({
          threadId: thread.id,
          requestId: "d-0123456789abcdef0123456789abcdef",
          answer: { kind: "wait", ending: "done" },
        });
        const response = yield* answerAsk(
          { runtimes: { respond: () => Effect.die("not a card") }, store },
          HttpServerRequest.fromWeb(
            new Request("http://127.0.0.1/asks/answer", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "content-length": String(Buffer.byteLength(body)),
              },
              body,
            }),
          ),
          { id: "person-7", name: "P", role: "member" },
          "signed",
        );
        const web = HttpServerResponse.toWeb(response);
        expect(web.status).toBe(409);
        expect(yield* Effect.promise(() => web.json())).toEqual({
          _tag: "InvalidState",
          message: "This item lives on a desktop. Answer it in Gram there.",
        });
      }).pipe(Effect.provide(serverLayer(undefined, to.url)));
    }),
  );

  it.live("a restart lists the items still open, so the receiver keeps their asks", () =>
    Effect.gen(function* () {
      const to = yield* receiver;
      const threadId = "thread-w" as ThreadId;
      const item: WaitItem = {
        id: "w-1a2b3c4d" as WaitId,
        kind: "decision",
        title: "Pick a region",
        source: "agent",
        createdAt: 1,
        revision: 2,
      };
      yield* makeEventSink({
        endpoint: { url: to.url, token: "sink-token" },
        file: ":memory:",
        on: Effect.succeed(true),
        threads: Effect.succeed([
          {
            id: threadId,
            title: "w",
            model: { agent: "claude", model: "opus" },
          } as unknown as Thread,
        ]),
        waits: {
          open: Effect.succeed([{ threadId, items: [item] }]),
          get: () => Effect.succeed(undefined),
        },
        retryBase: Duration.millis(5),
        recheck: Duration.millis(5),
      });
      const id = waitAskId(threadId, item.id);
      yield* eventually(
        "the start and the item's ask",
        Effect.sync(() => to.held.length >= 2),
      );
      expect(to.held[0]).toMatchObject({
        type: "sink.started",
        data: { restarted: true, openAsks: [{ id, shown: "r2" }] },
      });
      expect(to.held[1]).toMatchObject({
        type: "ask.opened",
        threadId,
        data: { id, kind: "wait", wait: "decision", shown: "r2" },
      });
    }),
  );
});

const doneAt = (resolvedAt: number): WaitItem => ({
  id: "w-1" as WaitId,
  kind: "action",
  title: "t",
  source: "agent",
  createdAt: 1,
  resolvedAt,
  resolvedBy: "user",
});

describe("a Done's proof", () => {
  const proof = { statement: "s", method: "POST", path: "/asks/answer", body: "{}" };

  it("goes only with the resolution it was given for, never one another Done made", () => {
    const note = { answeredBy: "person-7", proof, resolvedAt: 100 };
    expect(waitResolution("wt:t:w-1", doneAt(100), note)).toMatchObject({
      how: "answered",
      answeredBy: "person-7",
      proof,
    });
    // The tray's Done won, at another time: its resolution carries nobody's proof.
    expect(waitResolution("wt:t:w-1", doneAt(101), note)).toEqual({
      id: "wt:t:w-1",
      how: "done",
      ending: "done",
    });
    expect(waitResolution("wt:t:w-1", doneAt(100), { answeredBy: "person-7", proof })).toEqual({
      id: "wt:t:w-1",
      how: "done",
      ending: "done",
    });
  });
});

describe("an orchestrator's notification that repeats an ask", () => {
  const orchestrator = {
    id: "orch" as ThreadId,
    role: "orchestrator",
    workspaceId: "ws-1",
  } as unknown as Thread;
  const worker = { id: "worker" as ThreadId, workspaceId: "ws-1" } as unknown as Thread;
  const store = (cards: number) => ({
    getSettings: Effect.succeed({ hosting: { enabled: true } } as never),
    getThread: (id: ThreadId) => Effect.succeed(id === orchestrator.id ? orchestrator : worker),
    listThreads: Effect.succeed([orchestrator, worker]),
    listRequests: (id: ThreadId) =>
      Effect.succeed((id === worker.id ? Array.from({ length: cards }, () => ({})) : []) as never),
  });
  const config = { asksNotifyPeople: true, eventSink: { url: "http://sink", token: "t" } };

  it.effect("is dropped when the receiver notifies people and a worker's card is open", () =>
    Effect.gen(function* () {
      expect(yield* notifyRepeatsAsk(config, store(1), orchestrator.id, "needsInput")).toBe(true);
      // Without the capability, with nothing open, or of another kind, it goes as before.
      expect(
        yield* notifyRepeatsAsk(
          { eventSink: config.eventSink },
          store(1),
          orchestrator.id,
          "needsInput",
        ),
      ).toBe(false);
      expect(yield* notifyRepeatsAsk(config, store(0), orchestrator.id, "needsInput")).toBe(false);
      expect(yield* notifyRepeatsAsk(config, store(1), orchestrator.id, "done")).toBe(false);
      expect(yield* notifyRepeatsAsk(config, store(1), worker.id, "needsInput")).toBe(false);
    }),
  );
});
