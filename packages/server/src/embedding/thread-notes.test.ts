// Whose words a platform's note brings into a thread: the people it names, nobody signed in, or, where
// it says neither or can't be read, somebody who can't be told.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ThreadStore } from "../persistence/thread-store.ts";
import { othersWrote } from "../persistence/thread-words.ts";
import { RuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { EmbedInbound, type EmbedHandler } from "./inbound.ts";
import { ThreadNotesInboundLive } from "./thread-notes.ts";

const noted = (said: Record<string, unknown>) =>
  Effect.gen(function* () {
    const handlers = new Map<string, EmbedHandler>();
    yield* Layer.build(
      ThreadNotesInboundLive.pipe(
        Layer.provide(
          Layer.succeed(EmbedInbound, {
            route: (method, name, handler) =>
              Effect.sync(() => void handlers.set(`${method} ${name}`, handler)),
            respond: () => Effect.succeed(undefined),
          }),
        ),
      ),
    );
    const store = yield* ThreadStore;
    const { id } = yield* (yield* ThreadRuntimes).create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
    });
    const sent = handlers.get("POST thread-notes")!({
      threadId: id,
      key: "ask-1",
      text: "A person approved: Push to acme/site?",
      ...said,
    });
    return { id, sent, store };
  });

const wordsAfter = (said: Record<string, unknown>) =>
  Effect.gen(function* () {
    const { id, sent, store } = yield* noted(said);
    yield* sent.pipe(Effect.forkScoped({ startImmediately: true }));
    yield* waitFor(
      "the note in the thread",
      Effect.map(store.listMessages(id), (messages) =>
        JSON.stringify(messages).includes("Push to acme/site?"),
      ),
    );
    const messages = JSON.stringify(yield* store.listMessages(id));
    return { messages, words: yield* store.threadWords(id) };
  });

describe("a note from the platform", () => {
  it.live("counts the people it names as having written, and doesn't show them", () =>
    Effect.gen(function* () {
      const { messages, words } = yield* wordsAfter({ people: ["u-ada", "u-bo"] });
      expect(words).toEqual({
        people: ["u-ada", "u-bo"],
        unknown: true,
        writers: ["u-ada", "u-bo"],
        untold: false,
      });
      expect(messages).not.toContain("u-ada");
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.live("that the thread's own person answered leaves nobody else as having written", () =>
    Effect.gen(function* () {
      const { words } = yield* wordsAfter({ people: ["u-ada"] });
      expect(othersWrote(words, "u-ada")).toBe(false);
      expect(othersWrote(words, "u-bo")).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.live.each([
    ["nobody signed in", { fromOutside: true }, false],
    ["nobody it can tell", {}, true],
    ["something else than true", { fromOutside: "yes" }, true],
  ] as const)("that says it is from %s names no writer", ([, said, untold]) =>
    Effect.gen(function* () {
      const { words } = yield* wordsAfter(said);
      expect(words).toEqual({ people: [], unknown: true, writers: [], untold });
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.effect.each([
    { people: [] },
    { people: ["not an id"] },
    { people: ["u-ada", 7] },
    { people: "u-ada" },
    { people: ["u-ada"], fromOutside: true },
    { people: Array.from({ length: 101 }, (_, at) => `u-${at}`) },
  ])("is refused, and counts for nothing, with %j", (said) =>
    Effect.gen(function* () {
      const { id, sent, store } = yield* noted(said);
      expect(yield* sent).toMatchObject({ status: 400 });
      expect((yield* store.threadWords(id)).writers).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );
});
