// What a worker moved up from this computer brings its provider when this computer can't prove
// its branch itself: the branch of the open pull request it follows, with the pull request's
// number, only where GitHub has that pull request open from this repository, headed at the branch
// Gram gave the folder, at exactly this computer's own commit; nothing an agent says sets any of it.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import type { Checkout, Thread } from "@gram/contracts";
import { Proc, ProcLive } from "@gram/git";
import * as Effect from "effect/Effect";
import { hasGit, removeDir, tempDir, write } from "../git/test-repo.ts";
import {
  type BranchAgainst,
  localMoveEnd,
  type MoveEnd,
  type PullRequestHead,
} from "./move-end.ts";
import { upHandOverFor } from "./move-up-pull-request.ts";
import { cloneIdentityOf } from "./repos.ts";

const HEAD = "c".repeat(40);
const folder: Checkout = {
  kind: "worktree",
  path: "/repos/shop/.worktrees/feat-cart",
  branch: "feat/cart",
  base: "main",
  repoRoot: "/repos/shop",
  cloneIdentity: cloneIdentityOf("https://github.com/acme/shop.git")!,
};
const thread = (more: Partial<Thread> = {}) =>
  ({
    id: "t-worker",
    boundPr: { repo: "acme/shop", number: 412, monitor: false },
    ...more,
  }) as Thread;
const OPEN: PullRequestHead = { open: true, sameRepository: true, branch: "feat/cart", head: HEAD };

/** This computer as a move up asks it: GitHub's pull requests by number, and its own branch. */
const computer = (
  pulls: Readonly<Record<number, PullRequestHead | undefined>>,
  against: BranchAgainst = "same",
  remoteTip?: string,
) => {
  const asked: Array<string> = [];
  const end = {
    remoteTip: () => Effect.succeed(remoteTip),
    pullRequestHead: (_cwd: string, repository: string, number: number) =>
      Effect.sync(() => {
        asked.push(`${repository}#${number}`);
        return pulls[number];
      }),
    branchAgainst: (_cwd: string, branch: string, commit: string) =>
      Effect.sync(() => {
        asked.push(`${branch}@${commit}`);
        return against;
      }),
  } as unknown as MoveEnd;
  return { end, asked };
};

const up = (end: MoveEnd, worker = thread(), at = folder, pullRequests = true) =>
  upHandOverFor(end, worker, at, "this computer", pullRequests);

describe("a move up's branch named by its pull request", () => {
  it.effect("is the pull request's head branch, at the commit GitHub and this computer share", () =>
    Effect.gen(function* () {
      const { end, asked } = computer({ 412: OPEN });
      expect(yield* up(end)).toEqual({
        handOver: {
          machine: "this computer",
          up: true,
          branches: [
            {
              repository: "github.com/acme/shop",
              branch: "feat/cart",
              head: HEAD,
              pullRequest: 412,
            },
          ],
        },
      });
      expect(asked).toEqual(["acme/shop#412", `feat/cart@${HEAD}`]);
      // One it follows beside its main pull request counts the same.
      const extra = computer({ 41: OPEN });
      const beside = thread({
        boundPr: { repo: "acme/other", number: 7, monitor: false },
        extraPrs: [{ repo: "Acme/Shop", number: 41, monitor: false }],
      });
      expect((yield* up(extra.end, beside)).handOver?.branches[0]?.pullRequest).toBe(41);
    }),
  );

  it.effect(
    "is never asked for where this computer proves the branch, or the provider takes none",
    () =>
      Effect.gen(function* () {
        const proven = computer({ 412: OPEN }, "same", HEAD);
        expect(yield* up(proven.end, thread(), { ...folder, branchMade: true })).toEqual({
          handOver: {
            machine: "this computer",
            up: true,
            branches: [{ repository: "github.com/acme/shop", branch: "feat/cart", head: HEAD }],
          },
        });
        expect(proven.asked).toEqual([]);
        const plain = computer({ 412: OPEN });
        expect(yield* up(plain.end, thread(), folder, false)).toEqual({});
        expect(plain.asked).toEqual([]);
      }),
  );

  it.effect("is never a branch the agent chose: only the one Gram gave the folder", () =>
    Effect.gen(function* () {
      // The worker bound another of the person's pull requests: its head is another branch.
      const steered = computer({ 412: { ...OPEN, branch: "feat/someone-elses-work" } });
      expect(yield* up(steered.end)).toEqual({
        why: "its pull request isn't open from this branch on GitHub",
      });
      expect(steered.asked).toEqual(["acme/shop#412"]);
      // Its folder was switched to another branch since Gram gave it this one.
      const switched = computer({ 412: OPEN }, "elsewhere");
      expect((yield* up(switched.end)).why).toMatch(
        /^the worker's folder isn't on that branch now/,
      );
      // A pull request it doesn't follow is never asked about, whatever GitHub has.
      const none = computer({ 412: OPEN });
      expect(yield* up(none.end, { id: "t-worker" } as Thread)).toEqual({});
      expect(yield* up(none.end, thread({ completedReason: "prMerged" }))).toEqual({});
      expect(none.asked).toEqual([]);
    }),
  );

  it.effect("is never a closed pull request's, a fork's, or one in another repository", () =>
    Effect.gen(function* () {
      for (const pull of [
        { ...OPEN, open: false },
        { ...OPEN, sameRepository: false },
      ])
        expect(yield* up(computer({ 412: pull }).end)).toEqual({
          why: "its pull request isn't open from this branch on GitHub",
        });
      const other = computer({ 412: OPEN });
      const elsewhere = thread({
        boundPr: { repo: "acme/other", number: 412, monitor: false },
      });
      expect(yield* up(other.end, elsewhere)).toEqual({});
      for (const at of [
        { ...folder, untrusted: true },
        { ...folder, kind: "main" as const },
        { ...folder, cloneIdentity: cloneIdentityOf("https://gitlab.com/acme/shop.git")! },
      ])
        expect(yield* up(other.end, thread(), at)).toEqual({});
      expect(other.asked).toEqual([]);
    }),
  );

  it.effect("says what to do first where this computer's branch isn't at GitHub's commit", () =>
    Effect.gen(function* () {
      expect((yield* up(computer({ 412: OPEN }, "ahead").end)).why).toMatch(
        /^this computer has commits on it that aren't pushed yet: have the worker push them first/,
      );
      for (const against of ["behind", "apart"] as const)
        expect((yield* up(computer({ 412: OPEN }, against).end)).why).toMatch(
          /^GitHub has commits on it that this computer's branch doesn't: have the worker pull them/,
        );
      expect((yield* up(computer({ 412: undefined }).end)).why).toBe(
        "GitHub couldn't be asked about its pull request: try the move again",
      );
      expect((yield* up(computer({ 412: { ...OPEN, head: undefined } }).end)).why).toBe(
        "GitHub couldn't be asked about its pull request: try the move again",
      );
    }),
  );
});

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
  }).trim();
const commit = (cwd: string, file: string) => {
  write(join(cwd, file), `${file}\n`);
  sh(cwd, "add", "-A");
  sh(cwd, "commit", "--quiet", "-m", file);
  return sh(cwd, "rev-parse", "HEAD");
};

describe.skipIf(!hasGit)("this computer's branch against GitHub's commit, with real git", () => {
  it.live("is the same, ahead, behind, apart, or not the folder's branch at all", () =>
    Effect.gen(function* () {
      const dir = tempDir();
      const bare = join(dir, "shop.git");
      sh(dir, "init", "--quiet", "--bare", "--initial-branch=main", bare);
      const seed = join(dir, "seed");
      sh(dir, "clone", "--quiet", bare, seed);
      for (const at of [seed]) {
        sh(at, "config", "user.email", "t@t");
        sh(at, "config", "user.name", "t");
      }
      commit(seed, "a.txt");
      sh(seed, "push", "--quiet", "origin", "HEAD:main");
      sh(seed, "checkout", "--quiet", "-b", "feat/cart");
      const pushed = commit(seed, "b.txt");
      sh(seed, "push", "--quiet", "origin", "feat/cart");
      const end = localMoveEnd({
        proc: yield* Proc,
        worktrees: { remove: () => Effect.void },
        projects: Effect.succeed([]),
        dataDir: dir,
      });
      const against = (commitId: string) => end.branchAgainst!(seed, "feat/cart", commitId);

      expect(yield* against(pushed)).toBe("same");
      const unpushed = commit(seed, "c.txt");
      expect(yield* against(pushed)).toBe("ahead");
      sh(seed, "reset", "--quiet", "--hard", pushed);
      expect(yield* against(unpushed)).toBe("behind");
      // A commit someone else pushed, which this computer never fetched.
      const other = join(dir, "other");
      sh(dir, "clone", "--quiet", "--branch", "feat/cart", bare, other);
      sh(other, "config", "user.email", "o@o");
      sh(other, "config", "user.name", "o");
      const theirs = commit(other, "d.txt");
      sh(other, "push", "--quiet", "origin", "feat/cart");
      expect(yield* against(theirs)).toBe("apart");
      sh(seed, "checkout", "--quiet", "main");
      expect(yield* against(pushed)).toBe("elsewhere");
      removeDir(dir);
    }).pipe(Effect.provide(ProcLive)),
  );
});
