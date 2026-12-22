import type { ThreadId } from "@gram/contracts";
import { GitMerge, Layers } from "lucide-react";
import type { DragEvent, KeyboardEvent, ReactNode } from "react";

import { ContextMenuItem } from "@/components/ui/context-menu";
import { THREAD_DRAG_TYPE } from "@/shell/drag";
import { openFeatureSheet } from "@/orchestration/feature-sheet-store";
import { useThreadsStore } from "@/stores/threads";

import { branchDeleteLooksSafe, mergedPrRef } from "./merged-cleanup";
import { ThreadContextMenuItems } from "./thread-action-items";
import { useThreadDialogs } from "./thread-dialogs-store";

function openRowMenu(anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  anchor.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + rect.width / 2,
      clientY: rect.bottom,
    }),
  );
}

/** Shift+F10 or the menu key on a row: its context menu, as a right-click there. */
export const rowMenuKeys = (event: KeyboardEvent<HTMLElement>) => {
  if ((event.key === "F10" && event.shiftKey) || event.key === "ContextMenu") {
    event.preventDefault();
    openRowMenu(event.currentTarget);
  }
};

/** A row's drag, onto a grid pane, which opens the thread there. */
export const threadDragProps = (threadId: ThreadId) => ({
  draggable: true,
  onDragStart: (event: DragEvent<HTMLElement>) => {
    event.dataTransfer.setData(THREAD_DRAG_TYPE, threadId);
    event.dataTransfer.effectAllowed = "move";
  },
});

/**
 * A row's context menu: the row's own group, then the thread's verbs and More…. What the menu cap
 * test measures.
 */
export function RowMenuItems({
  threadId,
  menuItems,
}: {
  threadId: ThreadId;
  menuItems?: ReactNode;
}) {
  return (
    <>
      {menuItems}
      <ThreadContextMenuItems threadId={threadId} separated={menuItems !== undefined} />
    </>
  );
}

/**
 * A worker row's own group, before its thread verbs: Clean up once its PR merged. Its board and
 * orchestrator are a click away in More….
 */
export function WorkerMenuItems({
  threadId,
  cleanable,
}: {
  threadId: ThreadId;
  cleanable: boolean;
}) {
  return (
    <>
      {cleanable && (
        <ContextMenuItem
          onClick={() =>
            useThreadDialogs.getState().open({
              kind: "close",
              threadId,
              preset: {
                removeWorktree: true,
                deleteBranch: branchDeleteLooksSafe(useThreadsStore.getState().byId[threadId]?.git),
              },
            })
          }
        >
          <GitMerge aria-hidden className="size-icon-row" />
          Clean up worktree…
        </ContextMenuItem>
      )}
    </>
  );
}

/** A worker's whole row menu: its feature first, whose sheet has the plan and the other workers. */
export function WorkerRowMenuItems({ threadId }: { threadId: ThreadId }) {
  const summary = useThreadsStore((s) => s.byId[threadId]);
  const workspaceId = summary?.thread.workspaceId;
  const feature = summary?.thread.spawnedBy?.feature;
  const cleanable =
    summary !== undefined &&
    summary.thread.checkout.kind === "worktree" &&
    mergedPrRef(summary) !== undefined;
  return (
    <RowMenuItems
      threadId={threadId}
      menuItems={
        cleanable || (feature !== undefined && workspaceId != null) ? (
          <>
            {feature !== undefined && workspaceId != null && (
              <ContextMenuItem onClick={() => openFeatureSheet(workspaceId, feature)}>
                <Layers aria-hidden className="size-icon-row" />
                Open {feature}
              </ContextMenuItem>
            )}
            <WorkerMenuItems threadId={threadId} cleanable={cleanable} />
          </>
        ) : undefined
      }
    />
  );
}
