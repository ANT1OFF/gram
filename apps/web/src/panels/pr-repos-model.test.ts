import { HostId, type BoundPr, type GitState, type PrStatus } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { workerHeadRepos } from "@/orchestration/board-model";

import {
  mergeOrderLines,
  repoSectionsOf,
  showsRepoSections,
  type ReposThread,
} from "./pr-repos-model";

const badge = (repo: string, number: number, more: Partial<PrStatus> = {}): PrStatus => ({
  number,
  state: "OPEN",
  url: `https://github.com/${repo}/pull/${number}`,
  title: `PR ${number}`,
  isDraft: false,
  checks: "passing",
  headMatches: true,
  aheadOfPr: false,
  headRef: "feat/shared-session",
  baseRef: "main",
  ...more,
});

const git = (pr: PrStatus | undefined, extraPrs: readonly PrStatus[] = []): GitState => ({
  repo: true,
  branch: "feat/shared-session",
  worktree: true,
  head: "abc",
  changesToken: "",
  changedFiles: 0,
  behindBase: 0,
  aheadBase: 1,
  conflicts: false,
  origin: "acme/web",
  ...(pr === undefined ? {} : { pr }),
  ...(extraPrs.length === 0 ? {} : { extraPrs }),
});

const identity = (repo: string) =>
  JSON.stringify(["https:", "example.test", "443", "", `/${repo}.git`]);

const worktree = (repo: string) => ({
  kind: "worktree" as const,
  path: `/code/${repo}/.worktrees/feat-shared-session`,
  repoRoot: `/code/${repo}`,
  branch: "feat/shared-session",
});

const machineWorktree = (repo: string, hash: string) => ({
  kind: "worktree" as const,
  path: `/srv/repos/example.test/acme/${repo}+${hash}/.worktrees/feat-shared-session`,
  repoRoot: `/srv/repos/example.test/acme/${repo}+${hash}`,
  hostId: HostId.make("m-1"),
  branch: "feat/shared-session",
  cloneIdentity: JSON.stringify(["https:", "example.test", "443", "", `/acme/${repo}.git`]),
});

const web: BoundPr = {
  repo: "acme/web",
  number: 1109,
  monitor: true,
  mergeWhenReady: {
    method: "squash",
    allowedBy: "user",
    setAt: 1,
    after: [{ repo: "acme/api", number: 412 }],
  },
};
const api: BoundPr = { repo: "acme/api", number: 412, monitor: true, reviewMonitor: true };

const spanning: ReposThread = {
  checkout: worktree("web"),
  extraCheckouts: [worktree("api"), worktree("infra")],
  boundPr: web,
  extraPrs: [api],
};
const names = { primary: "web", others: ["api", "infra"] };
const state = git(badge("acme/web", 1109), [badge("acme/api", 412, { checks: "failing" })]);

describe("showsRepoSections", () => {
  it("keeps one PR in one repository as the PR tab has it", () => {
    expect(showsRepoSections({ checkout: worktree("web"), boundPr: web }, state)).toBe(false);
    expect(showsRepoSections({ checkout: worktree("web") }, git(badge("acme/web", 7)))).toBe(false);
  });

  it("lists sections for a second PR or a second repository", () => {
    expect(
      showsRepoSections({ checkout: worktree("web"), boundPr: web, extraPrs: [api] }, state),
    ).toBe(true);
    expect(
      showsRepoSections(
        { checkout: worktree("web"), extraCheckouts: [worktree("api")] },
        git(undefined),
      ),
    ).toBe(true);
  });
});

describe("repoSectionsOf", () => {
  it("puts each PR under its repository, the thread's own first, a repository without one last", () => {
    const sections = repoSectionsOf(spanning, state, names);
    expect(sections.map((section) => [section.name, section.pr?.number])).toEqual([
      ["web", 1109],
      ["api", 412],
      ["infra", undefined],
    ]);
    expect(sections[0]!.pr).toMatchObject({ own: true, baseRef: "main" });
    expect(sections[1]!.pr).toMatchObject({ own: false, bound: api });
    expect(sections[2]!.branch).toBe("feat/shared-session");
  });

  it("gives a PR in a repository the thread has no worktree in a section of its own", () => {
    const thread = {
      ...spanning,
      extraPrs: [api, { repo: "acme/docs", number: 9, monitor: false }],
    };
    const sections = repoSectionsOf(thread, state, names);
    expect(sections.map((section) => section.name)).toEqual(["web", "api", "docs", "infra"]);
  });

  it("names a repository by its folder when the names don't line up with the worktrees", () => {
    const sections = repoSectionsOf(spanning, state, { primary: "web", others: [] });
    expect(sections.map((section) => section.name)).toEqual(["web", "api", "infra"]);
  });

  describe("a thread on another machine", () => {
    // Its clones sit in folders with a hash suffix, its git state names no origin (a joined
    // machine's never does), and its project names differ from its folders'.
    const hosted = {
      checkout: machineWorktree("web", "0123456789abcdef"),
      extraCheckouts: [machineWorktree("api", "fedcba9876543210")],
      boundPr: web,
      extraPrs: [api],
    } as ReposThread;
    const { origin: _origin, ...noOrigin } = state;

    it("puts each PR under its repository's checkout and lists none without one", () => {
      const sections = repoSectionsOf(hosted, noOrigin, workerHeadRepos(hosted, undefined));
      expect(sections.map((section) => [section.name, section.pr?.number])).toEqual([
        ["web", 1109],
        ["api", 412],
      ]);
    });

    it("holds by repository whatever the project names are", () => {
      const sections = repoSectionsOf(hosted, noOrigin, { primary: "Web", others: ["Backend"] });
      expect(sections.map((section) => [section.name, section.pr?.number])).toEqual([
        ["Web", 1109],
        ["Backend", 412],
      ]);
    });

    it("names a clone without a recorded origin by its folder, without the hash", () => {
      const { cloneIdentity: _own, ...own } = hosted.checkout;
      const { cloneIdentity: _extra, ...extra } = hosted.extraCheckouts![0]!;
      const unrecorded = { ...hosted, checkout: own, extraCheckouts: [extra] } as ReposThread;
      expect(workerHeadRepos(unrecorded, undefined)).toEqual({ primary: "web", others: ["api"] });
    });
  });

  it("gives two checkouts of one repository its PRs in turn", () => {
    const twice = {
      checkout: { ...worktree("web"), cloneIdentity: identity("acme/web") },
      extraCheckouts: [
        { ...worktree("api"), cloneIdentity: identity("acme/api") },
        {
          ...worktree("api"),
          path: "/code/api/.worktrees/second",
          cloneIdentity: identity("acme/api"),
        },
      ],
      boundPr: web,
      extraPrs: [api, { repo: "acme/api", number: 413, monitor: false }],
    } as ReposThread;
    const sections = repoSectionsOf(twice, state, { primary: "web", others: ["api", "api"] });
    expect(sections.map((section) => [section.key, section.pr?.number])).toEqual([
      [twice.checkout.path, 1109],
      [twice.extraCheckouts![0]!.path, 412],
      [twice.extraCheckouts![1]!.path, 413],
    ]);
  });
});

describe("mergeOrderLines", () => {
  it("says which PR waits for which, by repository", () => {
    expect(mergeOrderLines(repoSectionsOf(spanning, state, names))).toEqual([
      "web #1109 waits for api #412",
    ]);
  });

  it("reads a dependency as an order too, and leaves a settled one out", () => {
    const dependsOn = [
      { repo: "acme/web", number: 1109, setBy: "thread" as const, setAt: 1 },
      {
        repo: "acme/infra",
        number: 7,
        setBy: "thread" as const,
        setAt: 1,
        seen: { state: "merged" as const },
      },
    ];
    const thread = {
      ...spanning,
      boundPr: { repo: web.repo, number: web.number, monitor: true },
      extraPrs: [{ ...api, dependsOn }],
    };
    expect(mergeOrderLines(repoSectionsOf(thread, state, names))).toEqual([
      "api #412 waits for web #1109",
    ]);
  });

  it("is empty when nothing waits", () => {
    const thread = { ...spanning, boundPr: { repo: "acme/web", number: 1109, monitor: false } };
    expect(mergeOrderLines(repoSectionsOf(thread, state, names))).toEqual([]);
  });
});
