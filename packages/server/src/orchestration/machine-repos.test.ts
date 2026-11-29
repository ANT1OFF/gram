import { describe, expect, it } from "@effect/vitest";
import {
  checkoutRepoOf,
  HostId,
  type Checkout,
  type PrStatus,
  type Project,
} from "@gram/contracts";
import { cloneIdentityOf } from "../host/repos.ts";
import { repoOfIdentity } from "../git/repo-reach.ts";
import { featuresOf, type WorkerFacts } from "./ledger.ts";
import { extraRepoFactsOf, projectOfCheckout, worktreesOf } from "./service/kit.ts";

// A worker on another machine works in clones made there, whose folders carry a hash suffix and
// which no project's root is; the workspace's projects for the same repositories are elsewhere.

const identity = (repo: string) => cloneIdentityOf(`https://example.test/${repo}.git`)!;

const project = (id: string, name: string, repo: string, root: string): Project =>
  ({
    id,
    name,
    root,
    repoRoot: root,
    originIdentity: identity(repo),
    bookmarked: false,
  }) as unknown as Project;

const projects = [
  project("p-web", "Storefront", "acme/web", "/code/web"),
  project("p-api", "Backend", "acme/api", "/code/api"),
];

const onMachine = (repo: string, hash: string, recorded = true): Checkout => ({
  kind: "worktree",
  path: `/srv/repos/example.test/${repo}+${hash}/.worktrees/feat-move`,
  repoRoot: `/srv/repos/example.test/${repo}+${hash}`,
  hostId: HostId.make("m-1"),
  branch: "feat/move",
  ...(recorded ? { cloneIdentity: identity(repo) } : {}),
});

const own = onMachine("acme/web", "0123456789abcdef");
const extra = onMachine("acme/api", "fedcba9876543210");

const badge = (repo: string, number: number): PrStatus => ({
  number,
  state: "OPEN",
  url: `https://example.test/${repo}/pull/${number}`,
  title: `PR ${number}`,
  isDraft: false,
  checks: "pending",
  headMatches: true,
  aheadOfPr: false,
  headRef: "feat/move",
  baseRef: "main",
});

const worker = (extras: WorkerFacts["extras"]): WorkerFacts => ({
  thread: {
    id: "w",
    projectId: "p-web",
    title: "Move a worker",
    model: { agent: "claude", model: "claude-sonnet-5-5" },
    parked: false,
    createdAt: 1,
    checkout: own,
    extraCheckouts: [extra],
    spawnedBy: { threadId: "orch", feature: "move" },
    boundPr: { repo: "acme/web", number: 1150, monitor: true },
    extraPrs: [{ repo: "acme/api", number: 3149, monitor: true }],
  } as unknown as WorkerFacts["thread"],
  project: projects[0],
  status: "running",
  usage: undefined,
  pendingRequests: [],
  completedReason: undefined,
  // A joined machine's git state carries no origin (`localTierOf`).
  git: { repo: true, changedFiles: 0, branch: "feat/move" } as NonNullable<WorkerFacts["git"]>,
  badge: badge("acme/web", 1150),
  files: [],
  lastReport: undefined,
  memo: { started: true } as WorkerFacts["memo"],
  extras,
  extraBadges: [badge("acme/api", 3149)],
});

describe("a worker's repositories on another machine", () => {
  it("belong to the workspace's projects by the repository they are clones of", () => {
    expect(projectOfCheckout(projects, own)?.id).toBe("p-web");
    expect(projectOfCheckout(projects, extra)?.id).toBe("p-api");
    // One on this machine still goes by its root alone.
    const { hostId: _hostId, ...local } = extra;
    expect(projectOfCheckout(projects, local)).toBeUndefined();
  });

  it("list the attached repository once, by its project, with its PR", () => {
    const row = featuresOf([worker([extraRepoFactsOf(projects, extra, undefined)])])[0]!
      .workers[0]!;
    expect(row.project).toBe("Storefront");
    expect(row.pr).toMatchObject({ repo: "acme/web", number: 1150 });
    expect(row.alsoIn).toEqual([
      expect.objectContaining({
        projectId: "p-api",
        project: "Backend",
        pr: expect.objectContaining({ repo: "acme/api", number: 3149 }),
      }),
    ]);
  });

  it("are named by their repository, never a clone's hashed folder, where no project has them", () => {
    expect(worktreesOf([], [extra]).map((each) => each.project)).toEqual(["api"]);
    expect(
      worktreesOf([], [onMachine("acme/api", "fedcba9876543210", false)]).map(
        (each) => each.project,
      ),
    ).toEqual(["api"]);
  });

  it("read the same repository from a recorded origin here as the web app does", () => {
    for (const url of [
      "https://example.test/acme/web.git",
      "https://example.test/acme/web",
      "ssh://git@example.test:2222/acme/web.git",
      "git@example.test:acme/web.git",
    ]) {
      const recorded = cloneIdentityOf(url)!;
      expect(checkoutRepoOf({ cloneIdentity: recorded })).toBe(repoOfIdentity(recorded));
      expect(repoOfIdentity(recorded)).toBe("acme/web");
    }
  });
});
