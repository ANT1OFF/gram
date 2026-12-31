import { effectiveCheckout, hostOf, LOCAL_HOST_ID, type ThreadId } from "@gram/contracts";
import { FolderX } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { worktreeMissing } from "@/components/worktree-missing";
import { useThreadsStore } from "@/stores/threads";

import { RestoreWorktreeActions } from "./restore-worktree";
import { useThreadDialogs } from "./thread-dialogs-store";

/**
 * Above the composer while the thread's folder is gone: its agent was stopped and a send is
 * refused, so this says why, and offers to restore a worktree or close the thread.
 */
export function FolderMissingNotice({ threadId }: { threadId: ThreadId }) {
  const summary = useThreadsStore((s) => s.byId[threadId]);
  const [goneThread, setGoneThread] = useState<ThreadId>();
  if (summary === undefined || !worktreeMissing(summary.git)) return null;
  const checkout = effectiveCheckout(summary.thread);
  const branch = summary.git?.branch ?? checkout.branch;
  const what = checkout.kind === "worktree" ? "worktree" : "folder";
  const here = hostOf(checkout) === LOCAL_HOST_ID;
  return (
    <aside
      aria-label="Folder missing"
      data-testid="folder-missing-notice"
      className="flex w-full thread-column shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-6 py-2 text-reading"
    >
      <FolderX aria-hidden className="size-icon-row shrink-0 text-warning-text" />
      <p className="min-w-0 flex-1 basis-64">
        This thread's {what} {here ? "was deleted outside Gram" : "isn't on its machine any more"},
        so its agent can't run.{" "}
        <span className="text-muted-foreground">
          {goneThread === threadId
            ? "Uncommitted work in it is lost."
            : checkout.kind === "worktree" && here
              ? `Uncommitted work in it is lost; commits on ${branch ?? "its branch"} are kept in the repository.`
              : "Anything in it that wasn't pushed is lost."}
        </span>
      </p>
      {checkout.kind === "worktree" && (
        <RestoreWorktreeActions threadId={threadId} onBranchGone={() => setGoneThread(threadId)} />
      )}
      <Button
        size="sm"
        variant="ghost"
        onClick={() => useThreadDialogs.getState().open({ kind: "close", threadId })}
      >
        Close thread…
      </Button>
    </aside>
  );
}
