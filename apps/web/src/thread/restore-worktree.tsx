import type { RestoreWorktreeResult, ThreadId } from "@gram/contracts";
import { useState } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { Button } from "@/components/ui/button";
import { useThreadsStore } from "@/stores/threads";

const SOURCE_TEXT: Record<Extract<RestoreWorktreeResult, { _tag: "restored" }>["source"], string> =
  {
    local: "its local branch",
    origin: "origin's copy of the branch",
    pr: "its pull request's head",
  };

const restoredText = (result: Extract<RestoreWorktreeResult, { _tag: "restored" }>) =>
  result.afresh === true
    ? `Started ${result.branch} again from the default branch. None of the earlier commits or uncommitted changes are in it.`
    : `Restored ${result.branch} from ${SOURCE_TEXT[result.source]}. Work that wasn't committed couldn't be recovered.`;

const branchGoneText = (result: Extract<RestoreWorktreeResult, { _tag: "branchGone" }>) =>
  `${result.branch} is gone from the repository and from origin${
    result.pr === undefined
      ? ", and there is no pull request to recreate it from."
      : `. It can be recreated from #${result.pr.number}'s head.`
  } If you start again from the default branch, none of the earlier work will be there: not its commits, and not its uncommitted changes.`;

/**
 * "Restore worktree" for a thread whose worktree was deleted outside Gram, and, when its
 * branch is gone everywhere, the offers to recreate it from its PR's head, or to start again from
 * the default branch without the earlier work.
 */
export function RestoreWorktreeActions({
  threadId,
  onBranchGone,
}: {
  threadId: ThreadId;
  onBranchGone?: () => void;
}) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [gone, setGone] = useState<Extract<RestoreWorktreeResult, { _tag: "branchGone" }>>();
  const [error, setError] = useState<string>();

  const restore = async (from?: "pr" | "default") => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.restoreWorktree(threadId, from);
      if (result._tag === "branchGone") {
        setGone(result);
        onBranchGone?.();
      } else {
        setGone(undefined);
        useThreadsStore
          .getState()
          .applyEvent({ type: "notify", kind: "done", title: restoredText(result), threadId });
      }
    } catch (e) {
      setError(`Couldn't restore the worktree: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {gone === undefined ? (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void restore()}>
          Restore worktree
        </Button>
      ) : (
        <>
          {gone.pr !== undefined && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void restore("pr")}>
              Recreate from #{gone.pr.number}
            </Button>
          )}
          <Button
            size="sm"
            variant={gone.pr === undefined ? "outline" : "ghost"}
            disabled={busy}
            onClick={() => void restore("default")}
          >
            Start again from the default branch
          </Button>
        </>
      )}
      {(gone !== undefined || error !== undefined) && (
        <p data-testid="restore-worktree-problem" className="basis-full text-meta text-danger-text">
          {error ?? branchGoneText(gone!)}
        </p>
      )}
    </>
  );
}
