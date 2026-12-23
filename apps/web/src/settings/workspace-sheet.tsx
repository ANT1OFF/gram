import type { WorkspaceId } from "@gram/contracts";
import { useLocation } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useId, useRef } from "react";
import { create } from "zustand";

import { returnFocusTo, useOpener } from "@/lib/use-return-focus";
import { cn } from "@/lib/utils";
import { Dialog, OverlayBackdrop, OverlayContent, PHONE_SHEET } from "@/thread/dialog-shell";

import type * as WorkspaceModal from "./workspace-modal";

let pageLoad: Promise<typeof WorkspaceModal> | undefined;

/** The dialog's content and the settings sections in it, loaded after the shell's first paint. */
export const preloadWorkspaceSheet = () => {
  pageLoad ??= import("./workspace-modal").catch((error: unknown) => {
    pageLoad = undefined;
    throw error;
  });
  return pageLoad;
};

const WorkspaceSettingsModal = lazy(() =>
  preloadWorkspaceSheet().then((page) => ({ default: page.WorkspaceSettingsModal })),
);

interface WorkspaceSheetState {
  readonly open: boolean;
  readonly workspaceId: WorkspaceId | undefined;
  readonly show: (workspaceId: WorkspaceId) => void;
  readonly close: () => void;
}

export const useWorkspaceSheet = create<WorkspaceSheetState>()((set) => ({
  open: false,
  workspaceId: undefined,
  show: (workspaceId) => set({ open: true, workspaceId }),
  close: () => set({ open: false }),
}));

/** Opens a workspace's settings in a dialog, over whatever is on screen. */
export const openWorkspaceSettings = (workspaceId: WorkspaceId) =>
  useWorkspaceSheet.getState().show(workspaceId);

export const WORKSPACE_SHEET_TEST_ID = "workspace-sheet";

/**
 * As tall as the window allows up to a size most sections fit without scrolling, and the same for
 * every section, so nothing jumps between them. A dialog opened from it dims it, as the scrim does
 * the page.
 */
const POPUP = cn(
  "fixed top-1/2 left-1/2 z-50 flex h-[min(46rem,calc(100dvh-4rem))] w-[min(60rem,calc(100vw-4rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-popover text-popover-foreground shadow-modal outline-none",
  "transition-[opacity,scale] duration-(--dur-fast) data-[ending-style]:scale-98 data-[ending-style]:opacity-0 data-[starting-style]:scale-98 data-[starting-style]:opacity-0",
  "after:pointer-events-none after:absolute after:inset-0 after:opacity-0 after:transition-opacity after:duration-(--dur-fast) after:scrim data-[nested-dialog-open]:after:opacity-100",
  PHONE_SHEET,
  "phone:translate-y-0",
);

/**
 * A workspace's settings in a dialog over the page, opened from its orchestrator so they're changed
 * where the work is: the sections of Settings → Workspaces → the workspace, one at a time, saved the
 * same way. Going anywhere else closes it.
 */
export function WorkspaceSheet() {
  const open = useWorkspaceSheet((s) => s.open);
  const workspaceId = useWorkspaceSheet((s) => s.workspaceId);
  const close = useWorkspaceSheet((s) => s.close);
  const opener = useOpener(open);
  const titleId = useId();
  const popup = useRef<HTMLDivElement>(null);
  useCloseOnNavigate(open, close);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <Dialog.Portal>
        <OverlayBackdrop />
        <Dialog.Popup
          data-testid={WORKSPACE_SHEET_TEST_ID}
          data-surface="overlay"
          aria-labelledby={titleId}
          finalFocus={returnFocusTo(opener)}
          ref={popup}
          initialFocus={popup}
          className={POPUP}
        >
          <OverlayContent>
            {workspaceId !== undefined && (
              <Suspense fallback={null}>
                <WorkspaceSettingsModal
                  key={workspaceId}
                  workspaceId={workspaceId}
                  titleId={titleId}
                  onClose={close}
                />
              </Suspense>
            )}
          </OverlayContent>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Closes a sheet when the route changes under it, such as Open board from its menu. */
export function useCloseOnNavigate(open: boolean, close: () => void) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const openedAt = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!open) {
      openedAt.current = undefined;
      return;
    }
    if (openedAt.current === undefined) openedAt.current = pathname;
    else if (openedAt.current !== pathname) close();
  }, [open, pathname, close]);
}
