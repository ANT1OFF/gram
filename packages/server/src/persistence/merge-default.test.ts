import { Thread, type ThreadId } from "@gram/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SqlClient } from "../platform/unstable.ts";
import { ThreadStore } from "./thread-store.ts";

// Invented repositories and threads only: no real pull request, account or database. Nothing in
// Gram arms a default merge yet, so each one here is written as its observer would write it.
const pr = { repo: "acme/app", number: 12 };

const manual = { method: "squash", allowedBy: "user", setAt: 1 } as const;
const byDefault = (authorization: string) => ({ ...manual, defaultAuthorization: authorization });

const threadOf = (id: string, mergeWhenReady?: object) =>
  Schema.decodeUnknownSync(Thread)({
    id,
    projectId: "default-project",
    title: id,
    userNamed: false,
    model: { agent: "claude", model: "synthetic" },
    mode: "default",
    checkout: { kind: "main", path: "/invented/default" },
    labels: [],
    pinned: false,
    parked: false,
    unread: false,
    createdAt: 1,
    lastActivityAt: 1,
    ...(mergeWhenReady === undefined ? {} : { boundPr: { ...pr, monitor: false, mergeWhenReady } }),
  });

const gram = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projects (id, root, name)
    VALUES ('default-project', '/invented/default', 'default')`;
  /** A thread holding `intent` on #12, with its default's decision standing when it has one. */
  const holding = (id: string, intent: object, authorization?: string) =>
    Effect.gen(function* () {
      if (authorization !== undefined)
        yield* store.recordPrMergeDecision({
          ...pr,
          kind: "defaultArmed",
          actor: "observer",
          owner: id,
          authorization,
        });
      yield* store.insertThread(threadOf(id, intent));
      return id as ThreadId;
    });
  const intentOf = (id: ThreadId) =>
    store.getThread(id).pipe(Effect.map((t) => t.boundPr?.mergeWhenReady));
  const fence = (id: ThreadId) =>
    store.reserveMergeFence(
      { key: "acme/app#main", moved: [], pending: { pr, threadId: id, head: "h", at: 1 } },
      pr,
      id,
    );
  return { store, sql, holding, intentOf, fence };
});

describe("a default merge's authorization", () => {
  for (const kind of ["stopped", "declined"] as const)
    it.effect(`another thread's ${kind} revokes it with the decision`, () =>
      Effect.gen(function* () {
        const { store, holding, intentOf } = yield* gram;
        const owner = yield* holding("owner", byDefault("auth-1"), "auth-1");
        expect(yield* intentOf(owner)).toMatchObject({ defaultAuthorization: "auth-1" });
        yield* store.recordPrMergeDecision({ ...pr, kind, actor: "someone-else" });
        expect(yield* intentOf(owner)).toBeUndefined();
        expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind, actor: "someone-else" });
      }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
    );

  it.effect("the owner's own stop revokes it in the edit it makes", () =>
    Effect.gen(function* () {
      const { store, holding } = yield* gram;
      const owner = yield* holding("owner", byDefault("auth-1"), "auth-1");
      yield* store.updateThreadDeciding(
        owner,
        (t) => ({ ...t, title: "stopped it" }),
        () => ({ ...pr, kind: "stopped", actor: owner }),
      );
      const after = yield* store.getThread(owner);
      expect(after.title).toBe("stopped it");
      expect(after.boundPr?.mergeWhenReady).toBeUndefined();
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );

  it.effect("a stop never takes a manual intent, nor a default it didn't land on", () =>
    Effect.gen(function* () {
      const { store, holding, intentOf } = yield* gram;
      const person = yield* holding("person", manual);
      yield* store.recordPrMergeDecision({ ...pr, kind: "stopped", actor: "someone-else" });
      expect(yield* intentOf(person)).toEqual(manual);
      // An arm after the stop, and a stop on it: only a default's own decision is revoked.
      yield* store.recordPrMergeDecision({ ...pr, kind: "armed", actor: "person" });
      yield* store.recordPrMergeDecision({ ...pr, kind: "declined", actor: "host" });
      expect(yield* intentOf(person)).toEqual(manual);
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );

  it.effect("a weak decision never revokes it", () =>
    Effect.gen(function* () {
      const { store, holding, intentOf } = yield* gram;
      const owner = yield* holding("owner", byDefault("auth-1"), "auth-1");
      yield* store.recordPrMergeDecision({ ...pr, kind: "uncertain", actor: "runtime" });
      expect(yield* intentOf(owner)).toMatchObject({ defaultAuthorization: "auth-1" });
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "defaultArmed",
        authorization: "auth-1",
      });
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );
});

describe("the launch fence's last check of a default", () => {
  it.effect("lets a default through on its own standing decision", () =>
    Effect.gen(function* () {
      const { store, holding, fence } = yield* gram;
      expect(yield* fence(yield* holding("owner", byDefault("auth-1"), "auth-1"))).toBe(true);
      expect((yield* store.listMergeFences).length).toBe(1);
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );

  it.effect("a manual intent is let through whatever the record says", () =>
    Effect.gen(function* () {
      const { store, holding, fence } = yield* gram;
      const person = yield* holding("person", manual);
      yield* store.reserveMergeRequest("card-1", person, { pr, decliner: "user" });
      expect(yield* fence(person)).toBe(true);
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );

  it.effect("refuses one whose decision was replaced, and takes it off the thread", () =>
    Effect.gen(function* () {
      const { store, holding, intentOf, fence } = yield* gram;
      const owner = yield* holding("owner", byDefault("auth-1"), "auth-1");
      yield* store.recordPrMergeDecision({
        ...pr,
        kind: "defaultArmed",
        actor: "observer",
        owner: "owner",
        authorization: "auth-2",
      });
      expect(yield* fence(owner)).toBe(false);
      expect(yield* intentOf(owner)).toBeUndefined();
      expect(yield* store.listMergeFences).toEqual([]);
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );

  it.effect("refuses one while a merge card waits on the pull request", () =>
    Effect.gen(function* () {
      const { store, sql, holding, intentOf, fence } = yield* gram;
      const owner = yield* holding("owner", byDefault("auth-1"), "auth-1");
      yield* store.reserveMergeRequest("card-1", "asker" as ThreadId, { pr, decliner: "user" });
      expect(yield* fence(owner)).toBe(false);
      expect(yield* intentOf(owner)).toBeUndefined();
      expect(yield* sql`SELECT request_id FROM pr_merge_requests`).toEqual([
        { request_id: "card-1" },
      ]);
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );

  it.effect("refuses one on a pull request that isn't the thread's main binding", () =>
    Effect.gen(function* () {
      const { store, fence } = yield* gram;
      yield* store.recordPrMergeDecision({
        ...pr,
        kind: "defaultArmed",
        actor: "observer",
        owner: "owner",
        authorization: "auth-1",
      });
      const thread = Schema.decodeUnknownSync(Thread)({
        ...threadOf("owner"),
        boundPr: { repo: "acme/app", number: 40, monitor: false },
        extraPrs: [{ ...pr, monitor: false, mergeWhenReady: byDefault("auth-1") }],
      });
      yield* store.insertThread(thread);
      expect(yield* fence(thread.id)).toBe(false);
      expect((yield* store.getThread(thread.id)).extraPrs?.[0]?.mergeWhenReady).toBeUndefined();
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );
});

describe("a thread coming into the store with an intent", () => {
  it.effect("leaves a weak decision on its pull request, never over one there", () =>
    Effect.gen(function* () {
      const { store, holding } = yield* gram;
      yield* holding("person", manual);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "uncertain",
        actor: "ingress",
        owner: "person",
      });
      yield* store.recordPrMergeDecision({ ...pr, number: 13, kind: "stopped", actor: "user" });
      yield* store.insertThread(
        Schema.decodeUnknownSync(Thread)({
          ...threadOf("other"),
          boundPr: { ...pr, number: 13, monitor: false, mergeWhenReady: manual },
        }),
      );
      expect(yield* store.prMergeDecision({ ...pr, number: 13 })).toMatchObject({
        kind: "stopped",
        actor: "user",
      });
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );

  it.effect("drops a default whose decision doesn't stand", () =>
    Effect.gen(function* () {
      const { store, holding, intentOf } = yield* gram;
      const owner = yield* holding("owner", byDefault("auth-1"));
      expect(yield* intentOf(owner)).toBeUndefined();
      expect((yield* store.getThread(owner)).boundPr).toMatchObject(pr);
      const kept = yield* holding("kept", byDefault("auth-3"), "auth-3");
      expect(yield* intentOf(kept)).toMatchObject({ defaultAuthorization: "auth-3" });
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );
});
