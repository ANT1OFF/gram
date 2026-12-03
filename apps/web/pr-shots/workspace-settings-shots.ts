import { expect, type Page } from "@playwright/test";

import type { Shot } from "./shots";

/** Invented repository names, sorted as the server lists them; five are in the workspace. */
const REPOS = [
  "analytics",
  "api",
  "auth-service",
  "billing",
  "client-app",
  "cli",
  "design-tokens",
  "docs",
  "edge-proxy",
  "email-templates",
  "feature-flags",
  "infra",
  "ios-app",
  "load-tests",
  "marketing-site",
  "mobile-shared",
  "notifications",
  "payments",
  "playground",
  "reports",
  "search",
  "storybook",
  "terraform-modules",
  "web",
  "worker-queue",
];

/** The mock's own repositories, the five in the workspace, scattered through the list above. */
const PICKED = [
  "/Users/dev/code/api",
  "/Users/dev/Documents/code/client-app",
  "/Users/dev/code/docs",
  "/Users/dev/Documents/code/infra",
  "/Users/dev/code/web",
];

/** As many as `projects.scripts` offers at most (`SUGGESTIONS_MAX`). */
const SCRIPT_NAMES = [
  "dev",
  "build",
  "test",
  "lint",
  "typecheck",
  "format",
  "format:check",
  "preview",
  "e2e",
  "e2e:ui",
  "storybook",
  "build-storybook",
  "clean",
  "codegen",
  "db:migrate",
  "db:seed",
  "db:reset",
  "test:watch",
  "test:coverage",
  "lint:fix",
  "analyze",
  "release",
  "changeset",
  "docs:dev",
  "docs:build",
  "bench",
  "check",
  "prepare",
  "postinstall",
  "deploy:preview",
];

/**
 * A workspace of five repositories among the 25 Gram knows, the first with the most scripts its
 * `package.json` can offer and none added, the rest with a few; at its settings page, the window
 * grown to the page's whole height.
 */
const openBusyWorkspace = async (page: Page, width = 1280) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/settings/workspaces");
  await page.getByTestId("workspace-settings").waitFor();
  const workspaceId = await page.evaluate(
    async ({ names, picked, scripts }) => {
      const api = window.gramMock!;
      const projects = [];
      for (const root of picked) projects.push(await api.addProject(root));
      const byName = new Map(projects.map((project) => [project.name, project]));
      api.listRepositories = async () => ({
        repos: names.map((name) => {
          const project = byName.get(name);
          return project === undefined
            ? { name, root: `/Users/dev/code/${name}` }
            : { name, root: project.root, projectId: project.id };
        }),
      });
      const offered = new Map(
        projects.map((project, i) => [project.id, i === 0 ? scripts : scripts.slice(0, 3 + i)]),
      );
      const own = api.projectScripts.bind(api);
      api.projectScripts = async (projectId) => {
        const real = await own(projectId);
        const taken = new Set(real.scripts.map((script) => script.name));
        return {
          ...real,
          suggestions: (offered.get(projectId) ?? [])
            .filter((name) => !taken.has(name))
            .map((name) => ({
              name,
              command: `pnpm run ${name}`,
              source: "package.json" as const,
            })),
        };
      };
      const [first, ...rest] = projects.map((project) => project.id);
      const state = await api.saveWorkspace({
        name: "storefront",
        projectIds: [first!, ...rest],
        homeProjectId: first!,
      });
      return state.workspace.id;
    },
    { names: REPOS, picked: PICKED, scripts: SCRIPT_NAMES },
  );
  await page.evaluate((id) => {
    history.pushState({}, "", `/settings/workspaces/${id}`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, workspaceId);
  await page.getByTestId("workspace-page").waitFor();
  await expect(page.getByTestId("project-scripts-editor")).toHaveCount(5);
  await expect(page.getByText("Loading scripts…")).toHaveCount(0);
};

/** Grows the window to the settings pane's whole height, once that height holds still. */
const fitPage = async (page: Page) => {
  const height = () =>
    page.evaluate(() => {
      const pane = document.querySelector("[data-settings-results]")?.parentElement;
      if (pane === null || pane === undefined) return 0;
      pane.scrollTop = 0;
      return pane.getBoundingClientRect().top + pane.scrollHeight;
    });
  let last = -1;
  await expect
    .poll(
      async () => {
        const now = await height();
        const still = now > 0 && now === last;
        last = now;
        return still;
      },
      { intervals: [300] },
    )
    .toBe(true);
  const size = page.viewportSize();
  await page.setViewportSize({
    width: size?.width ?? 1280,
    height: Math.max(900, Math.ceil(await height()) + 40),
  });
};

export const WORKSPACE_SETTINGS_SHOTS: readonly Shot[] = [
  {
    name: "workspace-settings-busy",
    title:
      "Workspace settings: 5 of 25 known repositories, one project with 30 found scripts, at rest",
    open: async (page) => {
      await openBusyWorkspace(page);
      await fitPage(page);
    },
  },
  {
    name: "workspace-settings-busy-narrow",
    title: "The same workspace's Basics and Project scripts in a narrow window",
    modes: ["dark"],
    open: async (page) => {
      await openBusyWorkspace(page, 560);
      await fitPage(page);
    },
  },
  {
    name: "workspace-settings-add-repo",
    title: "Add repository open: the known repositories not in it, filtered by what is typed",
    open: async (page) => {
      await openBusyWorkspace(page);
      await page.getByTestId("workspace-add-repo").click();
      await page.getByRole("searchbox", { name: "Filter repositories" }).fill("s");
    },
    element: (page) => page.getByTestId("workspace-basics"),
  },
  {
    name: "workspace-settings-found-scripts",
    title: "Project scripts with one project's found scripts open and filtered",
    open: async (page) => {
      await openBusyWorkspace(page);
      await page.getByRole("button", { name: /Found in this project · 30/ }).click();
      await page.getByRole("searchbox", { name: "Filter found scripts" }).fill("test");
    },
    element: (page) => page.getByTestId("workspace-scripts"),
  },
];
