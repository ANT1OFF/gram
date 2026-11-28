// @vitest-environment happy-dom
/* oxlint-disable anti-slop/no-module-mocking -- happy-dom can't draw NumberFlow's digits */
import type { PrDetailResult, ThreadId } from "@gram/contracts";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mockPrDetail } from "@/api/mock-git";
import type * as Motion from "@/motion";
import { useThreadsStore } from "@/stores/threads";

import { PrPanel } from "./pr-panel";
import { renderWithApi } from "./test-utils";

vi.mock("@/motion", async (original) => ({
  ...(await original<typeof Motion>()),
  NumberTicker: ({ value }: { value: number }) => <span>{value}</span>,
}));

const T = "t-flaky" as ThreadId;

const worktree = (repo: string) => ({
  kind: "worktree" as const,
  path: `/code/${repo}/.worktrees/feat-shared-session`,
  repoRoot: `/code/${repo}`,
  branch: "feat/shared-session",
});

const badge = (repo: string, number: number, checks: "passing" | "failing") => ({
  number,
  state: "OPEN" as const,
  url: `https://github.com/${repo}/pull/${number}`,
  title: `PR ${number}`,
  isDraft: false,
  checks,
  headMatches: true,
  aheadOfPr: false,
  headRef: "feat/shared-session",
  baseRef: "main",
});

const seed = (spanning: boolean) =>
  useThreadsStore.setState({
    byId: {
      [T]: {
        thread: {
          id: T,
          checkout: worktree("web"),
          boundPr: {
            repo: "acme/web",
            number: 1109,
            monitor: true,
            mergeWhenReady: {
              method: "squash",
              allowedBy: "user",
              setAt: 1,
              after: [{ repo: "acme/api", number: 412 }],
            },
          },
          ...(spanning
            ? {
                extraCheckouts: [worktree("api"), worktree("infra")],
                extraPrs: [{ repo: "acme/api", number: 412, monitor: true }],
              }
            : {}),
        },
        git: {
          repo: true,
          branch: "feat/shared-session",
          origin: "acme/web",
          pr: badge("acme/web", 1109, "passing"),
          ...(spanning ? { extraPrs: [badge("acme/api", 412, "failing")] } : {}),
        },
      },
    } as never,
  });

const detail = (): PrDetailResult => mockPrDetail(T);

afterEach(() => {
  cleanup();
  useThreadsStore.setState({ byId: {} });
});

describe("PrPanel across repositories", () => {
  it("keeps one PR in one repository as the PR tab has it", async () => {
    seed(false);
    renderWithApi(<PrPanel threadId={T} />, { prDetail: vi.fn(async () => detail()) });
    expect(await screen.findByTestId("pr-panel")).toBeTruthy();
    expect(screen.queryByTestId("pr-repos")).toBeNull();
  });

  it("lists a section per repository under the merge order, and opens its own PR in full", async () => {
    seed(true);
    const prDetail = vi.fn(async () => detail());
    renderWithApi(<PrPanel threadId={T} />, { prDetail });
    const sections = await screen.findAllByTestId("pr-repo");
    expect(sections.map((section) => section.dataset["repo"])).toEqual(["web", "api", "infra"]);
    expect(within(sections[2]!).getByText(/No pull request/)).toBeTruthy();
    expect(screen.getByTestId("pr-merge-order").textContent).toContain(
      "web #1109 waits for api #412",
    );
    expect(prDetail).not.toHaveBeenCalled();

    fireEvent.click(within(sections[0]!).getByTestId("pr-repo-open"));
    expect(await screen.findByTestId("pr-panel")).toBeTruthy();
    fireEvent.click(screen.getByTestId("pr-repos-back"));
    expect(await screen.findByTestId("pr-repos")).toBeTruthy();
  });
});
