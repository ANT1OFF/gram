import { activeJob, type ThreadId, type WorkerJob } from "@gram/contracts";
import { ChevronRight } from "lucide-react";
import { useRef, useState } from "react";
import { useSame } from "@/stores/use-same";
import { useNow } from "@/lib/use-now";
import { useThreadsStore } from "@/stores/threads";

const lastLine = (job: WorkerJob) => job.tail.trimEnd().split("\n").at(-1) ?? "";

const currentJob = (jobs: readonly WorkerJob[]) =>
  jobs.findLast(activeJob) ??
  jobs.reduce<WorkerJob | undefined>(
    (latest, job) =>
      !latest || (job.endedAt ?? job.startedAt) >= (latest.endedAt ?? latest.startedAt)
        ? job
        : latest,
    undefined,
  );

export const jobText = (job: WorkerJob, now: number) => {
  const state =
    job.state === "exited" ? `exited (${job.signal ?? job.code ?? "unknown"})` : job.state;
  const seconds = Math.max(0, Math.floor(((job.endedAt ?? now) - job.startedAt) / 1000));
  const elapsed = seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min`;
  const duration =
    job.expectedMinutes === undefined
      ? elapsed
      : `${seconds < 60 ? elapsed : Math.floor(seconds / 60)} of ~${job.expectedMinutes} min`;
  return `${job.label} ${state} on ${job.host} · ${duration}`;
};

const useLockLines = (id: ThreadId | undefined) =>
  useThreadsStore(
    useSame((s) => {
      const thread = id ? s.byId[id]?.thread : undefined;
      return (thread?.lockWaits ?? []).map(({ name, behind }) => {
        const other = s.byId[behind]?.thread;
        const title = other && other.workspaceId === thread?.workspaceId ? other.title : undefined;
        return name + " queued behind " + (title || "another worker");
      });
    }),
  );

export function LockWaits({ threadId }: { threadId: ThreadId }) {
  const lines = useLockLines(threadId);
  return (
    <div data-testid="worker-locks" className="shrink-0 border-b border-border px-3 py-1 text-meta">
      {lines.map((line) => (
        <div key={line} className="break-words">
          {line}
        </div>
      ))}
    </div>
  );
}

export function useBoardJob(threadId: ThreadId | undefined) {
  const waits = useLockLines(threadId);
  const jobs = useThreadsStore((s) => (threadId ? s.byId[threadId]?.thread.jobs : undefined));
  const active = jobs?.filter(activeJob) ?? [];
  const job = jobs && currentJob(jobs);
  const now = useNow(active.length > 0, undefined, 10000);
  if (waits.length > 0) {
    return {
      active: true,
      title: waits.join(" · "),
      line: job ? jobText(job, now) : "",
      tail: job?.tail ?? "",
    };
  }
  if (!job) return undefined;
  return {
    active: active.length > 0,
    title: jobText(job, now) + (active.length > 1 ? ` · +${active.length - 1} more` : ""),
    line: lastLine(job),
    tail: job.tail,
  };
}

export function BoardJob({ job }: { job: NonNullable<ReturnType<typeof useBoardJob>> }) {
  return (
    <span data-testid="board-job" className="flex min-w-0 flex-col text-meta">
      <span className="line-clamp-2 break-words font-medium tabular-nums">{job.title}</span>
      {job.line && <bdi className="truncate font-mono text-muted-foreground">{job.line}</bdi>}
    </span>
  );
}

export function WorkerJobs({ jobs }: { jobs: readonly WorkerJob[] }) {
  const anchor = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const current = currentJob(jobs);
  const now = useNow(!!current && activeJob(current), anchor, 10000);
  if (!current) return null;
  const line = lastLine(current);
  return (
    <details
      ref={anchor}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      data-testid="worker-jobs"
      className="group/jobs max-h-56 shrink-0 overflow-y-auto border-b border-border text-meta"
    >
      <summary className="flex cursor-pointer list-none items-start gap-2 px-3 py-1 text-foreground hover:bg-muted focus-ring-inset">
        <span className="flex h-lh shrink-0 items-center">
          <ChevronRight
            aria-hidden
            className="size-icon-chip text-muted-foreground group-open/jobs:rotate-90"
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block break-words font-medium tabular-nums">
            {jobText(current, now)}
          </span>
          {!open && line && (
            <bdi className="block truncate font-mono text-muted-foreground">{line}</bdi>
          )}
        </span>
        {jobs.length > 1 && (
          <span className="shrink-0 text-muted-foreground">{jobs.length} jobs</span>
        )}
      </summary>
      {open && (
        <div className="flex flex-col gap-2 px-3 pb-2 pl-8">
          {[current, ...jobs.toReversed().filter((job) => job !== current)].map((job) => (
            <div key={job.id}>
              {job !== current && (
                <div className="break-words font-medium tabular-nums">{jobText(job, now)}</div>
              )}
              <pre className="font-mono text-meta break-words whitespace-pre-wrap text-muted-foreground">
                {job.tail || "No output"}
              </pre>
            </div>
          ))}
        </div>
      )}
    </details>
  );
}
