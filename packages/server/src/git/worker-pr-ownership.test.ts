import { describe, expect, it } from "@effect/vitest";
import { Proc } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import {
  completeTurn,
  makeWorld,
  openOrchestrator,
  spawn,
  withServer,
  type World,
} from "../orchestration/test-harness.ts";
import { fakeGh, TEST_GH_LOGIN } from "../orchestration/test-gh.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { hasGit } from "./test-repo.ts";
import {
  openedBy,
  OWNERSHIP_BLOCKERS,
  ownershipRefusal,
  workerPrBlocker,
  workerPrIdentity,
  workerPrOwnership,
} from "./worker-pr.ts";

/** A worker in a workspace on acme/app, with what `gh pr view` says of PR 12 set by `head`. */
const ownershipOf = (head: World["prHeads"] extends Map<number, infer H> ? H : never) =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    return yield* withServer(
      world,
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { session } = yield* openOrchestrator(world);
        const worker = yield* spawn(session, { feature: "own" });
        yield* completeTurn(worker.session);
        world.prHeads.set(12, head);
        const thread = yield* store.getThread(worker.thread.id);
        return {
          owned: yield* workerPrOwnership(thread, "acme/app", 12),
          localCheck: yield* workerPrBlocker(thread, "acme/app", 12),
          identity: yield* workerPrIdentity(thread, "acme/app", 12),
        };
      }).pipe(Effect.provide(fakeGh(world))),
    );
  }).pipe(Effect.scoped);

describe.skipIf(!hasGit)("which pull requests full auto takes as the workspace's own", () => {
  it.effect("a PR from a branch no worktree of the worker holds, opened by its own login", () =>
    Effect.gen(function* () {
      const found = yield* ownershipOf({
        headRefName: "feat/follow-up-pushed-elsewhere",
      });
      expect(found.owned).toMatchObject({
        branch: "feat/follow-up-pushed-elsewhere",
      });
      expect(found.localCheck).toBeUndefined();
    }),
  );

  it.effect("a bot's PR merges at full, but Gram runs no local check of its head", () =>
    Effect.gen(function* () {
      for (const author of [
        { login: "app/renovate", is_bot: true },
        { login: "release-please[bot]" },
      ]) {
        const found = yield* ownershipOf({
          headRefName: "renovate/deps",
          author,
        });
        expect(found.owned, author.login).toMatchObject({
          branch: "renovate/deps",
        });
        expect(found.localCheck, author.login).toBe(openedBy(author.login));
      }
    }),
  );

  it.effect("refuses a collaborator's PR on the same repository, whatever its branch", () =>
    Effect.gen(function* () {
      const found = yield* ownershipOf({
        headRefName: "feat/theirs",
        author: { login: "collaborator", is_bot: false },
      });
      expect(found.owned).toBe(openedBy("collaborator"));
      expect(found.localCheck).toBe(openedBy("collaborator"));
      // Identity alone, for an approval the user gave, doesn't ask who opened it.
      expect(found.identity).toBe(true);
    }),
  );

  it.effect("refuses a fork, even one its own login opened", () =>
    Effect.gen(function* () {
      const found = yield* ownershipOf({
        headRefName: "feat/fork",
        fork: true,
      });
      expect(found.owned).toBe(OWNERSHIP_BLOCKERS.fork);
      expect(found.identity).toBe(false);
    }),
  );

  it.effect("refuses when gh can't say whose PR it is or which account it runs as", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const { session } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "unknown" });
          yield* completeTurn(worker.session);
          world.prHeads.set(12, {
            headRefName: "feat/x",
            author: { login: TEST_GH_LOGIN },
          });
          world.ghLogin = null;
          const thread = yield* store.getThread(worker.thread.id);
          expect(yield* workerPrOwnership(thread, "acme/app", 12)).toBe(
            OWNERSHIP_BLOCKERS.authorUnknown,
          );
        }).pipe(Effect.provide(fakeGh(world))),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a PR another thread binds, and one outside the workspace's projects", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const runtimes = yield* ThreadRuntimes;
          const { session } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "mine" });
          const sibling = yield* spawn(session, { feature: "theirs" });
          yield* completeTurn(worker.session);
          yield* completeTurn(sibling.session);
          world.prHeads.set(12, { headRefName: "feat/sibling" });
          world.prHeads.set(7, { headRefName: "feat/elsewhere" });
          yield* runtimes.updateThread(sibling.thread.id, (t) => ({
            ...t,
            boundPr: { repo: "acme/app", number: 12, monitor: false },
          }));
          const thread = yield* store.getThread(worker.thread.id);
          expect(yield* workerPrOwnership(thread, "acme/app", 12)).toBe(
            OWNERSHIP_BLOCKERS.otherThread,
          );
          expect(yield* workerPrOwnership(thread, "elsewhere/other", 7)).toBe(
            OWNERSHIP_BLOCKERS.repoNotInWorkspace,
          );
          // The sibling's own PR is its own.
          expect(
            yield* workerPrOwnership(yield* store.getThread(sibling.thread.id), "acme/app", 12),
          ).toMatchObject({ branch: "feat/sibling" });
        }).pipe(Effect.provide(fakeGh(world))),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a slow ownership read before the approval hook can fall back to a card", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const { session } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "slow-read" });
          yield* completeTurn(worker.session);
          const call = yield* Effect.forkScoped(
            ownershipRefusal(worker.thread, "acme/app", 12, {
              audience: "worker",
              tool: "merge_when_ready",
            }).pipe(Effect.provideService(Proc, { run: () => Effect.never })),
          );
          yield* TestClock.adjust("4 seconds");
          expect(yield* Fiber.join(call)).toContain(
            "Gram couldn't read the workspace's projects or the pull request on GitHub",
          );
        }),
      );
    }).pipe(Effect.scoped),
  );
});
