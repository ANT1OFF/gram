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
import { hasGit, run } from "./test-repo.ts";
import {
  openedBy,
  OWNERSHIP_BLOCKERS,
  ownershipRefusal,
  workerPrBlocker,
  workerPrIdentity,
  workerPrOwnership,
} from "./worker-pr.ts";

type Head = World["prHeads"] extends Map<number, infer H> ? H : never;

/**
 * A worker in a workspace on acme/app, with what GitHub says of PR 12 set by `head`; `checkedOut`
 * makes its head the commit the worker's worktree has checked out, `ghLogin` who gh runs as.
 */
const ownershipOf = (
  head: Head,
  options: { readonly checkedOut?: boolean; readonly ghLogin?: string | null } = {},
) =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    world.ghLogin = options.ghLogin;
    return yield* withServer(
      world,
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { session } = yield* openOrchestrator(world);
        const worker = yield* spawn(session, { feature: "own" });
        yield* completeTurn(worker.session);
        const thread = yield* store.getThread(worker.thread.id);
        const here = run(thread.checkout.path, "rev-parse", "HEAD").trim();
        world.prHeads.set(12, { ...head, ...(options.checkedOut ? { headRefOid: here } : {}) });
        return {
          owned: yield* workerPrOwnership(thread, "acme/app", 12),
          localCheck: yield* workerPrBlocker(thread, "acme/app", 12),
          identity: yield* workerPrIdentity(thread, "acme/app", 12),
        };
      }).pipe(Effect.provide(fakeGh(world))),
    );
  }).pipe(Effect.scoped);

describe.skipIf(!hasGit)("which pull requests full auto takes as the workspace's own", () => {
  it.effect("merges its own login's PR from any branch; checks locally only a head held here", () =>
    Effect.gen(function* () {
      const elsewhere = yield* ownershipOf({ headRefName: "feat/follow-up-pushed-elsewhere" });
      expect(elsewhere.owned).toMatchObject({ branch: "feat/follow-up-pushed-elsewhere" });
      // Its head isn't checked out in a worktree the worker holds: CI alone, no host-side check.
      expect(elsewhere.localCheck).toBe(OWNERSHIP_BLOCKERS.headNotHere);
      const held = yield* ownershipOf({ headRefName: "feat/held" }, { checkedOut: true });
      expect(held.localCheck).toBeUndefined();
    }),
  );

  it.effect("merges a bot's PR at full, by GitHub's own type, but never checks it locally", () =>
    Effect.gen(function* () {
      for (const author of [
        { login: "renovate", type: "Bot" as const },
        { login: "release-please", type: "Bot" as const },
      ]) {
        const found = yield* ownershipOf(
          { headRefName: "renovate/deps", author },
          { checkedOut: true },
        );
        expect(found.owned, author.login).toMatchObject({ branch: "renovate/deps" });
        expect(found.localCheck, author.login).toBe(openedBy(author.login));
      }
    }),
  );

  it.effect("never takes a user named like a bot, or a non-user actor, for a bot", () =>
    Effect.gen(function* () {
      for (const login of ["x[bot]", "app/renovate"])
        expect((yield* ownershipOf({ headRefName: "feat/x", author: { login } })).owned).toBe(
          openedBy(login),
        );
      const mannequin = yield* ownershipOf({
        headRefName: "feat/x",
        author: { login: "migrated", type: "Mannequin" },
      });
      expect(mannequin.owned).toBe(OWNERSHIP_BLOCKERS.authorUnknown);
    }),
  );

  it.effect("refuses a collaborator's PR on the same repository, whatever its branch", () =>
    Effect.gen(function* () {
      const found = yield* ownershipOf({
        headRefName: "feat/theirs",
        author: { login: "collaborator" },
      });
      expect(found.owned).toBe(openedBy("collaborator"));
      expect(found.localCheck).toBe(openedBy("collaborator"));
      // Identity alone, for an approval the user gave, doesn't ask who opened it.
      expect(found.identity).toBe(true);
    }),
  );

  it.effect("refuses a fork, even one its own login opened", () =>
    Effect.gen(function* () {
      const found = yield* ownershipOf({ headRefName: "feat/fork", fork: true });
      expect(found.owned).toBe(OWNERSHIP_BLOCKERS.fork);
      expect(found.identity).toBe(false);
    }),
  );

  it.effect("fails closed when gh can't say which account it runs as, for a bot's PR too", () =>
    Effect.gen(function* () {
      for (const author of [{ login: TEST_GH_LOGIN }, { login: "renovate", type: "Bot" as const }])
        expect(
          (yield* ownershipOf({ headRefName: "feat/x", author }, { ghLogin: null })).owned,
          author.login,
        ).toBe(OWNERSHIP_BLOCKERS.authorUnknown);
    }),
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
