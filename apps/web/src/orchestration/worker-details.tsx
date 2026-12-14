import type { Thread } from "@gram/contracts";
import { Link } from "@tanstack/react-router";
import { FolderGit2, Pause, Repeat } from "lucide-react";

import { useThreadsStore } from "@/stores/threads";
import { workerPauseLine } from "@/thread/orchestration-model";
import { LockWaits, WorkerJobs } from "@/thread/worker-jobs";

import { workerRepoNames } from "./board-model";
import { useResume } from "./use-board-actions";
import { useOrchestratorLedgerSelect, useWorkspaces } from "./use-orchestration";
import { workerEntryOf } from "./workers-model";
import { useWorkerPause } from "./worker-pause";

const BANNER =
  "flex min-w-0 items-center gap-2 border-b border-border px-3 py-1 text-meta text-foreground";

/**
 * What a worker's crumbs can't say, under the header and only while it applies: the repos a
 * multi-repo worker works in, the routine that started it, and its workspace's pause: a filled
 * band that names the workspace and resumes all of it.
 */
export function WorkerDetails({
  thread,
  repos: showRepos,
  action,
}: {
  thread: Thread;
  /** Its multi-repo note; off where the worker pane's head names the repositories instead. */
  repos: boolean;
  action: string;
}) {
  const workspace = useWorkspaces().find((state) => state.workspace.id === thread.workspaceId);
  const { data: entry } = useOrchestratorLedgerSelect(workspace?.workspace.id, (ledger) =>
    workerEntryOf(ledger.features, thread.id),
  );
  const status = useThreadsStore((s) => s.byId[thread.id]?.status);
  const held = entry?.userIntervened === true;
  const pause = useWorkerPause(thread.id, status, held);
  const resume = useResume(workspace?.workspace.id);
  const hasJobs = !!thread.jobs?.length;
  const waiting = !!thread.lockWaits?.length;
  if (thread.spawnedBy === undefined) return null;
  const repos = workerRepoNames(thread, entry);
  const routine = thread.spawnedBy.routine;

  return (
    <>
      {waiting && <LockWaits threadId={thread.id} />}
      {hasJobs && <WorkerJobs jobs={thread.jobs} />}
      {pause !== undefined && (
        <div
          data-testid="worker-banner-workspace-paused"
          data-pause={pause.state}
          role="status"
          className={`${BANNER} bg-muted/60`}
        >
          <Pause aria-hidden className="size-icon-row shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-medium">Workspace paused</span>
          <span
            className="min-w-0 flex-1 truncate text-muted-foreground"
            title={workerPauseLine(pause.state, pause.at)}
          >
            {workerPauseLine(pause.state, pause.at)}
          </span>
          <button
            type="button"
            data-testid="worker-banner-resume"
            className={`${action} font-medium text-foreground`}
            onClick={() => void resume()}
          >
            Resume workspace
          </button>
        </div>
      )}
      {routine !== undefined && (
        <p
          data-testid="worker-banner-routine"
          className="flex min-w-0 items-center gap-2 border-b border-edge px-3 py-1 text-meta text-muted-foreground"
        >
          <Repeat aria-hidden className="size-icon-row shrink-0" />
          <span className="min-w-0 truncate" title={`From routine ${routine.name}`}>
            From routine <span className="text-foreground/80">{routine.name}</span>
          </span>
          {workspace !== undefined && (
            <Link
              to="/settings/routines"
              search={{ highlight: workspace.workspace.name }}
              data-testid="worker-banner-routines"
              className={action}
            >
              Routines
            </Link>
          )}
        </p>
      )}
      {showRepos && repos !== undefined && (
        <p
          data-testid="worker-banner-repos"
          className="flex min-w-0 items-start gap-1.5 border-b border-edge bg-card/40 px-3 py-1 text-meta text-muted-foreground"
        >
          <FolderGit2 aria-hidden className="mt-0.5 size-icon-row shrink-0" />
          <span className="min-w-0">
            Works in <span className="text-foreground/80">{repos.primary}</span>
            {repos.others.map((name, index) => (
              <span key={name}>
                {index === repos.others.length - 1 ? " and " : ", "}
                <span className="text-foreground/80">{name}</span>
              </span>
            ))}
            . Undo and rewind put back {repos.primary} only, for now.
          </span>
        </p>
      )}
    </>
  );
}
