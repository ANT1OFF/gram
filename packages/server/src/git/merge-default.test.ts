// The merge default: in a workspace at full autonomy that merges when ready, Gram arms
// merge_when_ready on a worker's open, non-draft pull request through the tool itself, and only
// where the tool would arm it without asking the user.
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_CHARTER,
  mergesWhenReadyByDefault,
  type PrStatus,
  type Thread,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { makeWorld, withServer } from "../orchestration/test-harness.ts";
import { hasGit } from "./test-repo.ts";
import { defaultArmCandidates } from "./merge-default-rules.ts";
import { merges, prOf, workerWithTwoPrs } from "./merge-default-kit.ts";

describe("the merge default", () => {
  it.effect.skipIf(!hasGit)(
    "arms a worker's open PR as its orchestrator, with no card, and remembers it did",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
            yield* at.publish(prOf(12, { checks: "pending" }), [prOf(13, { checks: "pending" })]);
            expect(yield* at.armed(12)).toMatchObject({ allowedBy: "autonomy" });
            expect(yield* at.armed(13)).toMatchObject({ allowedBy: "autonomy" });
            expect((yield* at.current()).armedByDefault).toEqual([
              { repo: "acme/app", number: 12 },
              { repo: "acme/app", number: 13 },
            ]);
            expect(yield* at.store.listRequests(at.thread.id)).toEqual([]);
            expect(yield* at.store.listRequests(at.worker.thread.id)).toEqual([]);
          }),
        );
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(!hasGit)("never arms again a PR whose intent was dropped", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
          const pending = { checks: "pending" as const };
          yield* at.publish(prOf(12, pending), []);
          yield* at.armed(12);
          yield* at.tool("merge_when_ready").run({ pr: 12, enabled: false });
          expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
          // A later state, with #13 to arm, shows the default ran again and left #12 alone.
          yield* at.publish(prOf(12, { ...pending, headRefOid: "h2" }), [prOf(13, pending)]);
          yield* at.armed(13);
          expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
        }),
      );
    }).pipe(Effect.scoped),
  );

  for (const [what, head] of [
    ["a fork's", { fork: true }],
    ["someone else's", { author: { login: "someone-else" } }],
  ] as const)
    it.effect.skipIf(!hasGit)(`leaves ${what} PR unarmed and asks no one`, () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const at = yield* workerWithTwoPrs(world, { mergeDefault: "whenReady" });
            const branch = at.worker.thread.checkout.branch!;
            world.prHeads.set(12, { headRefName: branch, ...head });
            const pending = { checks: "pending" as const };
            // #12 is tried first; #13 armed means the default is past it.
            yield* at.publish(prOf(12, pending), [prOf(13, pending)]);
            yield* at.armed(13);
            expect(at.intentOn(yield* at.current(), 12)).toBeUndefined();
            expect(yield* at.store.listRequests(at.thread.id)).toEqual([]);
            expect(yield* at.store.listRequests(at.worker.thread.id)).toEqual([]);
          }),
        );
      }).pipe(Effect.scoped),
    );

  it.effect.skipIf(!hasGit)(
    "arms a worker spawned with a merge hold held for it, by the orchestrator, and never merges",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const at = yield* workerWithTwoPrs(
              world,
              { mergeDefault: "whenReady" },
              { holdMerge: "waits on independent review" },
            );
            yield* at.publish(prOf(12), []);
            expect(yield* at.armed(12)).toMatchObject({
              hold: "waits on independent review",
              heldBy: "orchestrator",
            });
            expect(merges(world)).toEqual([]);
          }),
        );
      }).pipe(Effect.scoped),
  );
});

describe("a merge hold given at spawn", () => {
  it.effect.skipIf(!hasGit)(
    "holds the worker's own first arming, as its orchestrator's hold, in a workspace that doesn't merge by default",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const at = yield* workerWithTwoPrs(
              world,
              {},
              { holdMerge: "waits on independent review" },
            );
            yield* at.tool("merge_when_ready").run({ pr: 12 });
            expect(at.intentOn(yield* at.current(), 12)).toMatchObject({
              hold: "waits on independent review",
              heldBy: "orchestrator",
            });
            expect(at.intentOn(yield* at.current(), 12)?.holdWaitsOn).toBeUndefined();
            const lifted = yield* at
              .tool("merge_when_ready")
              .run({ pr: 13, release: true })
              .pipe(Effect.flip);
            expect(lifted.message).toContain("only it can lift");
          }),
        );
      }).pipe(Effect.scoped),
  );
});

describe("whether a workspace merges when ready", () => {
  it.each([
    ["an existing workspace that never chose", { autonomy: "full" as const }, false],
    [
      "below full autonomy",
      { autonomy: "publish" as const, mergeDefault: "whenReady" as const },
      false,
    ],
    [
      "the orchestrator deciding",
      { autonomy: "full" as const, mergeDefault: "orchestrator" as const },
      false,
    ],
    [
      "full autonomy, merging when ready",
      { autonomy: "full" as const, mergeDefault: "whenReady" as const },
      true,
    ],
  ])("%s: %s", (_, charter, expected) => {
    expect(mergesWhenReadyByDefault({ ...DEFAULT_CHARTER, ...charter })).toBe(expected);
  });
});

const mine = (number: number, overrides: Partial<PrStatus> = {}) =>
  prOf(number, { headRef: "feat/f", ...overrides });

describe("the PRs the merge default would arm", () => {
  const worker = {
    id: "w",
    parked: false,
    workspaceId: "ws",
    spawnedBy: { threadId: "o", feature: "f" },
    checkout: { path: "/w", branch: "feat/f" },
    boundPr: { repo: "acme/app", number: 12, monitor: false },
    extraPrs: [
      { repo: "acme/app", number: 13, monitor: false },
      { repo: "acme/app", number: 14, monitor: false },
    ],
  } as unknown as Thread;

  it("are a worker's open, non-draft PRs with no intent it wasn't armed on before", () => {
    const state = {
      pr: mine(12),
      extraPrs: [mine(13, { isDraft: true }), mine(14, { state: "MERGED" })],
    };
    expect(defaultArmCandidates(worker, state).map(({ pr }) => pr.number)).toEqual([12]);
    const armedBefore = { ...worker, armedByDefault: [{ repo: "ACME/app", number: 12 }] };
    expect(defaultArmCandidates(armedBefore, state)).toEqual([]);
  });

  it("are none for a thread that isn't a live worker", () => {
    const state = { pr: mine(12) };
    expect(defaultArmCandidates({ ...worker, parked: true }, state)).toEqual([]);
    const { spawnedBy: _, ...plain } = worker;
    expect(defaultArmCandidates(plain as Thread, state)).toEqual([]);
  });
});
