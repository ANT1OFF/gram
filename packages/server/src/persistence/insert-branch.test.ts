import { describe, expect, it } from "@effect/vitest";
import type { GramUIMessage, QueueItemId, Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ThreadStore } from "./thread-store.ts";

const thread = (id: string, projectId: string) =>
  ({
    id,
    projectId,
    title: id,
    userNamed: false,
    model: { agent: "claude", model: "opus" },
    mode: "default",
    checkout: { kind: "main", path: "/work" },
    labels: [],
    pinned: false,
    parked: false,
    unread: false,
    createdAt: 1,
    lastActivityAt: 1,
  }) as unknown as Thread;

const said = (id: string, text: string): GramUIMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
});

describe("a branch's first write", () => {
  it.effect("holds its messages and what it is sent, or leaves nothing at all", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const project = yield* store.ensureProject({ root: "/work", name: "work" });
      const from = (yield* store.insertThread(thread("source", project.id))).id;
      const whole = thread("whole", project.id);
      const queued = [{ id: "first" as QueueItemId, input: { text: "go on" }, actor: "server" }];
      yield* store.insertBranch(whole, {
        from,
        messages: [said("1", "one"), said("2", "two")],
        queued: queued as never,
      });
      expect((yield* store.listMessages(whole.id)).map(({ id }) => id)).toEqual(["1", "2"]);
      expect(yield* store.listQueue(whole.id)).toEqual(queued);

      const cut = thread("cut", project.id);
      const failed = yield* Effect.exit(
        store.insertBranch(cut, {
          from,
          messages: [said("1", "one"), said("1", "the same id")],
          queued: queued as never,
        }),
      );
      expect(Exit.isFailure(failed)).toBe(true);
      expect(yield* store.getThread("cut" as ThreadId).pipe(Effect.option)).toEqual(Option.none());
      expect(yield* store.listMessages(cut.id)).toEqual([]);
      expect(yield* store.listQueue(cut.id)).toEqual([]);
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:").pipe(Layer.orDie))),
  );
});
