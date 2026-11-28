// @vitest-environment happy-dom
import type { Thread } from "@gram/contracts";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { WorktreeHookNotice } from "./worktree-hook-notice";

afterEach(cleanup);

const app = "/h/repos/github.com/o/app+0123456789abcdef";
const docs = "/h/repos/github.com/o/docs+fedcba9876543210";
const off = "The host provider has disabled worktree hooks for this environment.";
const hook = (repo: string, kind: "setup" | "resume", reason: string) => ({
  checkout: `${repo}/.worktrees/feat`,
  kind,
  generation: "g",
  result: { status: "skipped" as const, durationMs: 0, log: "", reason },
});
const threadWith = (worktreeHooks: ReturnType<typeof hook>[]) =>
  ({
    checkout: { kind: "worktree", path: `${app}/.worktrees/feat`, repoRoot: app },
    extraCheckouts: [{ kind: "worktree", path: `${docs}/.worktrees/feat`, repoRoot: docs }],
    worktreeHooks,
  }) as unknown as Thread;

describe("WorktreeHookNotice", () => {
  it("folds hooks every repository skipped for one reason into one line", () => {
    render(
      <WorktreeHookNotice
        thread={threadWith([
          hook(app, "setup", off),
          hook(docs, "setup", off),
          hook(app, "resume", off),
          hook(docs, "resume", off),
        ])}
      />,
    );
    const notice = screen.getByRole("complementary", { name: "Worktree hooks" });
    const [row, ...more] = notice.querySelectorAll("summary");
    expect(more).toHaveLength(0);
    expect(row?.textContent).toBe("Setup and resume skippedapp, docs");
    expect(within(notice).getAllByText(off)).toHaveLength(1);
  });

  it("keeps a row for each hook when their reasons differ", () => {
    render(
      <WorktreeHookNotice
        thread={threadWith([
          hook(app, "setup", off),
          hook(docs, "setup", "Gram does not run hooks in an untrusted checkout."),
        ])}
      />,
    );
    const rows = screen.getByRole("complementary").querySelectorAll("summary");
    expect([...rows].map((row) => row.textContent)).toEqual([
      "Setup skippedapp",
      "Setup skippeddocs",
    ]);
  });
});
