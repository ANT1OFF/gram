// What the merge default may arm, and what keeps a merge from happening without a decision: a hold
// given at spawn, a PR the worker only follows or didn't open, someone stopping a merge, and a
// state read before it changed. Each call goes to the default's own binding of `merge_when_ready`,
// so what it refuses is read from its answer, never from a race with the observer.
import { describe, expect, it } from "@effect/vitest";
import { MAX_MERGE_INTENT_SEEN, type Thread } from "@gram/contracts";
import type { PrHead } from "@gram/git";
import * as Effect from "effect/Effect";
import { ThreadStore } from "../persistence/thread-store.ts";
import { inServer } from "../orchestration/service-kit.ts";
import { Orchestration } from "../orchestration/service.ts";
import {
  defaultArmLiveRefusal,
  defaultArmThreadRefusal,
  withMergeIntentSeen,
} from "./merge-default-rules.ts";
import { merges, workerWithTwoPrs } from "./merge-default-kit.ts";
import { hasGit } from "./test-repo.ts";

type At = Effect.Success<ReturnType<typeof workerWithTwoPrs>>;

const armByDefault = (at: At, pr: number) =>
  at.registry
    .unasked(at.thread.id, "orchestrator", "mergeDefault")
    .find((t) => t.descriptor.name === "merge_when_ready")!
    .run({ threadId: at.worker.thread.id, pr: `acme/app#${pr}` });

const refusedByDefault = (at: At, pr: number) =>
  armByDefault(at, pr).pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

describe("a merge hold given at spawn", () => {
  for (const mergeDefault of ["whenReady", "orchestrator"] as const)
    it.effect.skipIf(!hasGit)(
      `keeps set_auto_merge off the worker's PR (merge default ${mergeDefault})`,
      () =>
        inServer((world) =>
          Effect.gen(function* () {
            const at = yield* workerWithTwoPrs(
              world,
              { mergeDefault, mergeReviewPolicy: "bot" },
              { holdMerge: "waits on independent review" },
            );
            const refused = yield* at.tool("set_auto_merge").run({}).pipe(Effect.flip);
            expect(refused.message).toContain("held its merges from the start");
            expect(world.autoMerges.has("acme/app#12")).toBe(false);
            expect(merges(world)).toEqual([]);
          }),
        ),
    );
});

describe("the merge default's own arming", () => {
  it.effect.skipIf(!hasGit)("arms the worker's own main PR, recording it", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
        yield* armByDefault(at, 12);
        const now = yield* at.current();
        expect(at.intentOn(now, 12)).toMatchObject({ allowedBy: "autonomy" });
        expect(now.mergeIntentSeen).toEqual([{ repo: "acme/app", number: 12 }]);
      }),
    ),
  );

  it.effect.skipIf(!hasGit)("never arms a PR the worker only follows", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
        expect(yield* refusedByDefault(at, 13)).toContain("isn't the worker's main pull request");
        expect(at.intentOn(yield* at.current(), 13)).toBeUndefined();
      }),
    ),
  );

  it.effect.skipIf(!hasGit)("never replaces the PR the worker binds with a fresh one", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
        expect(yield* refusedByDefault(at, 14)).toContain("isn't the worker's main pull request");
        const now = yield* at.current();
        expect(now.boundPr?.number).toBe(12);
        expect(at.intentOn(now, 14)).toBeUndefined();
      }),
    ),
  );

  it.effect.skipIf(!hasGit)("never arms a PR from another branch", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
        world.prHeads.set(12, { headRefName: "feat/theirs" });
        expect(yield* refusedByDefault(at, 12)).toContain("isn't from the worker's own branch");
        expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
      }),
    ),
  );

  it.effect.skipIf(!hasGit)("never arms a PR opened before the worker started", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
        const started = (yield* at.current()).createdAt;
        world.prHeads.set(12, {
          headRefName: at.branch,
          createdAt: new Date(started - 1).toISOString(),
        });
        expect(yield* refusedByDefault(at, 12)).toContain("opened before the worker started");
        expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
      }),
    ),
  );

  it.effect.skipIf(!hasGit)("never arms a PR GitHub shows as a draft now", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
        world.prHeads.set(12, { headRefName: at.branch, isDraft: true });
        expect(yield* refusedByDefault(at, 12)).toContain("open and out of draft");
        expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
      }),
    ),
  );

  it.effect.skipIf(!hasGit)("arms nothing once the workspace stops merging when ready", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const at = yield* workerWithTwoPrs(world, { mergeDefault: "orchestrator" });
        expect(yield* refusedByDefault(at, 12)).toContain("no longer merges when ready");
        expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
      }),
    ),
  );
});

describe("a merge someone stopped", () => {
  it.effect.skipIf(!hasGit)("stays stopped when stopped before anything armed it", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
        yield* at.tool("merge_when_ready").run({ pr: 12, enabled: false });
        expect(yield* refusedByDefault(at, 12)).toContain("armed or stopped on this pull request");
        expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
      }),
    ),
  );

  it.effect.skipIf(!hasGit)(
    "stays stopped when the default comes on later, however its intent was armed",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const at = yield* workerWithTwoPrs(world, { mergeDefault: "orchestrator" });
          yield* at.tool("merge_when_ready").run({ pr: 12 });
          const { charter } = yield* (yield* ThreadStore).getWorkspace(at.thread.workspaceId!);
          yield* (yield* Orchestration).setCharter(at.thread.workspaceId!, {
            ...charter,
            mergeDefault: "whenReady",
          });
          yield* at.tool("merge_when_ready").run({ pr: 12, enabled: false });
          expect(yield* refusedByDefault(at, 12)).toContain(
            "armed or stopped on this pull request",
          );
          expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
          // Arming it on purpose still works, and the record stays.
          yield* at.tool("merge_when_ready").run({ pr: 12 });
          expect((yield* at.current()).mergeIntentSeen).toEqual([{ repo: "acme/app", number: 12 }]);
        }),
      ),
  );
});

const worker = {
  id: "w",
  parked: false,
  workspaceId: "ws",
  createdAt: 1_000,
  spawnedBy: { threadId: "o", feature: "f" },
  checkout: { path: "/w", branch: "feat/f" },
  boundPr: { repo: "acme/app", number: 12, monitor: false },
} as unknown as Thread;
const pr12 = { repo: "acme/app", number: 12 };
const refusal = (threads: ReadonlyArray<Thread>, thread: Thread = worker) =>
  defaultArmThreadRefusal(thread, [thread, ...threads], pr12, "feat/f");
const fullRecord = Array.from({ length: MAX_MERGE_INTENT_SEEN }, (_, i) => ({
  repo: "acme/app",
  number: 100 + i,
}));

describe("what the merge default leaves to people and agents", () => {
  it("is nothing on a worker's own main PR no other thread has a say in", () => {
    expect(refusal([])).toBeUndefined();
  });

  it("is a PR with a merge intent armed before the record was kept", () => {
    const armed = {
      ...worker,
      boundPr: { ...pr12, monitor: false, mergeWhenReady: { method: "squash", setAt: 0 } },
    } as unknown as Thread;
    expect(refusal([], armed)).toContain("already has a merge intent");
  });

  it("is a PR another thread binds, even archived and with no intent", () => {
    const owner = { id: "a", parked: true, checkout: { path: "/a" }, boundPr: { ...pr12 } };
    expect(refusal([owner as unknown as Thread])).toContain("Another thread");
  });

  it("is a PR whose merge another thread armed or stopped, as one it handed over", () => {
    const before = { id: "a", parked: true, checkout: { path: "/a" }, mergeIntentSeen: [pr12] };
    expect(refusal([before as unknown as Thread])).toContain("Another thread");
  });

  it("is a PR on a branch another thread also works on", () => {
    const sharer = { id: "a", parked: true, checkout: { path: "/a", branch: "feat/f" } };
    expect(refusal([sharer as unknown as Thread])).toContain("Another thread");
  });

  it("is everything on a thread whose record is full, which never forgets one", () => {
    const full = { ...worker, mergeIntentSeen: fullRecord };
    expect(refusal([], full)).toContain("record of merge intents is full");
    expect(withMergeIntentSeen(full, pr12)).toBe(full);
    const first = { ...worker, mergeIntentSeen: [pr12, ...fullRecord.slice(1)] };
    expect(withMergeIntentSeen(first, { repo: "acme/app", number: 999 })).toBe(first);
    expect(refusal([], first)).toBeDefined();
  });
});

const live: PrHead = {
  repo: "acme/app",
  number: 12,
  url: "https://github.com/acme/app/pull/12",
  title: "t",
  headRefName: "feat/f",
  state: "OPEN",
  fork: false,
  isDraft: false,
  createdAt: new Date(2_000).toISOString(),
};
const refusalOf = (head: PrHead | undefined, origin = "acme/app") =>
  defaultArmLiveRefusal(worker, pr12, head, origin);

describe("what GitHub must say of a PR before the default arms it", () => {
  it("lets an open, ready PR the worker opened in its own repository through", () => {
    expect(refusalOf(live)).toBeUndefined();
  });

  it.each([
    ["unreadable", undefined],
    ["closed", { ...live, state: "CLOSED" }],
    ["a draft", { ...live, isDraft: true }],
    ["of unknown draft state", { ...live, isDraft: undefined }],
    ["from a fork", { ...live, fork: true }],
    ["opened before the worker", { ...live, createdAt: new Date(500).toISOString() }],
    ["of unknown age", { ...live, createdAt: undefined }],
  ] as const)("refuses one %s", (_, head) => {
    expect(refusalOf(head as PrHead | undefined)).toBeDefined();
  });

  it("refuses one outside the worker's own repository", () => {
    expect(refusalOf(live, "acme/other")).toContain("worker's own repository");
    expect(defaultArmLiveRefusal(worker, pr12, live, undefined)).toBeDefined();
  });
});
