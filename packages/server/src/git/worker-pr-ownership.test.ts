import { describe, expect, it } from "@effect/vitest";
import { HostId, type Thread, WorkspaceId } from "@gram/contracts";
import { Proc } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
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
import { hasGit, removeDir, run, tempDir } from "./test-repo.ts";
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
            "the check didn't finish in time (4 seconds ran out reading the pull request)",
          );
        }),
      );
    }).pipe(Effect.scoped),
  );
});

const isAuthorRead = (args: ReadonlyArray<string>) => args[1] === "graphql";

const REFUSED = "HTTP 403: this thread acts for nobody here, so GitHub isn't read for it.";

const elsewhere = (thread: Thread): Thread => ({
  ...thread,
  checkout: {
    ...thread.checkout,
    path: "/workspace/only-on-the-worker/app",
    repoRoot: "/workspace/only-on-the-worker",
    hostId: HostId.make("m-elsewhere"),
  },
});

/**
 * As a hosted workspace has it: the project's folder on the server is `root` (an origin alone, or
 * by now gone), and the worker's checkout is on another machine, at a path this one doesn't have.
 * `gh` fails to start in a folder that isn't there (`fakeGh`), as a real one does.
 */
const hosted = <A, E>(
  root: "origin only" | "gone",
  body: (at: {
    readonly world: World;
    readonly thread: Thread;
    readonly sibling: Thread;
    readonly logged: ReadonlyArray<{ readonly message: string; readonly annotations: unknown }>;
  }) => Effect.Effect<A, E, ThreadStore | ThreadRuntimes | Proc>,
  gh: { readonly failWith?: (args: ReadonlyArray<string>) => string | undefined } = {},
) =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const logged: Array<{ message: string; annotations: unknown }> = [];
    const logger = Logger.make(({ message, fiber }) => {
      logged.push({
        message: String(message),
        annotations: fiber.getRef(References.CurrentLogAnnotations),
      });
    });
    return yield* withServer(
      world,
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { session } = yield* openOrchestrator(world);
        const worker = yield* spawn(session, { feature: "hosted" });
        const other = yield* spawn(session, { feature: "sibling" });
        yield* completeTurn(worker.session);
        yield* completeTurn(other.session);
        const folder = tempDir();
        run(folder, "init", "--quiet");
        run(folder, "remote", "add", "origin", "https://github.com/acme/app.git");
        if (root === "gone") removeDir(folder);
        const fake = yield* Effect.provide(Proc, fakeGh(world));
        return yield* body({
          world,
          logged,
          thread: elsewhere(yield* store.getThread(worker.thread.id)),
          sibling: other.thread,
        }).pipe(
          Effect.provideService(ThreadStore, {
            ...store,
            listProjects: store.listProjects.pipe(
              Effect.map((all) => all.map((each) => ({ ...each, root: folder, repoRoot: folder }))),
            ),
          }),
          Effect.provideService(Proc, {
            run: (bin, args, options) => {
              const stderr = bin === "gh" ? gh.failWith?.(args) : undefined;
              return stderr === undefined
                ? fake.run(bin, args, options)
                : Effect.succeed({ status: 1, stdout: "", stderr, truncated: false });
            },
          }),
          Effect.provide(Logger.layer([logger])),
          Effect.ensuring(Effect.sync(() => removeDir(folder))),
        );
      }),
    );
  }).pipe(Effect.scoped);

const refusalOf = (thread: Thread, audience: "worker" | "orchestrator" = "worker") =>
  ownershipRefusal(thread, "acme/app", 12, { audience, tool: "merge_when_ready" });

describe.skipIf(!hasGit)("a hosted worker's pull request", () => {
  for (const root of ["origin only", "gone"] as const)
    it.effect(`is the workspace's own with the project's folder ${root} on the server`, () =>
      hosted(root, ({ world, thread }) =>
        Effect.gen(function* () {
          const head = "a".repeat(40);
          world.prHeads.set(12, { headRefName: "feat/hosted", headRefOid: head });
          expect(yield* refusalOf(thread)).toBeUndefined();
          expect(yield* workerPrOwnership(thread, "acme/app", 12, head)).toMatchObject({
            branch: "feat/hosted",
          });
        }),
      ),
    );

  it.effect(
    "stays refused from a fork, by another author, held elsewhere or with a moved head",
    () =>
      hosted("origin only", ({ world, thread, sibling }) =>
        Effect.gen(function* () {
          const runtimes = yield* ThreadRuntimes;
          const head = "a".repeat(40);
          const owned = workerPrOwnership(thread, "acme/app", 12, head);
          world.prHeads.set(12, { headRefName: "feat/x", headRefOid: head, fork: true });
          expect(yield* owned).toBe(OWNERSHIP_BLOCKERS.fork);
          world.prHeads.set(12, {
            headRefName: "feat/x",
            headRefOid: head,
            author: { login: "collaborator" },
          });
          expect(yield* owned).toBe(openedBy("collaborator"));
          world.prHeads.set(12, { headRefName: "feat/x", headRefOid: "b".repeat(40) });
          expect(yield* owned).toBe(OWNERSHIP_BLOCKERS.headMoved);
          world.prHeads.set(12, { headRefName: "feat/x", headRefOid: head });
          yield* runtimes.updateThread(sibling.id, (t) => ({
            ...t,
            boundPr: { repo: "acme/app", number: 12, monitor: false },
          }));
          expect(yield* owned).toBe(OWNERSHIP_BLOCKERS.otherThread);
        }),
      ),
  );
});

describe.skipIf(!hasGit)("an ownership check that couldn't read something", () => {
  it.effect("says and logs what GitHub answered for the pull request", () =>
    hosted(
      "origin only",
      ({ world, thread, logged }) =>
        Effect.gen(function* () {
          world.prHeads.set(12, { headRefName: "feat/x" });
          const refusal = yield* refusalOf(thread);
          expect(refusal).toContain("couldn't read the pull request on GitHub");
          expect(refusal).toContain(`(${REFUSED.slice(0, -1)})`);
          expect(refusal).not.toContain("projects");
          expect(logged).toContainEqual({
            message: "a pull request's ownership could not be checked",
            annotations: expect.objectContaining({
              threadId: thread.id,
              pr: "acme/app#12",
              step: "the pull request",
              blocker: OWNERSHIP_BLOCKERS.prUnread,
              error: REFUSED.slice(0, -1),
            }),
          });
        }),
      { failWith: (args) => (isAuthorRead(args) ? undefined : REFUSED) },
    ),
  );

  it.effect("tells a failed author read apart, and leaves a secret out of both", () =>
    hosted(
      "origin only",
      ({ world, thread, logged }) =>
        Effect.gen(function* () {
          world.prHeads.set(12, { headRefName: "feat/x" });
          const refusal = yield* refusalOf(thread, "orchestrator");
          expect(refusal).toContain("which GitHub account gh runs as");
          expect(refusal).toContain("bad credentials");
          expect(JSON.stringify([refusal, logged])).not.toContain("ghp_");
          expect(JSON.stringify(logged)).toContain("who opened the pull request");
        }),
      {
        failWith: (args) =>
          isAuthorRead(args) ? `bad credentials\nghp_${"x".repeat(36)}` : undefined,
      },
    ),
  );

  it.effect("tells a workspace it couldn't read apart from GitHub", () =>
    hosted("origin only", ({ thread }) =>
      Effect.gen(function* () {
        const refusal = yield* refusalOf({
          ...thread,
          workspaceId: WorkspaceId.make("no-such-workspace"),
        });
        expect(refusal).toContain("couldn't read the workspace's projects");
        expect(refusal).not.toContain("GitHub.");
      }),
    ),
  );

  it.effect("logs an ordinary refusal nowhere", () =>
    hosted("origin only", ({ world, thread, logged }) =>
      Effect.gen(function* () {
        world.prHeads.set(12, { headRefName: "feat/x", fork: true });
        expect(yield* refusalOf(thread)).toContain("it is from a fork");
        expect(logged).toEqual([]);
      }),
    ),
  );
});
