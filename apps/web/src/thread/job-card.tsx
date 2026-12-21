import { activeJob, type GramUIMessage, type ThreadId, type WorkerJob } from "@gram/contracts";
import { Logs } from "lucide-react";
import { create } from "zustand";
import { openThreadPanel } from "@/components/git-badges";
import { useNow } from "@/lib/use-now";
import { useBesideStore } from "@/orchestration/beside-store";
import { useCommandViewStore } from "./command-view-store";
import { jobDuration } from "./worker-jobs";

/** Group jobs by preceding message index, using -1 for jobs before the first loaded message. */
export function jobsByMessage(
  messages: readonly GramUIMessage[],
  jobs: readonly WorkerJob[] | undefined,
) {
  if (!jobs?.length) return undefined;
  const rows = new Map<number, WorkerJob[]>();
  for (const job of jobs) {
    const index = messages.findLastIndex((m) => (m.metadata?.createdAt ?? 0) <= job.startedAt);
    const group = rows.get(index) ?? [];
    group.push(job);
    rows.set(index, group);
  }
  return rows;
}

export const useJobRequest = create<{ threadId: ThreadId; id: string } | null>(() => null);

export function JobSummary({ job, compact = false }: { job: WorkerJob; compact?: boolean }) {
  const now = useNow(activeJob(job), undefined, 1000);
  const passed = job.state === "exited" && job.code === 0 && !job.signal;
  const state =
    job.state === "exited"
      ? passed
        ? "Passed"
        : `Failed (${job.signal ?? job.code ?? "unknown"})`
      : job.state === "running"
        ? "Running"
        : job.state === "queued"
          ? "Queued"
          : "Lost";
  return (
    <span
      className={
        compact
          ? "flex min-w-0 flex-1 flex-col gap-0.5 @sm/job:flex-row @sm/job:items-baseline @sm/job:gap-3"
          : "flex min-w-0 flex-1 flex-col gap-0.5"
      }
    >
      <span className="min-w-0 flex-1">
        <span
          className={
            compact
              ? "block truncate text-reading font-medium"
              : "text-reading font-medium wrap-anywhere"
          }
        >
          {job.label}
        </span>
        {job.command && (
          <code
            title={job.command}
            className="block truncate font-mono text-meta text-muted-foreground"
          >
            {job.command}
          </code>
        )}
      </span>
      <span className="text-meta text-muted-foreground tabular-nums">
        <span
          className={
            passed
              ? "text-success"
              : job.state === "running"
                ? "text-status-working"
                : job.state === "exited"
                  ? "text-danger-text"
                  : "text-muted-foreground"
          }
        >
          {state}
        </span>{" "}
        · {jobDuration(job, now)}
      </span>
    </span>
  );
}

export function JobCard({ threadId, job }: { threadId: ThreadId; job: WorkerJob }) {
  return (
    <button
      type="button"
      data-job-id={job.id}
      className="@container/job my-1 flex w-full items-center gap-2 rounded-md border border-edge-action bg-card px-3 py-1.5 text-left hover:bg-muted outline-none focus-visible:focus-ring-inset"
      onClick={() => {
        useCommandViewStore.getState().setShown(false);
        useBesideStore.getState().setShown(false);
        useJobRequest.setState({ threadId, id: job.id });
        openThreadPanel(threadId, "jobs");
      }}
    >
      <Logs aria-hidden className="size-icon-row shrink-0 text-muted-foreground" />
      <JobSummary job={job} compact />
    </button>
  );
}
