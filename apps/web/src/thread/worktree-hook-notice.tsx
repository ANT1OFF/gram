import { hookRepositoryName, type Thread } from "@gram/contracts";
import { ChevronRight, CircleCheck, CircleMinus, CircleX } from "lucide-react";
import { PendingRing } from "@/motion";
import { cn } from "@/lib/utils";

const display = {
  running: { icon: PendingRing, label: "running", tone: "text-status-working" },
  passed: { icon: CircleCheck, label: "passed", tone: "text-success" },
  reused: { icon: CircleCheck, label: "reused", tone: "text-success" },
  failed: { icon: CircleX, label: "failed", tone: "text-destructive" },
  skipped: { icon: CircleMinus, label: "skipped", tone: "text-muted-foreground" },
};

type Hook = NonNullable<Thread["worktreeHooks"]>[number];

const repositoryName = (thread: Thread, checkout: string) =>
  hookRepositoryName([thread.checkout, ...(thread.extraCheckouts ?? [])], checkout);

const sharedSkip = (items: readonly Hook[]) => {
  const [first] = items;
  if (items.length < 2 || first?.result.status !== "skipped") return undefined;
  const reason = first.result.reason;
  if (!items.every(({ result }) => result.status === "skipped" && result.reason === reason))
    return undefined;
  const kinds = new Set(items.map(({ kind }) => kind));
  return {
    reason,
    phases: kinds.size > 1 ? "Setup and resume" : kinds.has("setup") ? "Setup" : "Resume",
    paths: [...new Set(items.flatMap(({ path }) => (path === undefined ? [] : [path])))],
  };
};

const rowClass = "flex min-h-8 items-center gap-2 px-2 text-meta";
const summaryClass = cn(
  rowClass,
  "cursor-pointer list-none rounded-md focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden",
);

export function WorktreeHookNotice({ thread }: { thread: Thread }) {
  const items = (thread.worktreeHooks ?? []).filter((hook) => hook.result.status !== "absent");
  if (items.length === 0) return null;
  const shared = sharedSkip(items);
  if (shared !== undefined) {
    const { icon: Icon, tone } = display.skipped;
    const repositories = [
      ...new Set(items.map(({ checkout }) => repositoryName(thread, checkout))),
    ];
    return (
      <aside
        aria-label="Worktree hooks"
        className="thread-column w-full shrink-0 space-y-1 px-6 py-1"
      >
        <details className="group rounded-md border border-edge bg-card">
          <summary className={summaryClass}>
            <Icon aria-hidden className={cn("size-icon-row shrink-0", tone)} />
            <span className="shrink-0">{shared.phases} skipped</span>
            <span className="min-w-0 truncate text-muted-foreground">
              {repositories.join(", ")}
            </span>
            <ChevronRight
              aria-hidden
              className="ml-auto size-icon-chip shrink-0 text-muted-foreground group-open:rotate-90"
            />
          </summary>
          <div className="space-y-1 px-2 pb-2 text-meta">
            {shared.paths.length > 0 && (
              <p className="font-mono text-muted-foreground">{shared.paths.join(", ")}</p>
            )}
            {shared.reason !== undefined && <p>{shared.reason}</p>}
          </div>
        </details>
      </aside>
    );
  }
  return (
    <aside
      aria-label="Worktree hooks"
      className="thread-column w-full shrink-0 space-y-1 px-6 py-1"
    >
      {items.map(({ checkout, generation, kind, path, result }) => {
        if (result.status === "absent") return null;
        const { icon: Icon, label, tone } = display[result.status];
        const phase = kind === "setup" ? "Setup" : "Resume";
        const repository = repositoryName(thread, checkout);
        const row = (
          <>
            <Icon aria-hidden className={cn("size-icon-row shrink-0", tone)} />
            <span className="shrink-0">
              {phase} {label}
            </span>
            <span className="min-w-0 truncate text-muted-foreground">{repository}</span>
          </>
        );
        const key = [checkout, generation, kind].join(":");
        if (result.status === "running")
          return (
            <div key={key} className={rowClass}>
              {row}
            </div>
          );
        return (
          <details key={key} className="group rounded-md border border-edge bg-card">
            <summary className={summaryClass}>
              {row}
              {result.durationMs > 0 && (
                <span className="ml-auto shrink-0 font-mono text-muted-foreground">
                  {(result.durationMs / 1000).toFixed(1)} s
                </span>
              )}
              <ChevronRight
                aria-hidden
                className={cn(
                  "size-icon-chip shrink-0 text-muted-foreground group-open:rotate-90",
                  result.durationMs <= 0 && "ml-auto",
                )}
              />
            </summary>
            <div className="space-y-1 px-2 pb-2 text-meta">
              {path !== undefined && <p className="font-mono text-muted-foreground">{path}</p>}
              {result.reason !== undefined && <p>{result.reason}</p>}
              {result.log !== "" && (
                <pre
                  aria-label={`${phase} log`}
                  className="max-h-48 overflow-auto rounded-sm bg-muted p-2 font-mono whitespace-pre-wrap [overflow-wrap:anywhere]"
                >
                  {result.log}
                </pre>
              )}
            </div>
          </details>
        );
      })}
    </aside>
  );
}
