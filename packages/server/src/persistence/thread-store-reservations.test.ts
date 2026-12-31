// Writes a thread store keeps in order with another thread's launch reservation (a pending merge
// fence): a new main binding of the reserved PR is refused with every binding left as it was, a
// promotion at the followed-PR limit included, which the #651 re-review found losing the PR.
import { describe, expect, it } from "@effect/vitest";
import type { Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { promoteExtraPr } from "../git/extra-prs.ts";
import { clonedTestStore } from "./test-database.ts";
import { ThreadStore } from "./thread-store.ts";

const pr = { repo: "acme/app", number: 12 };
const main = { repo: "acme/app", number: 99, monitor: true };
/** Eight followed PRs, the most a thread follows, #12 among them. */
const followed = Array.from({ length: 8 }, (_, i) => ({
  repo: "acme/app",
  number: i === 0 ? 12 : 100 + i,
  monitor: false,
}));
const fence = {
  key: "acme/app\u0000main",
  moved: [],
  pending: { pr, threadId: "owner" as ThreadId, head: "h1", at: 1 },
};

const thread = (id: string, projectId: string, overrides: Partial<Thread> = {}): Thread =>
  ({
    id,
    projectId,
    title: "t",
    userNamed: false,
    model: { agent: "claude", model: "opus" },
    mode: "default",
    checkout: { kind: "main", path: "/synthetic/repo" },
    labels: [],
    pinned: false,
    parked: false,
    unread: false,
    createdAt: 1,
    lastActivityAt: 1,
    ...overrides,
  }) as Thread;

const withStore = <A, E>(effect: Effect.Effect<A, E, ThreadStore>) =>
  effect.pipe(Effect.provide(clonedTestStore.pipe(Layer.orDie)));

/** The binder at the followed-PR limit promotes #12, its reducer as `pr.promote` runs it. */
const promote = (store: ThreadStore["Service"]) =>
  Effect.gen(function* () {
    let refused: string | undefined;
    const after = yield* store.updateThread("binder" as ThreadId, (t) => {
      const edit = promoteExtraPr(t, pr);
      refused = edit.refused;
      return edit.thread ?? t;
    });
    return { after, refused };
  });

describe("ThreadStore and a reserved PR", () => {
  it.effect("refuses a promotion of the reserved PR at the followed limit, losing nothing", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const project = yield* store.ensureProject({ root: "/synthetic/repo", name: "fixture" });
        yield* store.insertThread(
          thread("owner", project.id, { boundPr: { ...pr, monitor: false } }),
        );
        yield* store.insertThread(
          thread("binder", project.id, { boundPr: main, extraPrs: followed }),
        );
        expect(yield* store.reserveMergeFence(fence, pr, "owner" as ThreadId, () => true)).toBe(
          true,
        );
        const { after, refused } = yield* promote(store);
        expect(refused).toBeUndefined();
        // The promotion didn't take, and every binding is as it was: #99 main, all eight followed.
        expect(after.boundPr).toEqual(main);
        expect(after.extraPrs).toEqual(followed);
      }),
    ),
  );

  it.effect("promotes the same PR normally once nothing reserves it", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const project = yield* store.ensureProject({ root: "/synthetic/repo", name: "fixture" });
        yield* store.insertThread(
          thread("owner", project.id, { boundPr: { ...pr, monitor: false } }),
        );
        yield* store.insertThread(
          thread("binder", project.id, { boundPr: main, extraPrs: followed }),
        );
        const { after } = yield* promote(store);
        expect(after.boundPr?.number).toBe(12);
        expect(after.extraPrs).toHaveLength(8);
        expect(after.extraPrs?.some((each) => each.number === 99)).toBe(true);
      }),
    ),
  );

  it.effect("counts another thread's followed PR with a merge armed as its claim", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const project = yield* store.ensureProject({ root: "/synthetic/repo", name: "fixture" });
        const intent = { method: "squash" as const, allowedBy: "user" as const, setAt: 1 };
        const armed = followed.map((each) =>
          each.number === 12 ? { ...each, mergeWhenReady: intent } : each,
        );
        yield* store.insertThread(
          thread("owner", project.id, { boundPr: { ...pr, monitor: false } }),
        );
        // Merely followed, #12 is no claim; armed there, it is, and the reservation is refused.
        yield* store.insertThread(
          thread("binder", project.id, { boundPr: main, extraPrs: followed }),
        );
        expect(yield* store.reserveMergeFence(fence, pr, "owner" as ThreadId, () => true)).toBe(
          true,
        );
        yield* store.putMergeFence({ key: fence.key, moved: [] });
        yield* store.updateThread("binder" as ThreadId, (t) => ({ ...t, extraPrs: armed }));
        expect(yield* store.reserveMergeFence(fence, pr, "owner" as ThreadId, () => true)).toBe(
          false,
        );
        // And while the owner's reservation stands, arming it as a followed PR is undone.
        yield* store.updateThread("binder" as ThreadId, (t) => ({ ...t, extraPrs: followed }));
        expect(yield* store.reserveMergeFence(fence, pr, "owner" as ThreadId, () => true)).toBe(
          true,
        );
        const after = yield* store.updateThread("binder" as ThreadId, (t) => ({
          ...t,
          extraPrs: armed,
        }));
        expect(after.extraPrs).toEqual(followed);
      }),
    ),
  );

  it.effect("undoes, in the write, a main binding of a PR another thread follows armed", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const project = yield* store.ensureProject({ root: "/synthetic/repo", name: "fixture" });
        const intent = { method: "squash" as const, allowedBy: "user" as const, setAt: 1 };
        yield* store.insertThread(
          thread("owner", project.id, {
            boundPr: main,
            extraPrs: [{ ...pr, monitor: false, mergeWhenReady: intent }],
          }),
        );
        yield* store.insertThread(
          thread("binder", project.id, { boundPr: { ...main, number: 98 } }),
        );
        // Whichever writer tries it, a checkout, a new PR or a promotion, the binding stays put.
        const after = yield* store.updateThread("binder" as ThreadId, (t) => ({
          ...t,
          boundPr: { ...pr, monitor: false },
        }));
        expect(after.boundPr).toEqual({ ...main, number: 98 });
        // Its own followed PR it may still bind as main.
        const own = yield* store.updateThread("owner" as ThreadId, (t) => ({
          ...t,
          boundPr: { ...pr, monitor: false, mergeWhenReady: intent },
          extraPrs: [],
        }));
        expect(own.boundPr?.number).toBe(12);
      }),
    ),
  );

  it.effect("brings a thread back following, not claiming, a PR another thread has armed", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const project = yield* store.ensureProject({ root: "/synthetic/repo", name: "fixture" });
        const intent = { method: "squash" as const, allowedBy: "user" as const, setAt: 1 };
        const armed = { ...pr, monitor: false, mergeWhenReady: intent };
        yield* store.insertThread(
          thread("archived", project.id, { parked: true, boundPr: { ...pr, monitor: true } }),
        );
        yield* store.insertThread(
          thread("owner", project.id, { boundPr: main, extraPrs: [armed] }),
        );
        // Restored from the archive: its main PR is now one it only follows.
        const restored = yield* store.updateThread("archived" as ThreadId, (t) => ({
          ...t,
          parked: false,
        }));
        expect(restored.boundPr).toBeUndefined();
        expect(restored.extraPrs).toEqual([{ ...pr, monitor: true }]);
        // Reopened from closed: its kept binding comes back the same way, armed or not.
        const reopened = yield* store.insertThread(
          thread("reopened", project.id, { boundPr: armed }),
        );
        expect(reopened.boundPr).toBeUndefined();
        expect(reopened.extraPrs).toEqual([{ ...pr, monitor: false }]);
        expect((yield* store.getThread("owner" as ThreadId)).extraPrs).toEqual([armed]);
        // The write a carded merge_when_ready makes is told another thread has it armed.
        let armedByOther: boolean | undefined;
        yield* store.updateThread(
          "reopened" as ThreadId,
          (t, context) => {
            armedByOther = context?.prArmedByOther;
            return t;
          },
          undefined,
          { pr },
        );
        expect(armedByOther).toBe(true);
      }),
    ),
  );

  it.effect("stores a restored thread that would claim the reserved PR archived", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const project = yield* store.ensureProject({ root: "/synthetic/repo", name: "fixture" });
        yield* store.insertThread(
          thread("owner", project.id, { boundPr: { ...pr, monitor: false } }),
        );
        expect(
          yield* store.reserveMergeFence(
            { ...fence, pending: { ...fence.pending, branch: "feat/owner" } },
            pr,
            "owner" as ThreadId,
            () => true,
          ),
        ).toBe(true);
        const restored = yield* store.insertThread(
          thread("holder", project.id, {
            checkout: { kind: "worktree", path: "/synthetic/holder", branch: "feat/owner" },
          }),
        );
        expect(restored.parked).toBe(true);
        // A thread that claims nothing reserved is inserted as asked.
        const other = yield* store.insertThread(
          thread("other", project.id, {
            checkout: { kind: "worktree", path: "/synthetic/other", branch: "feat/other" },
          }),
        );
        expect(other.parked).toBe(false);
      }),
    ),
  );
});
