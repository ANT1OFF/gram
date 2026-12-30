import type { ThreadId, WorkerJob } from "@gram/contracts";
import { ChevronRight } from "lucide-react";
import { useRef, useState } from "react";
import { useLayoutSync } from "@/lib/effects";
import { useFollowBottom } from "@/lib/use-follow-bottom";
import { formatClockTime } from "@/lib/time";
import { useThreadsStore } from "@/stores/threads";
import { CopyButton } from "./copy-command";
import { JobSummary, useJobRequest } from "./job-card";
import { useWholeThread } from "./use-whole-thread";
import { currentJob } from "./worker-jobs";

export function JobsPanel({ threadId }: { threadId: ThreadId }) {
  const jobs = useThreadsStore((s) => s.byId[threadId]?.thread.jobs);
  const request = useJobRequest((s) => (s?.threadId === threadId ? s : null));
  const partial = useWholeThread(threadId);
  return jobs?.length ? <WorkerJobs jobs={jobs} request={request} partial={partial} /> : null;
}

export function WorkerJobs({
  jobs,
  request,
  partial = false,
}: {
  jobs: readonly WorkerJob[];
  request: { id: string } | null;
  /** The jobs' commands and output aren't all here yet. */
  partial?: boolean;
}) {
  const [manual, setManual] = useState<{ id: string | undefined }>();
  const selected = request?.id ?? (manual ? manual.id : currentJob(jobs)?.id);
  const target = useRef<HTMLElement>(null);
  useLayoutSync(() => {
    if (!request) return;
    target.current?.focus();
    target.current?.scrollIntoView?.({ block: "nearest" });
  }, [request]);
  return (
    <div data-testid="worker-jobs" className="flex min-h-0 flex-col gap-2 overflow-y-auto p-3">
      {jobs.toReversed().map((job) => {
        const open = selected === job.id;
        return (
          <details
            key={job.id}
            open={open}
            className="group/job shrink-0 rounded-md border border-edge bg-card open:border-primary"
          >
            <summary
              ref={request?.id === job.id ? target : null}
              className="flex cursor-pointer list-none items-center gap-2 rounded-md px-3 py-2 hover:bg-muted outline-none focus-visible:focus-ring-inset"
              onClick={(event) => {
                event.preventDefault();
                if (request) useJobRequest.setState(null, true);
                setManual({ id: open ? undefined : job.id });
              }}
            >
              <ChevronRight
                aria-hidden
                className="size-icon-chip shrink-0 text-muted-foreground group-open/job:rotate-90"
              />
              <JobSummary job={job} />
            </summary>
            {open && (
              <div className="px-3 pb-3 text-meta text-muted-foreground">
                <div className="mb-2 wrap-anywhere">
                  {job.host} · Started {formatClockTime(job.startedAt)}
                </div>
                {!partial && job.command && (
                  <div className="mb-2 flex items-start gap-2">
                    <code className="min-w-0 flex-1 font-mono whitespace-pre-wrap text-foreground wrap-anywhere">
                      {job.command}
                    </code>
                    <CopyButton command={job.command} testId="job-command-copy" />
                  </div>
                )}
                {partial ? (
                  <p role="status">Loading the output…</p>
                ) : job.tail ? (
                  <JobOutput output={job.tail} />
                ) : (
                  <p>No output</p>
                )}
              </div>
            )}
          </details>
        );
      })}
    </div>
  );
}

function JobOutput({ output }: { output: string }) {
  const { ref, onScroll, behind, follow } = useFollowBottom<HTMLPreElement>(output);
  return (
    <>
      <pre
        ref={ref}
        aria-label="Job output"
        tabIndex={0}
        onScroll={onScroll}
        className="max-h-48 overflow-auto rounded-sm border border-edge bg-muted p-2 font-mono text-meta leading-relaxed whitespace-pre-wrap text-foreground outline-none focus-visible:focus-ring-inset"
      >
        {output}
      </pre>
      {behind && (
        <button
          type="button"
          className="mt-1 rounded-sm px-2 py-1 text-meta text-foreground hover:bg-muted focus-visible:focus-ring-inset"
          onClick={follow}
        >
          Jump to end
        </button>
      )}
    </>
  );
}
