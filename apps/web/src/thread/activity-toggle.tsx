import type { ThreadId } from "@gram/contracts";
import { Menu } from "@base-ui/react/menu";
import { Activity, Check } from "lucide-react";
import { use } from "react";

import { Button } from "@/components/ui/button";
import { useShortcutHint, withHint } from "@/keyboard/use-shortcut-hint";
import { cn } from "@/lib/utils";
import { ACTIVITY_DEFAULT, useActivity } from "@/stores/activity";

import { TranscriptViewContext, useActivityScope } from "./transcript-view";

/** The choice's name, wherever it is switched. */
export const SHOW_ACTIVITY = "Show activity";

/**
 * The header's switch for a transcript's activity: tool calls, reasoning and, in an orchestrator's
 * chat, its coordination, as they happen. It stands out only while it differs from what that kind
 * of thread shows by itself. Nothing where the page around the thread names its view.
 */
export function ActivityButton({
  threadId,
  inTitlebar = false,
}: {
  threadId: ThreadId;
  /** In the window's title bar, whose glyphs are a toolbar's 18 px rather than a row's 16. */
  inTitlebar?: boolean;
}) {
  const scope = useActivityScope(threadId);
  const shown = useActivity((s) => s[scope]);
  const keys = useShortcutHint("view.activity");
  const { view, chosen } = use(TranscriptViewContext);
  if (view !== undefined && chosen !== true) return null;
  return (
    <Button
      variant="ghost"
      size={inTitlebar ? "icon-sm" : "icon-xs"}
      data-testid="show-activity"
      aria-pressed={shown}
      aria-label={SHOW_ACTIVITY}
      title={withHint(shown ? "Hide activity" : SHOW_ACTIVITY, keys)}
      className={cn(
        "shrink-0 text-muted-foreground",
        shown !== ACTIVITY_DEFAULT[scope] && "bg-accent text-foreground",
      )}
      onClick={() => useActivity.getState().set(scope, !shown)}
    >
      <Activity aria-hidden />
    </Button>
  );
}

/** The same switch as a menu's checked item: the title bar's View and a pane's "…". */
export function ActivityItem({ threadId, className }: { threadId: ThreadId; className: string }) {
  const scope = useActivityScope(threadId);
  const shown = useActivity((s) => s[scope]);
  const keys = useShortcutHint("view.activity");
  return (
    <Menu.CheckboxItem
      data-testid="menu-activity"
      closeOnClick
      className={className}
      checked={shown}
      onCheckedChange={(checked) => useActivity.getState().set(scope, checked)}
    >
      <span className="flex size-icon-row shrink-0 items-center justify-center">
        <Menu.CheckboxItemIndicator>
          <Check aria-hidden className="size-icon-row" />
        </Menu.CheckboxItemIndicator>
      </span>
      {SHOW_ACTIVITY}
      {keys && (
        <span className="ml-auto pl-4 text-meta text-muted-foreground phone:hidden">{keys}</span>
      )}
    </Menu.CheckboxItem>
  );
}
