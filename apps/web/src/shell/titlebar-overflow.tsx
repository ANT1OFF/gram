import { Menu } from "@base-ui/react/menu";
import { Ellipsis } from "lucide-react";
import { useCallback, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useShortcutHint } from "@/keyboard/use-shortcut-hint";
import { lazyPart, useCancelOnEscape } from "@/lib/lazy-part";
import { cn } from "@/lib/utils";
import type { TitlebarFolds } from "@/shell/titlebar-fold";
import { useTitlebarThread } from "@/shell/titlebar-slot";
import { useViewWorkspace } from "@/views/view-workspace";

const FOCUS_RETURN_MS = 500;
const titlebarFold = lazyPart(() => import("./titlebar-fold"));

/**
 * The bar's one "…", before the panel toggle: keeps `<Menu.Root>` and its trigger permanently
 * mounted so clicking never races with chunk loading, and loads `titlebar-fold.tsx` (thread menu,
 * workspace actions, script runner) lazily on hover, focus, or open.
 */
export function TitlebarOverflow({
  orchestration,
  hostPage = false,
  folds,
  className,
}: {
  orchestration: boolean;
  hostPage?: boolean;
  folds?: TitlebarFolds;
  className?: string;
}) {
  const carried = useTitlebarThread();
  const workspaceId = useViewWorkspace()?.workspace.id;
  const paletteHint = useShortcutHint("palette.open");
  const [wanted, setWanted] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [opening, setOpening] = useState(0);
  const [hint, setHint] = useState(false);
  const closedAt = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const mod = titlebarFold.useModule(wanted || menuOpen);
  const cancelMenu = useCallback(() => setMenuOpen(false), []);
  useCancelOnEscape(menuOpen && mod === undefined, cancelMenu);
  if (hostPage && carried === undefined) return null;
  const returnFocus = () => {
    const active = document.activeElement;
    const unclaimed =
      active === null || active === document.body || active.closest('[role="menu"]') !== null;
    return unclaimed ? trigger.current : false;
  };
  const warm = () => setWanted(true);
  const portalScopeKey = `${carried ?? "none"}:${orchestration ? (workspaceId ?? "none") : "off"}`;
  return (
    <Menu.Root
      key={portalScopeKey}
      open={menuOpen && mod !== undefined}
      onOpenChange={(open) => {
        setMenuOpen(open);
        if (open) {
          setWanted(true);
          setOpening((n) => n + 1);
          setHint(false);
        } else closedAt.current = performance.now();
      }}
    >
      <Tooltip
        open={hint}
        onOpenChange={(open, details) => {
          if (details.reason === "escape-key") details.allowPropagation();
          if (open && details.reason === "trigger-focus") {
            if (performance.now() - closedAt.current < FOCUS_RETURN_MS) return;
          }
          setHint(open);
        }}
      >
        <TooltipTrigger
          render={
            <Menu.Trigger
              ref={trigger}
              data-testid="titlebar-overflow"
              onPointerEnter={warm}
              onFocus={warm}
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="More"
                  className={cn(
                    "text-muted-foreground data-popup-open:bg-muted data-popup-open:text-foreground",
                    className,
                  )}
                />
              }
            />
          }
        >
          <Ellipsis />
        </TooltipTrigger>
        <TooltipContent side="bottom" className="whitespace-pre-line">
          {`More\nThe thread's, the workspace's and the window's controls${paletteHint === "" ? "" : `\nEvery place and command: ${paletteHint}`}`}
        </TooltipContent>
      </Tooltip>
      {mod !== undefined && (
        <mod.TitlebarOverflowPortal
          orchestration={orchestration}
          folds={folds}
          opening={opening}
          returnFocus={returnFocus}
        />
      )}
    </Menu.Root>
  );
}
