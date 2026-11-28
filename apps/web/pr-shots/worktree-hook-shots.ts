import { expect, type Page } from "@playwright/test";

import { ThreadId } from "@gram/contracts";
import type { Shot } from "./shots";

/**
 * t-deps as a worker on a provisioned host whose provider turned worktree hooks off: two
 * repositories in `+<identity>` clone folders, each with its setup and resume skipped for the
 * same reason.
 */
const openHostSkippedHooks = async (page: Page, open: boolean) => {
  await page.goto("/t/t-deps");
  await expect(page.getByTestId("transcript").getByText("Bumped", { exact: false })).toBeVisible();
  await page.evaluate((id) => {
    const world = window.gramMock!.world;
    const app = "/srv/host/repos/github.com/example/api+0123456789abcdef";
    const web = "/srv/host/repos/github.com/example/web+fedcba9876543210";
    const reason = "The host provider has disabled worktree hooks for this environment.";
    const hook = (repo: string, kind: "setup" | "resume") => ({
      checkout: `${repo}/.worktrees/deps-bump`,
      generation: "fixture-worktree",
      kind,
      result: { status: "skipped" as const, durationMs: 0, log: "", reason },
    });
    world.updateThread(id, {
      checkout: { kind: "worktree", path: `${app}/.worktrees/deps-bump`, repoRoot: app },
      extraCheckouts: [{ kind: "worktree", path: `${web}/.worktrees/deps-bump`, repoRoot: web }],
      worktreeHooks: [
        hook(app, "setup"),
        hook(web, "setup"),
        hook(app, "resume"),
        hook(web, "resume"),
      ],
    });
  }, ThreadId.make("t-deps"));
  const notice = page.getByRole("complementary", { name: "Worktree hooks" });
  await expect(notice).toBeVisible();
  if (open) await notice.locator("summary").first().click();
};

export const WORKTREE_HOOK_SHOTS: readonly Shot[] = [
  {
    name: "worktree-hooks-host-off",
    title:
      "A worker on a host with worktree hooks off: setup and resume skipped in two repositories",
    open: (page) => openHostSkippedHooks(page, false),
    element: (page) => page.getByRole("complementary", { name: "Worktree hooks" }),
  },
  {
    name: "worktree-hooks-host-off-open",
    title: "The same, opened: the reason they were skipped",
    open: (page) => openHostSkippedHooks(page, true),
    element: (page) => page.getByRole("complementary", { name: "Worktree hooks" }),
  },
];
