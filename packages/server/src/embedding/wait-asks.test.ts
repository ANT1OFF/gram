// Waiting on you reaches the sink's receiver as asks (`wt:<threadId>:<waitId>`): an item opens
// one, an edit shows it again under a new key, and it resolves however the item ends, in Gram or
// through `asks/answer`. A restart lists the items still open, so a receiver doesn't withdraw them.

import { describe, expect, it, vi } from "@effect/vitest";
import {
  type Thread,
  type ThreadId,
  WAIT_RESOLVE_UNDO_MS,
  type WaitId,
  type WaitItem,
  waitAskId,
} from "@gram/contracts";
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
import { waitResolution } from "./wait-asks.ts";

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

/** An answer to an item posted to `asks/answer` as an embedding posts it, and what the route said. */
const post = (
  threadId: ThreadId,
  askId: string,
  shown: string,
  ending: "done" | "undone" = "done",
  person = "person-7",
) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const waits = yield* ThreadWaits;
    const sink = yield* EventSink;
    const body = JSON.stringify({
      threadId,
      requestId: askId,
      shown,
      answer: { kind: "wait", ending },
    });
    const response = yield* answerAsk(
      {
        runtimes: { respond: () => Effect.die("not a card") },
        store,
        waits: {
          get: (thread: ThreadId, wait: WaitId) =>
            store.getWait(thread, wait).pipe(Effect.orElseSucceed(() => undefined)),
          resolve: waits.resolve,
          mayReach: () => Effect.succeed(true),
        },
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
      { id: person, name: "P", role: "member" },
      "signed-statement",
    );
    const web = HttpServerResponse.toWeb(response);
    return { status: web.status, body: yield* Effect.promise(() => web.json()) };
  });

const postDone = (threadId: ThreadId, askId: string, shown: string) =>
  post(threadId, askId, shown).pipe(Effect.map(({ status }) => status));

/** A thread with one open item, whose ask the receiver has. */
const oneOpen = (held: ReadonlyArray<SinkEvent>) =>
  Effect.gen(function* () {
    yield* setHosted(true);
    const waits = yield* ThreadWaits;
    const thread = yield* startThread("send it");
    const { item } = yield* waits.put(thread.id, { kind: "action", title: "Rotate" }, "agent");
    const id = waitAskId(thread.id, item);
    yield* eventually(
      "the item's ask",
      Effect.sync(() => asksOf(held, id, "ask.opened").length === 1),
    );
    return { waits, thread, item, id };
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
        const id = waitAskId(thread.id, item);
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
        const id = waitAskId(thread.id, item);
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
        const id = waitAskId(thread.id, item);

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

  it.live(
    "an item reopened in Gram opens an ask of its own, and the settled one stays settled",
    () =>
      Effect.gen(function* () {
        const to = yield* receiver;
        yield* Effect.gen(function* () {
          const { waits, thread, item, id } = yield* oneOpen(to.held);
          for (const again of [`${id}.1`, `${id}.2`]) {
            yield* waits.resolve(thread.id, item.id, { by: "user", at: Date.now() });
            yield* waits.resolve(thread.id, item.id, undefined);
            const opened = yield* eventually(
              "the reopened item's ask",
              Effect.sync(() => asksOf(to.held, again, "ask.opened")[0]),
            );
            expect(opened.data).toMatchObject({ kind: "wait", title: "Rotate" });
            expect(opened.data["undoneBy"]).toBeUndefined();
          }
          expect(asksOf(to.held, id, "ask.opened")).toHaveLength(1);
          expect(asksOf(to.held, id, "ask.resolved")).toHaveLength(1);

          // An edit keeps the ask it has, and its Done goes with the person's proof as any other.
          yield* waits.put(
            thread.id,
            { id: item.id, kind: "action", title: "Rotate both" },
            "agent",
          );
          const edited = yield* eventually(
            "the edit",
            Effect.sync(() => asksOf(to.held, `${id}.2`, "ask.opened")[1]),
          );
          expect(yield* postDone(thread.id, `${id}.2`, String(edited.data["shown"]))).toBe(200);
          const resolved = yield* eventually(
            "its Done",
            Effect.sync(() => asksOf(to.held, `${id}.2`, "ask.resolved")[0]),
          );
          expect(resolved.data).toMatchObject({ how: "answered", answeredBy: "person-7" });
        }).pipe(Effect.provide(serverLayer(undefined, to.url)));
      }),
  );

  it.live("a person takes back their own Done, once, and nobody else's", () =>
    Effect.gen(function* () {
      const to = yield* receiver;
      yield* Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { thread, item, id } = yield* oneOpen(to.held);
        const isOpen = store
          .getWait(thread.id, item.id)
          .pipe(Effect.map((stored) => stored.resolvedAt === undefined));

        // Nothing to take back before a Done.
        expect((yield* post(thread.id, id, "r0", "undone")).status).toBe(409);
        const done = yield* post(thread.id, id, "r0");
        expect(done).toEqual({ status: 200, body: { undoMs: WAIT_RESOLVE_UNDO_MS } });
        yield* eventually(
          "the Done",
          Effect.sync(() => asksOf(to.held, id, "ask.resolved")[0]),
        );
        expect((yield* post(thread.id, id, "r0", "undone", "person-8")).status).toBe(409);
        expect((yield* post(thread.id, id, "r9", "undone")).status).toBe(409);
        expect(yield* isOpen).toBe(false);

        expect(yield* post(thread.id, id, "r0", "undone")).toEqual({ status: 200, body: {} });
        expect(yield* isOpen).toBe(true);
        const again = yield* eventually(
          "the item waits again",
          Effect.sync(() => asksOf(to.held, `${id}.1`, "ask.opened")[0]),
        );
        // Both steps are on the record, each with who: the Done on the settled ask, the Undo here.
        expect(asksOf(to.held, id, "ask.resolved")[0]?.data["answeredBy"]).toBe("person-7");
        expect(again.data).toMatchObject({ follows: id, undoneBy: "person-7" });
        expect((yield* post(thread.id, id, "r0", "undone")).status).toBe(409);
        // The settled ask's id answers nothing any more, though the item it was of is open.
        expect((yield* post(thread.id, id, "r2")).status).toBe(409);
        expect(yield* isOpen).toBe(true);
      }).pipe(Effect.provide(serverLayer(undefined, to.url)));
    }),
  );

  it.live("a Done is taken back for as long as the tray's Undo, and no longer", () =>
    Effect.gen(function* () {
      const to = yield* receiver;
      yield* Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { thread, item, id } = yield* oneOpen(to.held);
        const start = Date.now();
        vi.useFakeTimers({ toFake: ["Date"], now: start });
        yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));

        expect(yield* postDone(thread.id, id, "r0")).toBe(200);
        vi.setSystemTime(start + WAIT_RESOLVE_UNDO_MS);
        expect((yield* post(thread.id, id, "r0", "undone")).status).toBe(200);

        expect(yield* postDone(thread.id, `${id}.1`, "r2")).toBe(200);
        vi.setSystemTime(start + 2 * WAIT_RESOLVE_UNDO_MS + 1);
        expect((yield* post(thread.id, `${id}.1`, "r2", "undone")).status).toBe(409);
        expect((yield* store.getWait(thread.id, item.id)).resolvedAt).toBeDefined();
      }).pipe(Effect.provide(serverLayer(undefined, to.url)), Effect.scoped);
    }),
  );

  it.live("of two Dones at once the one taken keeps who gave it, with the proof", () =>
    Effect.gen(function* () {
      const to = yield* receiver;
      yield* Effect.gen(function* () {
        const { thread, id } = yield* oneOpen(to.held);
        const said = yield* Effect.all(
          [post(thread.id, id, "r0"), post(thread.id, id, "r0", "done", "person-8")],
          { concurrency: "unbounded" },
        );
        expect(said.map(({ status }) => status).toSorted()).toEqual([200, 409]);
        const resolved = yield* eventually(
          "the Done",
          Effect.sync(() => asksOf(to.held, id, "ask.resolved")[0]),
        );
        expect(resolved.data).toMatchObject({
          how: "answered",
          answeredBy: said[0].status === 200 ? "person-7" : "person-8",
          proof: { statement: "signed-statement" },
        });
      }).pipe(Effect.provide(serverLayer(undefined, to.url)));
    }),
  );

  it.live("a Done in Gram's own tray is not taken back through an ask", () =>
    Effect.gen(function* () {
      const to = yield* receiver;
      yield* Effect.gen(function* () {
        const { waits, thread, item, id } = yield* oneOpen(to.held);
        yield* waits.resolve(thread.id, item.id, { by: "user", at: Date.now() });
        expect((yield* post(thread.id, id, "r0", "undone")).status).toBe(409);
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
      const id = waitAskId(threadId, item);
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
