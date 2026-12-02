import type { Project, ThreadId, ThreadSummary } from "@gram/contracts";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { useApi } from "@/api/context";
import { prefillDraftProject } from "@/composer/draft-prefill";
import { startedFromIssue } from "@/composer/start-from";
import { prefillStartFrom } from "@/composer/start-from-prefill";
import { projectNameOf } from "@/settings/workspace-settings-model";

import { threadScope, type PaletteItem } from "./palette-items";

/** The pull requests threads follow, each opening its thread. */
export const prItems = (
  recent: readonly ThreadSummary[],
  projects: readonly Project[],
  goTo: (threadId: ThreadId) => void,
): PaletteItem[] =>
  recent.flatMap((summary) => {
    const pr = summary.git?.pr;
    if (pr === undefined) return [];
    return [
      {
        id: `pr:${summary.thread.id}`,
        label: `#${pr.number} ${pr.title}`,
        hint: `${projectNameOf(projects, summary.thread.projectId)} · ${summary.thread.title}`,
        keywords: `${pr.url} pull request`,
        scope: threadScope(summary.thread),
        run: () => goTo(summary.thread.id),
      },
    ];
  });

/**
 * The palette's open issues assigned to the user on GitHub: Enter opens New with the issue in Start
 * from, or the thread that already started from it ("Has a thread"). One whose repository no
 * project here has stays listed, dimmed, saying how to add it.
 */
export function useAssignedIssueItems(
  recent: readonly ThreadSummary[],
  goTo: (threadId: ThreadId) => void,
): PaletteItem[] {
  const api = useApi();
  const navigate = useNavigate();
  const { data } = useQuery({
    queryKey: ["issues.assigned"],
    queryFn: () => api.assignedIssues(),
    retry: false,
    staleTime: 60_000,
  });
  const assigned = data?.issues ?? [];
  const repos = new Set(assigned.map((issue) => issue.repo.toLowerCase()));
  return assigned.map((issue) => {
    const root = issue.projectRoot;
    const started =
      root === undefined
        ? undefined
        : recent.find((summary) =>
            startedFromIssue(summary.thread, { ...issue, projectRoot: root }),
          );
    const words = [
      ...(repos.size > 1 ? [issue.repo] : []),
      ...(started === undefined ? [] : ["Has a thread"]),
    ].join(" · ");
    return {
      id: `issue:${issue.repo}#${issue.number}`,
      label: `#${issue.number} ${issue.title}`,
      ...(words === "" ? {} : { hint: words }),
      keywords: `${issue.repo} ${issue.url} issue assigned github`,
      ...(root === undefined
        ? {
            unavailable: `No repository here has ${issue.repo} as its origin: add it with Add repository… to start from this issue.`,
          }
        : {}),
      run: () => {
        if (started !== undefined) return goTo(started.thread.id);
        if (root === undefined) return;
        prefillDraftProject(root);
        prefillStartFrom({ kind: "issue", repo: issue.repo, number: issue.number });
        void navigate({ to: "/new" });
      },
    };
  });
}
