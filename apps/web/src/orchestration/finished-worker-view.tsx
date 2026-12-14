import type { FinishedWorkerDetail } from "@gram/contracts";

import { lazyPart } from "@/lib/lazy-part";

const body = lazyPart(() => import("./finished-worker-body"));

/**
 * A worker whose worktree was cleaned up, read-only, from what Gram kept of it: the brief it was
 * given, its PRs and last report, the files it changed and its transcript, or the archived
 * transcript alone once only the archive has it. "Ask about it" starts a message to the
 * orchestrator with the worker's context and leaves it in the composer.
 */
export function FinishedWorkerView({
  detail,
  bare = false,
}: {
  detail: FinishedWorkerDetail;
  /** In the pane, whose head already names it and says it is a record: its facts and transcript. */
  bare?: boolean;
}) {
  const mod = body.useModule(true);
  if (mod === undefined) return null;
  return <mod.FinishedWorkerBody detail={detail} bare={bare} />;
}

/** A finished worker's changed files, as its record or its PR keeps them: the pane's Changes for it. */
export function FinishedFiles({
  files,
}: {
  files: readonly {
    readonly path: string;
    readonly additions: number;
    readonly deletions: number;
  }[];
}) {
  if (files.length === 0) {
    return (
      <p className="px-4 py-6 text-center text-reading text-muted-foreground">No changes kept</p>
    );
  }
  return (
    <ul
      data-testid="finished-files-all"
      className="flex flex-col gap-0.5 px-4 py-3 font-mono text-meta"
    >
      {files.map((file) => (
        <li key={file.path} className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate" title={file.path}>
            {file.path}
          </span>
          <span className="shrink-0 text-success">+{file.additions}</span>
          <span className="shrink-0 text-destructive">−{file.deletions}</span>
        </li>
      ))}
    </ul>
  );
}
