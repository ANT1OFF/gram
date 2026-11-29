// Which branch a move up from this computer names to the machines' provider: only one Gram made
// for the worker, never one it may not own (a fork's pull request head, a main checkout, a branch
// that was there before), so the provider never grants a branch on Gram's word that isn't the
// worker's.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";
import type { Checkout } from "@gram/contracts";
import { createWorktree, Proc, ProcLive } from "@gram/git";
import * as Effect from "effect/Effect";
import { hasGit, machineRewrites, removeDir, tempDir, write } from "../git/test-repo.ts";
import { localMoveEnd, type MoveEnd, upHandOverOf } from "./move-end.ts";
import { cloneIdentityOf } from "./repos.ts";

const TIP = "a".repeat(40);
const here = { remoteTip: () => Effect.succeed(TIP) } as unknown as MoveEnd;
const made: Checkout = {
  kind: "worktree",
  path: "/repos/shop/.worktrees/feat-cart",
  branch: "feat/cart",
  base: "main",
  branchMade: true,
  repoRoot: "/repos/shop",
  cloneIdentity: cloneIdentityOf("https://github.com/acme/shop.git")!,
};

describe("the branch a move up names", () => {
  it.effect("is the one Gram made for the worker, at the remote's tip", () =>
    Effect.gen(function* () {
      expect(yield* upHandOverOf(here, made, "this computer")).toEqual({
        machine: "this computer",
        up: true,
        branches: [{ repository: "github.com/acme/shop", branch: "feat/cart", head: TIP }],
      });
    }),
  );

  it.effect("is never an untrusted folder's, a main checkout's or a branch Gram didn't make", () =>
    Effect.gen(function* () {
      const { branchMade: _none, ...reused } = made;
      for (const folder of [
        { ...made, untrusted: true },
        { ...made, kind: "main" as const },
        reused,
      ])
        expect(yield* upHandOverOf(here, folder, "this computer")).toBeUndefined();
      // Nor one never pushed: no machine owns it, so the new machine makes it as its own.
      const unpushed = { remoteTip: () => Effect.succeed(undefined) } as unknown as MoveEnd;
      expect(yield* upHandOverOf(unpushed, made, "this computer")).toBeUndefined();
    }),
  );
});

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
  }).trim();

const SHOP = "https://github.com/acme/shop.git";

/** A clone whose origin reads as the GitHub repository it stands for, served from `bare`. */
const asShop = (clone: string, bare: string) => {
  sh(clone, "remote", "set-url", "origin", SHOP);
  undo.push(machineRewrites([[bare, SHOP]]));
};
const undo: Array<() => void> = [];
afterEach(() => {
  for (const each of undo.splice(0).toReversed()) each();
});

const identify = (cwd: string) => {
  sh(cwd, "config", "user.email", "t@t");
  sh(cwd, "config", "user.name", "t");
};

describe.skipIf(!hasGit)("the branch a move up names, with real git", () => {
  it.live(
    "is never a colleague's: one pushed to a name Gram then made, or one checked out as it was",
    () =>
      Effect.gen(function* () {
        const dir = tempDir();
        const bare = join(dir, "shop.git");
        sh(dir, "init", "--quiet", "--bare", "--initial-branch=main", bare);
        const seed = join(dir, "seed");
        sh(dir, "clone", "--quiet", bare, seed);
        identify(seed);
        write(join(seed, "a.txt"), "a\n");
        sh(seed, "add", "-A");
        sh(seed, "commit", "--quiet", "-m", "begin");
        sh(seed, "push", "--quiet", "origin", "HEAD:main");
        // A colleague's branch on the remote, with commits this computer never made.
        sh(seed, "checkout", "--quiet", "-b", "grace/pr");
        write(join(seed, "grace.txt"), "grace\n");
        sh(seed, "add", "-A");
        sh(seed, "commit", "--quiet", "-m", "grace's work");
        sh(seed, "push", "--quiet", "origin", "grace/pr");
        const clone = join(dir, "clone");
        sh(dir, "clone", "--quiet", bare, clone);
        asShop(clone, bare);
        const end = localMoveEnd({
          proc: yield* Proc,
          worktrees: { remove: () => Effect.void },
          projects: Effect.succeed([]),
          dataDir: dir,
        });
        const identity = cloneIdentityOf("https://github.com/acme/shop.git")!;
        const named = (checkout: Checkout) =>
          upHandOverOf(end, { ...checkout, cloneIdentity: identity }, "this computer");

        // Gram makes a branch of that name from main: it is Gram's, but the remote's is grace's.
        const fresh = yield* createWorktree({
          repoPath: clone,
          branch: "grace/pr",
          base: "main",
          openCheckouts: [],
        });
        // A branch of that name was at the remote: not Gram's to name.
        expect(fresh.checkout.branchMade).toBeUndefined();
        expect(yield* named(fresh.checkout)).toBeUndefined();
        sh(clone, "worktree", "remove", "--force", fresh.checkout.path);
        sh(clone, "branch", "-D", "grace/pr");

        // The branch is there already, as a pull request's checkout leaves it: checked out as it was.
        sh(clone, "branch", "grace/pr", "origin/grace/pr");
        const reused = yield* createWorktree({
          repoPath: clone,
          branch: "grace/pr",
          base: "main",
          openCheckouts: [],
        });
        expect(reused.checkout.branchMade).toBeUndefined();
        expect(yield* named(reused.checkout)).toBeUndefined();
        sh(clone, "worktree", "remove", "--force", reused.checkout.path);

        // Made from the colleague's branch, from its commit, or fast-forwarded onto it: never
        // Gram's own, and even recorded as made, the remote's tip came by a fetch, not a push here.
        const grace = sh(clone, "rev-parse", "origin/grace/pr");
        for (const [name, base] of [
          ["from-ref", "origin/grace/pr"],
          ["from-commit", grace],
          ["fast-forwarded", "main"],
        ] as const) {
          sh(clone, "branch", "-D", "grace/pr");
          const at = yield* createWorktree({
            repoPath: clone,
            branch: "grace/pr",
            base,
            openCheckouts: [],
          });
          if (name === "fast-forwarded")
            sh(at.checkout.path, "merge", "--quiet", "--ff-only", "origin/grace/pr");
          expect(sh(at.checkout.path, "rev-parse", "HEAD"), name).toBe(grace);
          expect(at.checkout.branchMade, name).toBeUndefined();
          expect(yield* named({ ...at.checkout, branchMade: true }), name).toBeUndefined();
          sh(clone, "worktree", "remove", "--force", at.checkout.path);
        }

        // A branch Gram made and this computer pushed: named, at the remote's tip.
        const own = yield* createWorktree({
          repoPath: clone,
          branch: "feat/cart",
          base: "main",
          openCheckouts: [],
        });
        identify(own.checkout.path);
        write(join(own.checkout.path, "cart.txt"), "cart\n");
        sh(own.checkout.path, "add", "-A");
        sh(own.checkout.path, "commit", "--quiet", "-m", "cart");
        sh(own.checkout.path, "push", "--quiet", "origin", "feat/cart");
        expect(own.checkout.branchMade).toBe(true);
        expect(yield* named(own.checkout)).toMatchObject({
          branches: [{ branch: "feat/cart", head: sh(own.checkout.path, "rev-parse", "HEAD") }],
        });

        // A colleague pushes onto it, and this computer fetches and fast-forwards: the remote's
        // tip came by a fetch, so the branch isn't named any more.
        sh(seed, "fetch", "--quiet", "origin", "feat/cart");
        sh(seed, "checkout", "--quiet", "-b", "feat/cart", "FETCH_HEAD");
        write(join(seed, "theirs.txt"), "theirs\n");
        sh(seed, "add", "-A");
        sh(seed, "commit", "--quiet", "-m", "theirs on top");
        sh(seed, "push", "--quiet", "origin", "feat/cart");
        sh(own.checkout.path, "fetch", "--quiet", "origin");
        sh(own.checkout.path, "merge", "--quiet", "--ff-only", "origin/feat/cart");
        expect(yield* named(own.checkout)).toBeUndefined();
        removeDir(dir);
      }).pipe(Effect.provide(ProcLive)),
  );
});

/** Names what a move up from a clone would name, as GitHub's acme/shop. */
const namer = Effect.gen(function* () {
  const end = localMoveEnd({
    proc: yield* Proc,
    worktrees: { remove: () => Effect.void },
    projects: Effect.succeed([]),
    dataDir: tempDir(),
  });
  const identity = cloneIdentityOf("https://github.com/acme/shop.git")!;
  return (checkout: Checkout) =>
    upHandOverOf(end, { ...checkout, cloneIdentity: identity }, "this computer");
});

/** A remote with main, and a colleague's grace/pr pushed after this computer cloned it. */
const staleWorld = (dir: string) => {
  const bare = join(dir, "shop.git");
  sh(dir, "init", "--quiet", "--bare", "--initial-branch=main", bare);
  const seed = join(dir, "seed");
  sh(dir, "clone", "--quiet", bare, seed);
  identify(seed);
  write(join(seed, "a.txt"), "a\n");
  sh(seed, "add", "-A");
  sh(seed, "commit", "--quiet", "-m", "begin");
  sh(seed, "push", "--quiet", "origin", "HEAD:main");
  // This computer cloned before the colleague pushed grace/pr.
  const clone = join(dir, "clone");
  sh(dir, "clone", "--quiet", bare, clone);
  asShop(clone, bare);
  identify(clone);
  sh(seed, "checkout", "--quiet", "-b", "grace/pr");
  write(join(seed, "grace.txt"), "grace\n");
  sh(seed, "add", "-A");
  sh(seed, "commit", "--quiet", "-m", "grace's work");
  sh(seed, "push", "--quiet", "origin", "grace/pr");
  const commit = (cwd: string, file: string) => {
    write(join(cwd, file), `${file}\n`);
    sh(cwd, "add", "-A");
    sh(cwd, "commit", "--quiet", "-m", file);
  };
  return { bare, seed, clone, commit, grace: sh(seed, "rev-parse", "HEAD") };
};

describe.skipIf(!hasGit)(
  "the branch a move up names, when a fetch or a stale clone brought someone's commits",
  () => {
    it.live(
      "a clone that hadn't fetched the colleague's branch: the branch isn't made, nor named",
      () =>
        Effect.gen(function* () {
          const dir = tempDir();
          const { clone, commit } = staleWorld(dir);
          const named = yield* namer;
          const at = yield* createWorktree({
            repoPath: clone,
            branch: "grace/pr",
            base: "main",
            openCheckouts: [],
          });
          // Origin itself has grace/pr, though this clone hadn't seen it.
          expect(at.checkout.branchMade).toBeUndefined();
          identify(at.checkout.path);
          sh(at.checkout.path, "fetch", "--quiet", "origin");
          sh(at.checkout.path, "merge", "--quiet", "--ff-only", "origin/grace/pr");
          commit(at.checkout.path, "fix.txt");
          sh(at.checkout.path, "push", "--quiet", "origin", "grace/pr");
          expect(yield* named({ ...at.checkout, branchMade: true })).toBeUndefined();
          removeDir(dir);
        }).pipe(Effect.provide(ProcLive)),
    );

    it.live("a branch a fetch ever moved isn't named, though this computer pushed it since", () =>
      Effect.gen(function* () {
        const dir = tempDir();
        const { seed, clone, commit } = staleWorld(dir);
        const named = yield* namer;
        const own = yield* createWorktree({
          repoPath: clone,
          branch: "feat/cart",
          base: "main",
          openCheckouts: [],
        });
        expect(own.checkout.branchMade).toBe(true);
        const wt = own.checkout.path;
        identify(wt);
        commit(wt, "cart.txt");
        sh(wt, "push", "--quiet", "origin", "feat/cart");
        expect(yield* named(own.checkout)).toBeDefined();
        // The colleague adds to it; this computer fetches, fast-forwards and pushes again.
        sh(seed, "fetch", "--quiet", "origin", "feat/cart");
        sh(seed, "checkout", "--quiet", "-b", "feat/cart", "FETCH_HEAD");
        commit(seed, "theirs.txt");
        sh(seed, "push", "--quiet", "origin", "feat/cart");
        sh(wt, "fetch", "--quiet", "origin");
        sh(wt, "merge", "--quiet", "--ff-only", "origin/feat/cart");
        commit(wt, "mine-again.txt");
        sh(wt, "push", "--quiet", "origin", "feat/cart");
        expect(sh(wt, "reflog", "--format=%gs", "-1", "refs/remotes/origin/feat/cart")).toMatch(
          /^update by push/,
        );
        expect(yield* named(own.checkout)).toBeUndefined();
        removeDir(dir);
      }).pipe(Effect.provide(ProcLive)),
    );

    it.live(
      "a colleague's commit fetched another way, then pushed back unchanged, isn't made",
      () =>
        Effect.gen(function* () {
          const dir = tempDir();
          const { bare, clone, grace } = staleWorld(dir);
          for (const [name, base, fetch] of [
            ["by url", "FETCH_HEAD", ["fetch", "--quiet", bare, "grace/pr"]],
            ["by mirror", "mirror/grace/pr", ["fetch", "--quiet", "mirror"]],
          ] as const) {
            if (name === "by mirror") sh(clone, "remote", "add", "mirror", bare);
            sh(clone, ...fetch);
            const at = yield* createWorktree({
              repoPath: clone,
              branch: "grace/pr",
              base,
              openCheckouts: [],
            });
            expect(sh(at.checkout.path, "rev-parse", "HEAD"), name).toBe(grace);
            expect(at.checkout.branchMade, name).toBeUndefined();
            sh(clone, "worktree", "remove", "--force", at.checkout.path);
            sh(clone, "branch", "-D", "grace/pr");
          }
          removeDir(dir);
        }).pipe(Effect.provide(ProcLive)),
    );
  },
);

/** A clone with a branch Gram made and this computer pushed: `feat/cart`. */
const madeAndPushed = (dir: string) =>
  Effect.gen(function* () {
    const { clone, commit } = staleWorld(dir);
    const own = yield* createWorktree({
      repoPath: clone,
      branch: "feat/cart",
      base: "main",
      openCheckouts: [],
    });
    expect(own.checkout.branchMade).toBe(true);
    identify(own.checkout.path);
    commit(own.checkout.path, "cart.txt");
    sh(own.checkout.path, "push", "--quiet", "origin", "feat/cart");
    return { clone, own };
  });

describe.skipIf(!hasGit)("the branch a move up names, where origin isn't what it was", () => {
  it.live("a fork set up as origin: the repository named isn't the one asked, so nothing", () =>
    Effect.gen(function* () {
      const dir = tempDir();
      const { bare, clone, commit, grace } = staleWorld(dir);
      const named = yield* namer;
      // As `gh repo fork --remote` leaves it: the project's origin is now upstream, a fork origin.
      const fork = join(dir, "fork.git");
      sh(dir, "clone", "--quiet", "--bare", bare, fork);
      sh(fork, "branch", "-D", "grace/pr");
      const FORK = "https://github.com/grace-fork/shop.git";
      sh(clone, "remote", "rename", "origin", "upstream");
      sh(clone, "remote", "add", "origin", FORK);
      sh(clone, "config", `url.${fork}.insteadOf`, FORK);
      sh(clone, "fetch", "--quiet", "upstream");
      const at = yield* createWorktree({
        repoPath: clone,
        branch: "grace/pr",
        base: "upstream/grace/pr",
        openCheckouts: [],
      });
      identify(at.checkout.path);
      commit(at.checkout.path, "fix.txt");
      sh(at.checkout.path, "push", "--quiet", "upstream", "grace/pr");
      sh(at.checkout.path, "push", "--quiet", "origin", "grace/pr");
      expect(sh(at.checkout.path, "merge-base", "--is-ancestor", grace, "HEAD")).toBe("");
      // The project recorded acme/shop; origin is the fork now: never named in acme/shop.
      expect(yield* named({ ...at.checkout, branchMade: true })).toBeUndefined();
      removeDir(dir);
    }).pipe(Effect.provide(ProcLive)),
  );

  it.live("no origin when the branch is made, or no answer from it: the branch isn't made", () =>
    Effect.gen(function* () {
      const dir = tempDir();
      const { clone } = staleWorld(dir);
      sh(clone, "remote", "remove", "origin");
      const bare = yield* createWorktree({
        repoPath: clone,
        branch: "feat/no-origin",
        base: "main",
        openCheckouts: [],
      });
      expect(bare.checkout.branchMade).toBeUndefined();
      // An origin that can't be reached: no answer counts as the branch being there.
      const GONE = "https://github.com/acme/gone.git";
      sh(clone, "remote", "add", "origin", GONE);
      sh(clone, "config", `url.${join(dir, "no-such.git")}.insteadOf`, GONE);
      const unanswered = yield* createWorktree({
        repoPath: clone,
        branch: "feat/unanswered",
        base: "main",
        openCheckouts: [],
      });
      expect(unanswered.checkout.branchMade).toBeUndefined();
      removeDir(dir);
    }).pipe(Effect.provide(ProcLive)),
  );

  it.live("a tracking ref with no reflog, or one that no longer reaches back to its making", () =>
    Effect.gen(function* () {
      const dir = tempDir();
      const { own } = yield* madeAndPushed(dir);
      const named = yield* namer;
      const wt = own.checkout.path;
      expect(yield* named(own.checkout)).toBeDefined();
      const logFile = sh(
        wt,
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "logs/refs/remotes/origin/feat/cart",
      );
      // Its older entries expired, a fetch among them: what is left is pushes, but not from the start.
      const lines = readFileSync(logFile, "utf8")
        .split("\n")
        .filter((line) => line !== "");
      writeFileSync(logFile, `${"1".repeat(40)}${lines[0]!.slice(40)}\n`);
      expect(yield* named(own.checkout)).toBeUndefined();
      // No reflog at all.
      rmSync(logFile);
      expect(yield* named(own.checkout)).toBeUndefined();
      removeDir(dir);
    }).pipe(Effect.provide(ProcLive)),
  );
});
