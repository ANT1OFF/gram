import { effectiveCheckout, type ThreadId } from "@gram/contracts";
import type { MouseEvent } from "react";

import { useApi } from "@/api/context";
import { openExternalUrl } from "@/api/open-external";
import { openPrPanel } from "@/components/git-badges";
import { PrMarkIcon } from "@/components/pr-marks";
import { prMarksOf, prTooltipOf } from "@/components/pr-marks-model";
import { cn } from "@/lib/utils";
import { workerHeadRepos } from "@/orchestration/board-model";
import { useThreadRepos } from "@/orchestration/use-thread-repos";
import { useThreadsStore } from "@/stores/threads";

import { repoSectionsOf, type RepoPr } from "../pr-repos-model";
import { useFilesAlone } from "./alone";
import type { TreeRoot } from "./file-tree";

/**
 * The tree's roots for a thread across repositories: its own checkout first, then each worktree it
 * holds in another repository, each with its branch and its PR's chip. Undefined for a thread in one,
 * whose tree starts at its checkout's files. A page without the app has no PR tab, so no chips.
 */
export function useFileRoots(
  threadId: ThreadId,
  root: string | undefined,
): readonly TreeRoot[] | undefined {
  const alone = useFilesAlone();
  const listed = useThreadsStore((s) => s.byId[threadId]?.thread);
  const git = useThreadsStore((s) => s.byId[threadId]?.git);
  const repos = useThreadRepos(threadId);
  const thread = alone?.thread ?? listed;
  const names = alone === undefined ? repos.names : workerHeadRepos(alone.thread, undefined);
  if (thread === undefined || names === undefined || root === undefined) return undefined;
  if ((thread.extraCheckouts?.length ?? 0) === 0) return undefined;
  const sections = repoSectionsOf(thread, git, names);
  const own = effectiveCheckout(thread).path;
  const places = [
    { path: root, key: own, branch: git?.branch },
    ...(thread.extraCheckouts ?? []).map((extra) => ({
      path: extra.path,
      key: extra.path,
      branch: extra.branch,
    })),
  ];
  return places.map((place) => {
    const section = sections.find((each) => each.key === place.key);
    const pr = section?.pr;
    return {
      path: place.path,
      name: section?.name ?? place.path.split("/").at(-1) ?? place.path,
      branch: place.branch ?? section?.branch,
      chip:
        pr === undefined || alone !== undefined ? undefined : (
          <RootPrChip threadId={threadId} pr={pr} />
        ),
    };
  });
}

function RootPrChip({ threadId, pr }: { threadId: ThreadId; pr: RepoPr }) {
  const api = useApi();
  const marks = pr.facts === undefined ? undefined : prMarksOf(pr.facts);
  const failing = marks?.checks?.kind === "failing";
  const open = (event: MouseEvent) => {
    event.stopPropagation();
    if (pr.own) openPrPanel(threadId);
    else if (pr.url !== undefined) void openExternalUrl(api, pr.url);
  };
  return (
    <button
      type="button"
      data-testid="files-root-pr"
      data-pr={pr.number}
      title={pr.facts === undefined ? `#${pr.number}` : prTooltipOf(pr.facts, marks)}
      onClick={open}
      className={cn(
        "inline-flex h-5 cursor-default items-center gap-1 rounded-(--radius-sm) px-1.5 text-meta outline-none focus-visible:ring-2 focus-visible:ring-ring",
        failing
          ? "bg-transparent text-foreground ring-1 ring-border-strong ring-inset"
          : "bg-sidebar-row-hover text-muted-foreground",
      )}
    >
      {marks !== undefined && <PrMarkIcon group="state" mark={marks.state} />}
      <span className="font-mono tabular-nums">#{pr.number}</span>
      {failing && <PrMarkIcon group="checks" mark={marks?.checks} />}
    </button>
  );
}
