import { describe, expect, it } from "@effect/vitest";
import {
  FS_RESOLVE_LIMIT,
  type GramUIMessage,
  MESSAGE_USER,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import { makeWrittenPaths } from "./written-paths.ts";

const threadId = "t" as ThreadId;

const text = (value: string) => ({ type: "text", text: value });
const say = (store: ThreadStoreShape, id: string, ...parts: ReadonlyArray<object>) =>
  store.upsertMessage(threadId, { id, role: "assistant", parts } as never);

/** A store with one thread, and how many messages were read from it. */
const fixture = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const project = yield* store.ensureProject({ root: "/work/repo", name: "repo" });
  yield* store.insertThread({
    id: threadId,
    projectId: project.id,
    title: "t",
    userNamed: false,
    model: { agent: "claude", model: "opus" },
    mode: "default",
    checkout: { kind: "main", path: "/work/repo" },
    labels: [],
    pinned: false,
    parked: false,
    unread: false,
    createdAt: 1,
    lastActivityAt: 1,
  } as unknown as Thread);
  const reads: Array<string> = [];
  const live: Array<GramUIMessage> = [];
  const writes = makeWrittenPaths(
    {
      feedRevision: store.feedRevision,
      messageTextsAfter: (id, after, limit) =>
        store
          .messageTextsAfter(id, after, limit)
          .pipe(Effect.tap((page) => Effect.sync(() => reads.push(...page.map((m) => m.id))))),
    },
    () => Effect.sync(() => live),
  );
  return { store, reads, writes, live };
});

const withStore = <A, E>(effect: Effect.Effect<A, E, ThreadStore>) =>
  effect.pipe(Effect.provide(ThreadStore.layerSqlite(":memory:").pipe(Layer.orDie)));

describe("makeWrittenPaths", () => {
  it.effect("counts what a reply still being written says", () =>
    withStore(
      Effect.gen(function* () {
        const { writes, live } = yield* fixture;
        expect(yield* writes(threadId, "/out/now.md")).toBe(false);
        live.push({
          id: "live",
          role: "assistant",
          parts: [{ type: "text", text: "See `/out/now.md`" }],
        });
        expect(yield* writes(threadId, "/out/now.md")).toBe(true);
        expect(yield* writes(threadId, "/other/now.md")).toBe(false);
        live.push({
          id: "sent",
          role: "assistant",
          parts: [
            { type: "text", text: "[r](/out/my%20report.md)" },
            {
              type: "dynamic-tool",
              toolName: MESSAGE_USER,
              toolCallId: "c",
              state: "output-available",
              input: { text: "See `/out/sent.md`" },
              output: {},
            },
          ],
        });
        expect(yield* writes(threadId, "/out/my report.md")).toBe(true);
        expect(yield* writes(threadId, "/out/sent.md")).toBe(true);
      }),
    ),
  );

  it.effect("reads each message once for a whole call's paths, then only what changed", () =>
    withStore(
      Effect.gen(function* () {
        const { store, reads, writes } = yield* fixture;
        const count = 130;
        for (let i = 0; i < count; i++) yield* say(store, `m${i}`, text(`Wrote /out/${i}.md.`));
        const asked = Array.from({ length: FS_RESOLVE_LIMIT }, (_, i) => `/out/${i * 4}.md`);
        const answers = yield* Effect.forEach(asked, (path) => writes(threadId, path), {
          concurrency: 8,
        });
        expect(answers).toEqual(asked.map((_, i) => i * 4 < count));
        expect(reads).toEqual(Array.from({ length: count }, (_, i) => `m${i}`));

        reads.length = 0;
        yield* writes(threadId, "/out/1.md");
        expect(reads).toEqual([]);

        yield* say(store, "new", text("Also `/out/new.md:3`"));
        expect(yield* writes(threadId, "/out/new.md")).toBe(true);
        expect(reads).toEqual(["new"]);
      }),
    ),
  );

  it.effect("takes a path from text alone, never from what a tool was given", () =>
    withStore(
      Effect.gen(function* () {
        const { store, writes } = yield* fixture;
        yield* say(store, "a", text("Read it."), {
          type: "dynamic-tool",
          toolName: "Read",
          toolCallId: "c",
          state: "output-available",
          input: { path: "/etc/hosts" },
          output: "see /etc/passwd.d/a.conf",
        });
        expect(yield* writes(threadId, "/etc/hosts")).toBe(false);
        expect(yield* writes(threadId, "/etc/passwd.d/a.conf")).toBe(false);
        expect(yield* writes("gone" as ThreadId, "/etc/hosts")).toBe(false);
      }),
    ),
  );

  it.effect("stops vouching for a path once its message is rewritten or removed", () =>
    withStore(
      Effect.gen(function* () {
        const { store, writes } = yield* fixture;
        yield* say(store, "a", text("Wrote /out/both.md and /out/a.md"));
        yield* say(store, "b", text("Wrote /out/both.md"));
        expect(yield* writes(threadId, "/out/a.md")).toBe(true);

        yield* say(store, "a", text("Never mind."));
        expect(yield* writes(threadId, "/out/a.md")).toBe(false);
        expect(yield* writes(threadId, "/out/both.md")).toBe(true);

        yield* store.deleteMessage(threadId, "b");
        expect(yield* writes(threadId, "/out/both.md")).toBe(false);
      }),
    ),
  );
});
