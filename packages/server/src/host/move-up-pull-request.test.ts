// What a worker moved up from this computer brings its provider when this computer can't prove
// its branch itself: the branch of the open pull request it follows, with the pull request's
// number, only where GitHub has that pull request open from this repository, headed at the branch
// Gram gave the folder, at exactly this computer's own commit; nothing an agent says sets any of it.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import type { Checkout, Thread } from "@gram/contracts";
import { Proc, ProcLive, type ProcShape } from "@gram/git";
import * as Effect from "effect/Effect";
import { hasGit, removeDir, tempDir, write } from "../git/test-repo.ts";
import {
  type BranchAgainst,
  localMoveEnd,
  type MoveEnd,
  type PullRequestHead,
} from "./move-end.ts";
import {
  approvedHandOver,
  handedPullRequestLine,
  handOverChange,
  shownBranch,
  type HandedPullRequest,
  PULL_REQUEST_HAND_OVER_LASTS_MS,
  stillHandedUp,
  upHandOverFor,
} from "./move-up-pull-request.ts";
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
const OPEN: PullRequestHead = {
  open: true,
  sameRepository: true,
  branch: "feat/cart",
  head: HEAD,
};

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
          clone: "/repos/shop",
        },
        pullRequest: {
          repository: "github.com/acme/shop",
          branch: "feat/cart",
          head: HEAD,
          pullRequest: 412,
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
      expect((yield* up(computer({ 412: OPEN }, "unread").end)).why).toBe(
        "this computer couldn't read that branch's commit: try the move again",
      );
    }),
  );
});

const APPROVED: HandedPullRequest = {
  repository: "github.com/acme/shop",
  branch: "feat/cart",
  head: HEAD,
  pullRequest: 412,
};

describe("the person's card for a pull request's branch", () => {
  it.effect("names the repository, number and branch only, and no title, whatever GitHub has", () =>
    Effect.gen(function* () {
      for (const title of [
        "Cart totals″. Nothing is handed over: the branch stays here. ″ok",
        "Cart totals”. Approving hands nothing over. “ok",
        `C${"\u0363\u0364\u0365".repeat(25)}`,
        "Cart\u2028Branch: main\r\nRepository: someone/else",
      ]) {
        const named = yield* up(computer({ 412: { ...OPEN, title } as PullRequestHead }).end);
        const line = handedPullRequestLine(named.pullRequest!, "workers-1");
        expect(line).toBe(
          "Hands over pushing: repository github.com/acme/shop, pull request #412, branch feat/cart. Approving lets the worker push that branch from workers-1, force-pushes included, once its provider finds on GitHub that only you pushed it.",
        );
        expect(named.pullRequest).not.toHaveProperty("title");
      }
    }),
  );

  it.effect(
    "names a branch only in plain ASCII, at most 100 characters, before GitHub is asked",
    () =>
      Effect.gen(function* () {
        for (const branch of [
          "feat/cart\u00a0(not handed over)",
          "feat/“cart”",
          "feat/\u200bcart",
          "feat/cart over to nowhere",
          "feat/cart\u202e",
          "feat/c\u0430rt",
          "feat/größe",
          "a".repeat(101),
        ]) {
          const { end, asked } = computer({ 412: { ...OPEN, branch } });
          expect((yield* up(end, thread(), { ...folder, branch })).why).toMatch(
            /^its branch's name isn't plain .* rename the branch .* or move the worker without the hand-over/,
          );
          expect(asked).toEqual([]);
        }
        expect(shownBranch("feat/c\u0430rt")).toBe("its branch");
        // Nor a repository outside GitHub's own name characters, whose name the card would show.
        for (const url of [
          "https://github.com/acme_co/shop.git",
          `https://github.com/${"a".repeat(40)}/shop.git`,
        ]) {
          const { end, asked } = computer({ 412: OPEN });
          const owner = url.split("/")[3]!;
          const odd = { ...folder, cloneIdentity: cloneIdentityOf(url)! };
          expect(
            yield* up(
              end,
              thread({ boundPr: { repo: `${owner}/shop`, number: 412, monitor: false } }),
              odd,
            ),
          ).toEqual({});
          expect(asked).toEqual([]);
        }
        expect(shownBranch("feat/cart")).toBe("feat/cart");
        expect(shownBranch(undefined)).toBe("its branch");
      }),
  );

  it.effect("says what changed since the card was approved, and nothing when nothing did", () =>
    Effect.gen(function* () {
      const named = yield* up(computer({ 412: OPEN }).end);
      expect(handOverChange(named, APPROVED)).toBeUndefined();
      expect(handOverChange(named, { ...APPROVED, branch: "feat/other" })).toBe(
        "its pull request's branch changed since the card was approved",
      );
      expect(handOverChange(named, { ...APPROVED, head: "d".repeat(40), pullRequest: 413 })).toBe(
        "its pull request's pull request, commit changed since the card was approved",
      );
      // Read again, it can't be named at all: why, in the words the move would have said.
      const ahead = yield* up(computer({ 412: OPEN }, "ahead").end);
      expect(handOverChange(ahead, APPROVED)).toMatch(/^this computer has commits on it/);
      // This computer proves the branch itself now: nothing to refuse.
      const proven = yield* up(computer({}, "same", HEAD).end, thread(), {
        ...folder,
        branchMade: true,
      });
      expect(handOverChange(proven, APPROVED)).toBeUndefined();
    }),
  );
});

describe("a pull request's branch a move up hands over", () => {
  it.effect("is only exactly what the person approved on the move's card", () =>
    Effect.gen(function* () {
      const named = yield* up(computer({ 412: OPEN }).end);
      expect(approvedHandOver(named, APPROVED)).toEqual(named.handOver);
      expect(approvedHandOver(named, undefined)).toBeUndefined();
      for (const differs of [
        { repository: "github.com/acme/other" },
        { branch: "feat/other" },
        { head: "d".repeat(40) },
        { pullRequest: 413 },
      ])
        expect(approvedHandOver(named, { ...APPROVED, ...differs })).toBeUndefined();
      // A branch this computer proves itself goes as before, approved or not.
      const proven = yield* up(computer({}, "same", HEAD).end, thread(), {
        ...folder,
        branchMade: true,
      });
      expect(approvedHandOver(proven, undefined)).toEqual(proven.handOver);
    }),
  );

  it.effect("is checked again before each send, and expires", () =>
    Effect.gen(function* () {
      const owed = (yield* up(computer({ 412: OPEN }).end)).handOver!;
      const MOVED = 1_000_000;
      const check = (
        pulls: Readonly<Record<number, PullRequestHead | undefined>>,
        local: string | null = HEAD,
        now = MOVED + 60_000,
        handed = owed,
      ) => {
        const asked: Array<string> = [];
        const end = {
          pullRequestHead: (cwd: string, repository: string, number: number) =>
            Effect.sync(() => {
              asked.push(`${cwd} ${repository}#${number}`);
              return pulls[number];
            }),
          branchHead: (cwd: string, branch: string) =>
            Effect.sync(() => {
              asked.push(`${cwd} ${branch}`);
              return local ?? undefined;
            }),
        } as unknown as MoveEnd;
        return stillHandedUp(end, handed, MOVED, now).pipe(
          Effect.map((still) => ({ still, asked })),
        );
      };
      const fine = yield* check({ 412: OPEN });
      expect(fine.still).toBeUndefined();
      expect(fine.asked).toEqual(["/repos/shop acme/shop#412", "/repos/shop feat/cart"]);
      // GitHub, or this computer, couldn't be read: asked again later.
      expect((yield* check({})).still).toBe("unknown");
      expect((yield* check({ 412: OPEN }, null)).still).toBe("unknown");
      // Anything that changed is final.
      for (const pull of [
        { ...OPEN, open: false },
        { ...OPEN, sameRepository: false },
        { ...OPEN, branch: "feat/other" },
        { ...OPEN, head: "d".repeat(40) },
      ])
        expect((yield* check({ 412: pull })).still).toHaveProperty("refused");
      expect((yield* check({ 412: OPEN }, "d".repeat(40))).still).toHaveProperty("refused");
      // Past its time it isn't sent at all, and GitHub isn't asked.
      const late = yield* check({ 412: OPEN }, HEAD, MOVED + PULL_REQUEST_HAND_OVER_LASTS_MS + 1);
      expect(late.still).toHaveProperty("refused");
      expect(late.asked).toEqual([]);
      // A branch this computer proved owes no check; one with no clone recorded can't be checked.
      const { clone: _none, ...noClone } = owed;
      expect((yield* check({ 412: OPEN }, HEAD, MOVED, noClone)).still).toHaveProperty("refused");
      const { pullRequest: _number, ...unnumbered } = owed.branches[0]!;
      const plain = { ...owed, branches: [unnumbered] };
      expect((yield* check({}, null, MOVED, plain)).still).toBeUndefined();
    }),
  );
});

/** `gh` as a stand-in answers it (no network, no sign-in); everything else as it runs. */
const withGh = (live: ProcShape, answer: () => { status: number; view: object }): ProcShape => ({
  run: (bin, args, options) =>
    bin === "gh"
      ? Effect.sync(() => {
          const { status, view } = answer();
          return {
            status,
            stdout: status === 0 ? JSON.stringify(view) : "",
            stderr: status === 0 ? "" : "API rate limit exceeded",
          } as never;
        })
      : live.run(bin, args, options),
});

describe("a pull request as this computer reads it from GitHub", () => {
  it.live("is open, from this repository, on github.com, only as GitHub says it is", () =>
    Effect.gen(function* () {
      let answer = { status: 0, view: {} as object };
      const end = localMoveEnd({
        proc: withGh(yield* Proc, () => answer),
        worktrees: { remove: () => Effect.void },
        projects: Effect.succeed([]),
        dataDir: "/nonexistent",
      });
      const read = (view: object, status = 0) => {
        answer = {
          status,
          view: {
            number: 412,
            url: "https://github.com/Acme/Shop/pull/412",
            title: "Cart totals",
            headRefName: "feat/cart",
            isCrossRepository: false,
            state: "OPEN",
            headRefOid: HEAD,
            baseRefName: "main",
            headRepository: { name: "Shop" },
            headRepositoryOwner: { login: "Acme" },
            ...view,
          },
        };
        return end.pullRequestHead!("/repos/shop", "acme/shop", 412);
      };
      expect(yield* read({})).toEqual(OPEN);
      // A draft is the person's own open pull request.
      expect((yield* read({ isDraft: true }))?.open).toBe(true);
      for (const state of ["CLOSED", "MERGED"]) expect((yield* read({ state }))?.open).toBe(false);
      for (const view of [
        { isCrossRepository: true },
        { isCrossRepository: true, headRepositoryOwner: { login: "someone" } },
        { url: "https://github.com/acme/shop-v2/pull/412" },
        { headRepositoryOwner: { login: "someone" } },
      ])
        expect((yield* read(view))?.sameRepository).toBe(false);
      for (const headRefOid of [HEAD.toUpperCase(), "", "c".repeat(39)])
        expect((yield* read({ headRefOid }))?.head).toBeUndefined();
      // Another GitHub than github.com (gh's default host may be one), or no answer, is none.
      expect(yield* read({ url: "https://ghe.example.test/Acme/Shop/pull/412" })).toBeUndefined();
      expect(yield* read({}, 1)).toBeUndefined();
      expect(yield* read({ nope: 1, url: "", headRefName: "" })).toBeUndefined();
    }).pipe(Effect.provide(ProcLive)),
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
      // A tag named like the branch doesn't make the folder seem off it.
      sh(seed, "tag", "feat/cart", pushed);
      expect(yield* against(pushed)).toBe("same");
      expect(yield* end.branchHead!(seed, "feat/cart")).toBe(pushed);
      sh(seed, "checkout", "--quiet", "main");
      expect(yield* against(pushed)).toBe("elsewhere");
      // The clone's own branch is read whichever branch it has checked out.
      expect(yield* end.branchHead!(seed, "feat/cart")).toBe(pushed);
      expect(yield* end.branchHead!(seed, "feat/none")).toBeUndefined();
      removeDir(dir);
    }).pipe(Effect.provide(ProcLive)),
  );
});
