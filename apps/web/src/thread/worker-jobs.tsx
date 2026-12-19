import { activeJob, type ThreadId, type WorkerJob } from "@gram/contracts";
import { useSame } from "@/stores/use-same";
import { useNow } from "@/lib/use-now";
import { lockLines } from "./lock-waits";
import { useThreadsStore } from "@/stores/threads";

const lastLine = (job: WorkerJob) => job.tail.trimEnd().split("\n").at(-1) ?? "";

export const currentJob = (jobs: readonly WorkerJob[]) =>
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
  return `${job.label} ${state} on ${job.host} · ${jobDuration(job, now)}`;
};

export function jobDuration(job: WorkerJob, now: number) {
  const seconds = Math.max(0, Math.floor(((job.endedAt ?? now) - job.startedAt) / 1000));
  const elapsed = seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min`;
  return job.expectedMinutes === undefined
    ? elapsed
    : `${seconds < 60 ? elapsed : Math.floor(seconds / 60)} of ~${job.expectedMinutes} min`;
}

const useLockLines = (id: ThreadId | undefined) =>
  useThreadsStore(useSame((s) => lockLines(id ? s.byId[id]?.thread : undefined, s.byId)));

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
