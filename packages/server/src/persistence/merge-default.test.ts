import { type MergeIntent, Thread, ThreadId } from "@gram/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SqlClient } from "../platform/unstable.ts";
import { MergeVetoNotes, type VetoNotes } from "./merge-default.ts";
import { armDefaultDecision, writePrMergeDecision } from "./pr-merge-decisions.ts";
import { clonedTestStore } from "./test-database.ts";
import { ThreadStore } from "./thread-store.ts";

// Invented repositories and threads only: no real pull request, account or database. Nothing in
// Gram arms a default merge yet, so each one here is armed as stage 3 will: the conditional
// insert (`armDefaultDecision`), then the thread's intent written through the store's checks.
const pr = { repo: "acme/app", number: 12 };

const manual: MergeIntent = { method: "squash", allowedBy: "user", setAt: 1 };

const threadOf = (id: string, more: Record<string, unknown> = {}) =>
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
    ...more,
  });

const bound = (mergeWhenReady?: MergeIntent, number = pr.number) => ({
  ...pr,
  number,
  monitor: false,
  ...(mergeWhenReady === undefined ? {} : { mergeWhenReady }),
});

const gram = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projects (id, root, name)
    VALUES ('default-project', '/invented/default', 'default')`;
  /** A thread binding #12 (or `number`) with no intent. */
  const binding = (id: string, number = pr.number) =>
    store
      .insertThread(threadOf(id, { boundPr: bound(undefined, number) }))
      .pipe(Effect.map((t) => t.id));
  /** Arms #12's merge by default for `id`, as stage 3 will; its authorization. */
  const armDefault = (id: ThreadId, number = pr.number) =>
    Effect.gen(function* () {
      const authorization = yield* armDefaultDecision(sql, { ...pr, number }, id, 2);
      if (authorization === undefined) return yield* Effect.die("the default wasn't armed");
      yield* store.updateThread(id, (t) => ({
        ...t,
        boundPr: bound({ ...manual, defaultAuthorization: authorization }, number),
      }));
      return authorization;
    });
  const intentOf = (id: ThreadId) =>
    store.getThread(id).pipe(Effect.map((t) => t.boundPr?.mergeWhenReady));
  /** The launch fence for `id`'s merge of #12, under `authorization` or as a manual launch. */
  const fence = (id: ThreadId, authorization?: string) =>
    store.reserveMergeFence(
      {
        key: "acme/app#main",
        moved: [],
        pending: {
          pr,
          threadId: id,
          head: "h",
          at: 1,
          ...(authorization ? { authorization } : {}),
        },
      },
      pr,
      id,
    );
  return { store, sql, binding, armDefault, intentOf, fence };
});

describe("arming a merge by default", () => {
  it.effect(
    "the store barrier and a missing or invalid cutoff block even the conditional insert",
    () =>
      Effect.gen(function* () {
        const { sql, store } = yield* gram;
        const arm = () => armDefaultDecision(sql, pr, "owner", 2);
        yield* sql`INSERT INTO pr_merge_decision_marks (key,at) VALUES ('uncertain',1)`;
        expect(yield* arm()).toBeUndefined();
        yield* sql`DELETE FROM pr_merge_decision_marks`;
        expect(yield* arm()).toBeUndefined();
        yield* sql`INSERT INTO pr_merge_decision_marks (key,at) VALUES ('since','broken')`;
        expect(yield* arm()).toBeUndefined();
        expect(yield* store.prMergeDecision(pr)).toBeUndefined();
        yield* sql`UPDATE pr_merge_decision_marks SET at=1`;
        expect(yield* arm()).toEqual(expect.any(String));
      }).pipe(Effect.provide(clonedTestStore)),
  );

  it.effect(
    "a parked owner, a duplicate extra and unreadable live or parked claims each block an otherwise eligible arm",
    () =>
      Effect.gen(function* () {
        const { store, sql, binding } = yield* gram;
        const owner = yield* binding("owner");
        const arm = () => store.armDefault(owner, pr, () => true);
        yield* store.updateThread(owner, (t) => ({ ...t, parked: true }));
        expect(yield* arm()).toBeUndefined();
        yield* store.updateThread(owner, (t) => ({ ...t, parked: false }));
        yield* sql`UPDATE threads SET thread_json=json_set(thread_json,'$.extraPrs',json(${JSON.stringify([bound()])})) WHERE id=${owner}`;
        expect(yield* arm()).toBeUndefined();
        yield* sql`UPDATE threads SET thread_json=json_remove(thread_json,'$.extraPrs') WHERE id=${owner}`;
        yield* sql`INSERT INTO threads (id,project_id,created_at,last_activity_at,thread_json) VALUES ('unknown','default-project',1,1,'{')`;
        expect(yield* arm()).toBeUndefined();
        yield* sql`UPDATE threads SET parked=1 WHERE id='unknown'`;
        expect(yield* arm()).toBeUndefined();
        yield* sql`DELETE FROM threads WHERE id='unknown'`;
        expect((yield* arm())?.id).toBe(owner);
      }).pipe(Effect.provide(clonedTestStore)),
  );

  it.effect("the grant and its main intent commit together or both roll back", () =>
    Effect.gen(function* () {
      const { sql, store, binding, intentOf } = yield* gram;
      const id = yield* binding("owner");
      const arm = () =>
        store.armDefault(id, pr, (owner, context) => context.caller?.id === owner.id);
      expect(yield* store.armDefault(id, pr, () => false)).toBeUndefined();
      const other = yield* binding("other");
      yield* store.updateThread(other, (t) => ({ ...t, parked: true }));
      expect(yield* arm()).toBeUndefined();
      yield* store.updateThread(other, ({ boundPr: _, ...t }) => t);
      yield* sql`CREATE TRIGGER refuse_arm BEFORE UPDATE OF thread_json ON threads BEGIN SELECT RAISE(ABORT,'no intent'); END`;
      expect((yield* arm().pipe(Effect.flip)).message).toContain("no intent");
      expect(yield* store.prMergeDecision(pr)).toBeUndefined();
      expect(yield* intentOf(id)).toBeUndefined();
      yield* sql`DROP TRIGGER refuse_arm`;
      yield* sql`CREATE TRIGGER ignore_arm BEFORE UPDATE OF thread_json ON threads BEGIN SELECT RAISE(IGNORE); END`;
      expect((yield* arm().pipe(Effect.flip))._tag).toBe("MergeDecisionUnrecorded");
      expect(yield* store.prMergeDecision(pr)).toBeUndefined();
      yield* sql`DROP TRIGGER ignore_arm`;
      expect((yield* arm())?.id).toBe(id);
      const token = (yield* intentOf(id))?.defaultAuthorization;
      expect(token).toEqual(expect.any(String));
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "defaultArmed",
        owner: id,
        authorization: token,
      });
      expect(yield* arm()).toBeUndefined();
    }).pipe(Effect.provide(clonedTestStore)),
  );

  it.effect("only where the pull request has no decision at all, and no open card", () =>
    Effect.gen(function* () {
      const { store, sql, binding, armDefault } = yield* gram;
      const arm = (number: number) => armDefaultDecision(sql, { ...pr, number }, "owner", 2);
      const first = yield* arm(20);
      expect(first).toEqual(expect.any(String));
      expect(yield* store.prMergeDecision({ ...pr, number: 20 })).toMatchObject({
        kind: "defaultArmed",
        owner: "owner",
        authorization: first,
      });
      expect(yield* arm(20)).toBeUndefined();
      // Weak evidence of what someone may have meant, from each of its producers, blocks it too.
      yield* store.recordPrMergeDecision({ ...pr, number: 21, kind: "preexisting", actor: "x" });
      yield* store.reserveMergeRequest("card", "asker" as ThreadId, {
        pr: { ...pr, number: 28 },
        decliner: "user",
      });
      yield* store.endMergeExchange("asker" as ThreadId, "card", undefined);
      yield* store.recordPrMergeDecision({ ...pr, number: 29, kind: "uncertain", actor: "host" });
      const unbinding = yield* binding("unbinding", 30);
      yield* armDefault(unbinding, 30);
      yield* store.updateThread(unbinding, ({ boundPr: _, ...t }) => t);
      yield* store.insertThread(threadOf("incoming", { boundPr: bound(manual, 31) }));
      for (const [number, actor] of [
        [21, "x"],
        [28, "pending"],
        [29, "host"],
        [30, "unbound"],
        [31, "ingress"],
      ] as const) {
        const before = yield* store.prMergeDecision({ ...pr, number });
        expect(before).toMatchObject({ actor });
        expect(yield* arm(number)).toBeUndefined();
        expect(yield* store.prMergeDecision({ ...pr, number })).toEqual(before);
      }
      for (const [number, kind] of [
        [22, "stopped"],
        [23, "declined"],
        [24, "held"],
        [25, "armed"],
      ] as const) {
        yield* store.recordPrMergeDecision({ ...pr, number, kind, actor: "user" });
        expect(yield* arm(number)).toBeUndefined();
        expect(yield* store.prMergeDecision({ ...pr, number })).toMatchObject({ kind });
      }
      yield* store.reserveMergeRequest("card", "asker" as ThreadId, {
        pr: { ...pr, number: 26 },
        decliner: "user",
      });
      expect(yield* arm(26)).toBeUndefined();
      // The unconditional writer never writes one.
      const died = yield* writePrMergeDecision(
        sql,
        { ...pr, number: 27, kind: "defaultArmed", actor: "x", authorization: "forged" },
        1,
      ).pipe(Effect.exit);
      expect(died._tag).toBe("Failure");
    }).pipe(Effect.provide(clonedTestStore)),
  );

  it.effect("stands on the thread's main binding under its own decision only", () =>
    Effect.gen(function* () {
      const { store, binding, armDefault, intentOf } = yield* gram;
      const owner = yield* binding("owner");
      const authorization = yield* armDefault(owner);
      expect(yield* intentOf(owner)).toMatchObject({ defaultAuthorization: authorization });
      // Another thread can't carry it, nor can the owner carry a forged one.
      const other = yield* binding("other");
      yield* store.updateThread(other, (t) => ({
        ...t,
        boundPr: bound({ ...manual, defaultAuthorization: authorization }),
      }));
      expect(yield* intentOf(other)).toBeUndefined();
      yield* store.updateThread(owner, (t) => ({
        ...t,
        boundPr: bound({ ...manual, defaultAuthorization: "forged" }),
      }));
      expect(yield* intentOf(owner)).toBeUndefined();
    }).pipe(Effect.provide(clonedTestStore)),
  );
});

describe("revoking a default merge", () => {
  for (const kind of ["stopped", "declined"] as const)
    it.effect(`another thread's ${kind} takes it off its owner with the decision`, () =>
      Effect.gen(function* () {
        const { store, binding, armDefault, intentOf } = yield* gram;
        const owner = yield* binding("owner");
        yield* armDefault(owner);
        yield* store.recordPrMergeDecision({ ...pr, kind, actor: "someone-else" });
        expect(yield* intentOf(owner)).toBeUndefined();
        expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind, actor: "someone-else" });
      }).pipe(Effect.provide(clonedTestStore)),
    );

  it.effect("the owner's own stop takes it off in the edit it makes", () =>
    Effect.gen(function* () {
      const { store, binding, armDefault } = yield* gram;
      const owner = yield* binding("owner");
      yield* armDefault(owner);
      yield* store.updateThreadDeciding(
        owner,
        (t) => ({ ...t, title: "stopped it" }),
        () => ({ ...pr, kind: "stopped", actor: owner }),
      );
      const after = yield* store.getThread(owner);
      expect(after.title).toBe("stopped it");
      expect(after.boundPr?.mergeWhenReady).toBeUndefined();
    }).pipe(Effect.provide(clonedTestStore)),
  );

  it.effect("a stop never takes a manual intent", () =>
    Effect.gen(function* () {
      const { store, binding, intentOf } = yield* gram;
      const person = yield* binding("person");
      yield* store.updateThread(person, (t) => ({ ...t, boundPr: bound(manual) }));
      yield* store.recordPrMergeDecision({ ...pr, kind: "stopped", actor: "someone-else" });
      expect(yield* intentOf(person)).toEqual(manual);
    }).pipe(Effect.provide(clonedTestStore)),
  );

  it.effect("a weak decision alone leaves it standing", () =>
    Effect.gen(function* () {
      const { store, binding, armDefault, intentOf } = yield* gram;
      const owner = yield* binding("owner");
      const authorization = yield* armDefault(owner);
      yield* store.recordPrMergeDecision({ ...pr, kind: "uncertain", actor: "runtime" });
      expect(yield* intentOf(owner)).toMatchObject({ defaultAuthorization: authorization });
    }).pipe(Effect.provide(clonedTestStore)),
  );

  for (const kind of ["armed", "held", "dispatched"] as const)
    it.effect(`another actor's ${kind} retires it at once, so no stop is needed later`, () =>
      Effect.gen(function* () {
        const { store, binding, armDefault, intentOf, fence } = yield* gram;
        const owner = yield* binding("owner");
        const authorization = yield* armDefault(owner);
        yield* store.recordPrMergeDecision({ ...pr, kind, actor: "elsewhere" });
        expect(yield* intentOf(owner)).toBeUndefined();
        // A foreign stop after it has nothing left to revoke, and the old token never launches.
        yield* store.recordPrMergeDecision({ ...pr, kind: "stopped", actor: "someone" });
        expect(yield* intentOf(owner)).toBeUndefined();
        expect(yield* fence(owner, authorization)).toBe("stale");
      }).pipe(Effect.provide(clonedTestStore)),
    );

  it.effect("a merge card raised on it revokes it, and its withdrawal brings nothing back", () =>
    Effect.gen(function* () {
      const { store, sql, binding, armDefault, intentOf, fence } = yield* gram;
      const owner = yield* binding("owner");
      const authorization = yield* armDefault(owner);
      const asker = yield* binding("asker", 50);
      yield* sql`INSERT INTO pending_requests (thread_id, id, created_at, request)
        VALUES (${asker}, 'card', 1, '{}')`;
      yield* store.reserveMergeRequest("card", asker, { pr, decliner: "user" });
      expect(yield* intentOf(owner)).toBeUndefined();
      // Withdrawn unanswered, and the owner's earlier copy written back: nothing authorizes it.
      yield* store.clearRequests(asker);
      yield* store.updateThread(owner, (t) => ({
        ...t,
        boundPr: bound({ ...manual, defaultAuthorization: authorization }),
      }));
      expect(yield* intentOf(owner)).toBeUndefined();
      expect(yield* fence(owner, authorization)).toBe("stale");
      // Nor can a fresh default take its place: the card's reservation left uncertainty behind.
      expect(yield* armDefaultDecision(sql, pr, owner, 3)).toBeUndefined();
      expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "uncertain" });
    }).pipe(Effect.provide(clonedTestStore)),
  );
});

describe("taking a default's binding away", () => {
  it.effect("an unbind invalidates it, so a copy written back can't bring it back", () =>
    Effect.gen(function* () {
      const { store, binding, armDefault, intentOf } = yield* gram;
      const owner = yield* binding("owner");
      const authorization = yield* armDefault(owner);
      const { boundPr: _, ...unbound } = yield* store.getThread(owner);
      yield* store.updateThread(owner, () => unbound);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "uncertain",
        actor: "unbound",
      });
      yield* store.updateThread(owner, (t) => ({
        ...t,
        boundPr: bound({ ...manual, defaultAuthorization: authorization }),
      }));
      expect(yield* intentOf(owner)).toBeUndefined();
    }).pipe(Effect.provide(clonedTestStore)),
  );

  it.effect("a move to an extra binding takes it off and invalidates it", () =>
    Effect.gen(function* () {
      const { store, binding, armDefault } = yield* gram;
      const owner = yield* binding("owner");
      const authorization = yield* armDefault(owner);
      yield* store.updateThread(owner, (t) => ({
        ...t,
        boundPr: bound(undefined, 40),
        extraPrs: [bound({ ...manual, defaultAuthorization: authorization })],
      }));
      expect((yield* store.getThread(owner)).extraPrs?.[0]?.mergeWhenReady).toBeUndefined();
      // Promoted back to main, it stays off.
      yield* store.updateThread(owner, (t) => ({
        ...t,
        boundPr: bound({ ...manual, defaultAuthorization: authorization }),
        extraPrs: [],
      }));
      expect((yield* store.getThread(owner)).boundPr?.mergeWhenReady).toBeUndefined();
    }).pipe(Effect.provide(clonedTestStore)),
  );

  it.effect("closing its thread invalidates it, so a reopen comes back without it", () =>
    Effect.gen(function* () {
      const { store, binding, armDefault } = yield* gram;
      const owner = yield* binding("owner");
      yield* armDefault(owner);
      const copy = yield* store.getThread(owner);
      yield* store.closeThread(owner, 5);
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "uncertain",
        actor: "removed",
      });
      yield* store.insertThread(copy);
      expect((yield* store.getThread(owner)).boundPr?.mergeWhenReady).toBeUndefined();
    }).pipe(Effect.provide(clonedTestStore)),
  );
});

describe("the launch fence's last check", () => {
  it.effect("lets a default go only under its own token, owner and main binding", () =>
    Effect.gen(function* () {
      const { store, sql, binding, armDefault, fence } = yield* gram;
      const owner = yield* binding("owner");
      const authorization = yield* armDefault(owner);
      // The owner's launch taken as manual never goes on a default intent.
      expect(yield* fence(owner)).toBe("stale");
      expect(yield* store.listMergeFences).toEqual([]);
      // Nor does it go once the decision names another owner (a writer from before these checks).
      const again = yield* armDefault(yield* binding("second", 52), 52);
      yield* sql`UPDATE pr_merge_decisions SET owner = 'someone-else' WHERE number = 52`;
      expect(yield* store.prMergeDecision({ ...pr, number: 52 })).toMatchObject({
        authorization: again,
      });
      expect(
        yield* store.reserveMergeFence(
          {
            key: "acme/app#main",
            moved: [],
            pending: {
              pr: { ...pr, number: 52 },
              threadId: ThreadId.make("second"),
              head: "h",
              at: 1,
              authorization: again,
            },
          },
          { ...pr, number: 52 },
          ThreadId.make("second"),
        ),
      ).toBe("stale");
      expect(yield* store.listMergeFences).toEqual([]);
      expect(authorization).not.toBe(again);
      // Nor once the intent names another token, though the decision still holds this one.
      const third = yield* binding("third", 53);
      const held = yield* armDefault(third, 53);
      yield* sql`UPDATE threads
        SET thread_json = json_set(thread_json, '$.boundPr.mergeWhenReady.defaultAuthorization', 'another')
        WHERE id = ${third}`;
      expect(yield* store.prMergeDecision({ ...pr, number: 53 })).toMatchObject({
        kind: "defaultArmed",
        authorization: held,
      });
      expect(
        yield* store.reserveMergeFence(
          {
            key: "acme/app#main",
            moved: [],
            pending: {
              pr: { ...pr, number: 53 },
              threadId: third,
              head: "h",
              at: 1,
              authorization: held,
            },
          },
          { ...pr, number: 53 },
          third,
        ),
      ).toBe("stale");
      expect(yield* store.listMergeFences).toEqual([]);
      expect(yield* store.prMergeDecision({ ...pr, number: 53 })).toMatchObject({
        kind: "uncertain",
      });
    }).pipe(Effect.provide(clonedTestStore)),
  );

  it.effect("goes under its own standing token", () =>
    Effect.gen(function* () {
      const { store, binding, armDefault, fence } = yield* gram;
      const owner = yield* binding("owner");
      const authorization = yield* armDefault(owner);
      expect(yield* fence(owner, authorization)).toBe(true);
      expect((yield* store.listMergeFences)[0]?.pending).toMatchObject({ authorization });
    }).pipe(Effect.provide(clonedTestStore)),
  );

  it.effect(
    "ends a default launch its manual replacement superseded, leaving the manual intent",
    () =>
      Effect.gen(function* () {
        const { store, binding, armDefault, intentOf, fence } = yield* gram;
        const owner = yield* binding("owner");
        const authorization = yield* armDefault(owner);
        // Replaced at the same millisecond by a person's own arm.
        yield* store.updateThreadDeciding(
          owner,
          (t) => ({ ...t, boundPr: bound(manual) }),
          () => ({ ...pr, kind: "armed", actor: "person", owner }),
        );
        expect(yield* fence(owner, authorization)).toBe("stale");
        expect(yield* intentOf(owner)).toEqual(manual);
        // Its own launch, manual, goes.
        expect(yield* fence(owner)).toBe(true);
      }).pipe(Effect.provide(clonedTestStore)),
  );

  it.effect("ends one while a merge card waits on the pull request", () =>
    Effect.gen(function* () {
      const { store, sql, binding, armDefault, intentOf, fence } = yield* gram;
      const owner = yield* binding("owner");
      const authorization = yield* armDefault(owner);
      // A card's row written by a writer from before revocation on reserving.
      yield* sql`INSERT INTO pr_merge_requests (thread_id, request_id, repo, number, reserved_at)
        VALUES ('asker', 'card', ${pr.repo}, ${pr.number}, 1)`;
      expect(yield* fence(owner, authorization)).toBe("stale");
      expect(yield* intentOf(owner)).toBeUndefined();
      expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "uncertain", actor: "stale" });
    }).pipe(Effect.provide(clonedTestStore)),
  );

  it.effect("ends one whose intent is gone", () =>
    Effect.gen(function* () {
      const { binding, fence } = yield* gram;
      expect(yield* fence(yield* binding("owner"), "never-armed")).toBe("stale");
    }).pipe(Effect.provide(clonedTestStore)),
  );
});

describe("a stop or decline after a merge launched", () => {
  it.effect("notes, from the transaction that records it, that it may come too late", () =>
    Effect.gen(function* () {
      const { store } = yield* gram;
      const notes: VetoNotes = {};
      const stop = (number: number) =>
        store
          .recordPrMergeDecision({ ...pr, number, kind: "stopped", actor: "user" })
          .pipe(Effect.provideService(MergeVetoNotes, notes));
      yield* stop(12);
      expect(notes.inFlight).toBeUndefined();
      yield* store.putMergeFence({
        key: "acme/app#main",
        moved: [],
        pending: {
          pr: { repo: "ACME/app", number: 12 },
          threadId: "x" as ThreadId,
          head: "h",
          at: 1,
        },
      });
      yield* stop(13);
      expect(notes.inFlight).toBeUndefined();
      yield* stop(12);
      expect(notes.inFlight).toContain("acme/app#12 had already been launched");
    }).pipe(Effect.provide(clonedTestStore)),
  );
});

describe("a thread coming into the store", () => {
  it.effect("leaves a weak decision for each intent it brings, before a conflict strips one", () =>
    Effect.gen(function* () {
      const { store, binding } = yield* gram;
      // Another thread holds #12 as its main pull request, merging it.
      const holder = yield* binding("holder");
      yield* store.updateThread(holder, (t) => ({ ...t, boundPr: bound(manual) }));
      yield* store.recordPrMergeDecision({ ...pr, number: 13, kind: "stopped", actor: "user" });
      yield* store.insertThread(
        threadOf("incoming", {
          boundPr: bound(undefined, 30),
          extraPrs: [bound(manual), bound(manual, 13), bound(undefined, 31)],
        }),
      );
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "uncertain",
        actor: "ingress",
        owner: "incoming",
      });
      // Never over a decision there, and a binding with no intent decides nothing.
      expect(yield* store.prMergeDecision({ ...pr, number: 13 })).toMatchObject({
        kind: "stopped",
      });
      expect(yield* store.prMergeDecision({ ...pr, number: 30 })).toBeUndefined();
      expect(yield* store.prMergeDecision({ ...pr, number: 31 })).toBeUndefined();
    }).pipe(Effect.provide(clonedTestStore)),
  );

  it.effect(
    "loses a default a conflict strips from it for good, though nothing stored held it",
    () =>
      Effect.gen(function* () {
        const { store, sql, binding } = yield* gram;
        // A grant on #60 whose owner the store doesn't hold, and #60 armed as another's extra.
        const authorization = yield* armDefaultDecision(sql, { ...pr, number: 60 }, "importee", 2);
        const holder = yield* binding("holder", 61);
        yield* store.updateThread(holder, (t) => ({ ...t, extraPrs: [bound(manual, 60)] }));
        const copy = threadOf("importee", {
          boundPr: bound({ ...manual, defaultAuthorization: authorization! }, 60),
        });
        const imported = yield* store.insertThread(copy);
        expect(imported.boundPr).toBeUndefined();
        expect(yield* store.prMergeDecision({ ...pr, number: 60 })).toMatchObject({
          kind: "uncertain",
          actor: "unbound",
        });
        // The conflict gone, the same copy restored doesn't bring the grant back.
        yield* store.updateThread(holder, ({ extraPrs: _, ...t }) => t);
        const restored = yield* store.insertThread(copy);
        expect(restored.boundPr?.mergeWhenReady?.defaultAuthorization).toBeUndefined();
      }).pipe(Effect.provide(clonedTestStore)),
  );
});
