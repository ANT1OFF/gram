import type { GhReach, StartFromIssue } from "@gram/contracts";

import { createBranchesMock } from "../branches/mock";
import type { MockWorld } from "../mock-world";
import type { StartFromApi } from "./types";

const base = (root: string) =>
  root
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() ?? "repo";
const repoOf = (root: string) => `example/${base(root)}`.toLowerCase();

const items = (repo: string): StartFromIssue[] => [
  {
    kind: "issue",
    repo,
    number: 42,
    title: "Sign-in fails after the session expires",
    url: `https://github.com/${repo}/issues/42`,
    state: "open",
    body: "Steps:\n1. Sign in.\n2. Wait for the session to expire.\n3. Reload.\n\nExpected the sign-in page; got a blank screen.",
  },
  {
    kind: "pr",
    repo,
    number: 41,
    title: "Retry the token refresh once",
    url: `https://github.com/${repo}/pull/41`,
    state: "open",
    body: "",
  },
  {
    kind: "issue",
    repo,
    number: 37,
    title: "Settings page loses its scroll position",
    url: `https://github.com/${repo}/issues/37`,
    state: "open",
    body: "Switching tabs scrolls back to the top.",
  },
];

/**
 * `StartFromApi` over synthetic issues: `gh` is signed in until a scenario says otherwise
 * (`setMockGhReach`), never the host's own login.
 */
export function createStartFromMock(world: MockWorld) {
  let gh: GhReach = "ready";
  const api: StartFromApi = {
    startFromSearch: async ({ projectRoot, query, repo, number }) => {
      await world.delay(120);
      if (gh !== "ready") return { gh, items: [] };
      const origin = repoOf(projectRoot);
      if (repo !== undefined && repo.toLowerCase() !== origin) return { gh, items: [], origin };
      const all = items(origin);
      const words = query.trim().toLowerCase();
      const found =
        number !== undefined
          ? all.filter((item) => item.number === number)
          : all.filter((item) => words !== "" && item.title.toLowerCase().includes(words));
      return { gh, items: found.map(({ body: _body, ...item }) => item), origin };
    },
    startFromIssue: async (projectRoot, repo, number) => {
      await world.delay(80);
      if (repo.toLowerCase() !== repoOf(projectRoot)) {
        throw new Error(`${repo} isn't this project's repository on GitHub`);
      }
      const found = items(repo).find((item) => item.number === number && item.kind === "issue");
      if (found === undefined) throw new Error(`${repo}#${number} isn't an issue`);
      return found;
    },
    assignedIssues: async () => {
      await world.delay(60);
      if (gh !== "ready") return { gh, issues: [] };
      const projects = world.projects();
      return {
        gh,
        issues: projects.slice(0, 1).flatMap((project) =>
          items(repoOf(project.root))
            .filter((item) => item.kind === "issue")
            .map(({ repo, number, title, url }) => ({
              repo,
              number,
              title,
              url,
              updatedAt: new Date(0).toISOString(),
              projectRoot: project.root,
            })),
        ),
      };
    },
  };
  return {
    ...api,
    /** Whether the mock's `gh` is installed and signed in. */
    setMockGhReach(next: GhReach) {
      gh = next;
    },
  };
}

/** Where New starts from in the mock: the repository's branches, and its issues and PRs. */
export const createStartPointsMock = (world: MockWorld) => ({
  ...createBranchesMock(world),
  ...createStartFromMock(world),
});
