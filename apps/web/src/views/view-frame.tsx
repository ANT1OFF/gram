import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import { useShortcut } from "@/keyboard/registry";
import { useShortcutHint } from "@/keyboard/use-shortcut-hint";
import { useExternalSync } from "@/lib/effects";
import { lazyPart } from "@/lib/lazy-part";
import { Swap } from "@/motion";
import {
  setNeedsYouStepper,
  useNeedsYouList,
  useNeedsYouStep,
} from "@/orchestration/use-needs-you";
import { nextNeedsYou } from "@/sidebar/grouping";
import { useThreadsStore } from "@/stores/threads";

import { useQuietMode } from "./quiet-mode";
import { chatRoute, useViewStore } from "./view-store";
import { useViewWorkspace } from "./view-workspace";

const quietView = lazyPart(() => import("./quiet-view"));

/** Notes the last chat shown, which Chat goes back to from a page of its own. */
export function useLastChat(): void {
  const pathname = useLocation({ select: (location) => location.pathname });
  useExternalSync(() => {
    useViewStore.getState().routeChanged(pathname);
  }, [pathname]);
}

/**
 * Quiet, over the whole window: what `QuietView` shows, and a way out. The shell makes everything
 * under it inert.
 */
export function QuietLayer() {
  const quiet = useViewStore((s) => s.quiet);
  const workspace = useViewWorkspace();
  useQuietMode();
  const hint = useShortcutHint("quiet.leave");
  const screen = quietView.useModule(quiet);
  return (
    <Swap
      swapKey={quiet && screen !== undefined ? "quiet" : undefined}
      as="div"
      className="fixed inset-0 z-40 flex flex-col bg-thread"
    >
      <div
        data-testid="quiet-layer"
        className="flex h-(--titlebar-height) shrink-0 items-center justify-end px-2 [-webkit-app-region:drag]"
      >
        <Button
          variant="ghost"
          size="xs"
          className="text-muted-foreground [-webkit-app-region:no-drag]"
          onClick={() => useViewStore.getState().setQuiet(false)}
        >
          Leave Focus
          {hint && <kbd className="font-sans text-caption opacity-70 phone:hidden">{hint}</kbd>}
        </Button>
      </div>
      {screen && <screen.QuietView workspaceId={workspace?.workspace.id} />}
    </Swap>
  );
}

/**
 * The views' keys: ⌘⌥1 goes back to the last chat from a page of its own and ⌘⌥4 enters Focus,
 * chords that type nothing, so a focused composer keeps every key it types. Esc leaves Focus.
 */
export function useViewShortcuts(): void {
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  useShortcut({
    id: "view.chat",
    keys: "mod+alt+1",
    label: "Chat",
    group: "Navigation",
    run: () => {
      useViewStore.getState().setQuiet(false);
      if (!chatRoute(pathname)) void navigate({ to: useViewStore.getState().lastChat ?? "/" });
    },
  });
  useShortcut({
    id: "view.quiet",
    keys: "mod+alt+4",
    label: "Focus",
    group: "Navigation",
    run: () => useViewStore.getState().toggleQuiet(),
  });
  useShortcut({
    id: "quiet.leave",
    keys: "escape",
    label: "Leave Focus",
    group: "Navigation",
    focusScope: () => useViewStore.getState().quiet,
    run: () => useViewStore.getState().setQuiet(false),
  });
}

/**
 * ⌘⇧U and ⌘⇧Y open the Inbox's next and previous item at the turn that asked, from anywhere; with
 * nothing listed, ⌘⇧U still goes to the next thread the sidebar marks as needing you. A component
 * of its own, so the list's every change re-renders only it, never the shell that mounts it.
 */
export function NeedsYouShortcut(): null {
  const { items } = useNeedsYouList();
  const step = useNeedsYouStep(items);
  const navigate = useNavigate();
  const params = useParams({ strict: false });
  const stepOrThread = (by: 1 | -1) => {
    if (items.length > 0) return step(by);
    if (by === -1) return;
    const next = nextNeedsYou(Object.values(useThreadsStore.getState().byId), params.threadId);
    if (next) void navigate({ to: "/t/$threadId", params: { threadId: next } });
  };
  useEffect(() => setNeedsYouStepper(stepOrThread));
  useShortcut({
    id: "thread.nextNeedsYou",
    keys: "mod+shift+u",
    label: "Next that needs you, at its turn",
    group: "Navigation",
    run: () => stepOrThread(1),
  });
  useShortcut({
    id: "needsYou.previous",
    keys: "mod+shift+y",
    label: "Previous that needs you, at its turn",
    group: "Navigation",
    when: () => items.length > 0,
    run: () => stepOrThread(-1),
  });
  return null;
}
