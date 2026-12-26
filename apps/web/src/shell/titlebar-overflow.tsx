import { Menu } from "@base-ui/react/menu";
import { Ellipsis } from "lucide-react";
import { useCallback, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useShortcutHint } from "@/keyboard/use-shortcut-hint";
import { lazyPart } from "@/lib/lazy-part";
import { useOverlayPart } from "@/lib/overlay-part";
import { cn } from "@/lib/utils";
import type { TitlebarFolds } from "@/shell/titlebar-fold";
import { useTitlebarThread } from "@/shell/titlebar-slot";
import { useViewWorkspace } from "@/views/view-workspace";

const FOCUS_RETURN_MS = 500;
const titlebarFold = lazyPart(() => import("./titlebar-fold"));

type TitlebarFoldModule = NonNullable<ReturnType<typeof titlebarFold.current>>;

function TitlebarOverflowMenu({
  open,
  onOpenChange,
  onWarm,
  mod,
  orchestration,
  folds,
  opening,
  className,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onWarm: () => void;
  mod: TitlebarFoldModule | undefined;
  orchestration: boolean;
  folds?: TitlebarFolds | undefined;
  opening: number;
  className?: string | undefined;
}) {
  const paletteHint = useShortcutHint("palette.open");
  const [hint, setHint] = useState(false);
  const closedAt = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const returnFocus = () => {
    const active = document.activeElement;
    const unclaimed =
      active === null || active === document.body || active.closest('[role="menu"]') !== null;
    return unclaimed ? trigger.current : false;
  };
  return (
    <Menu.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setHint(false);
        else closedAt.current = performance.now();
        onOpenChange(next);
      }}
    >
      <Tooltip
        open={hint}
        onOpenChange={(next, details) => {
          if (details.reason === "escape-key") details.allowPropagation();
          if (next && details.reason === "trigger-focus") {
            if (performance.now() - closedAt.current < FOCUS_RETURN_MS) return;
          }
          setHint(next);
        }}
      >
        <TooltipTrigger
          render={
            <Menu.Trigger
              ref={trigger}
              data-testid="titlebar-overflow"
              onPointerEnter={onWarm}
              onFocus={onWarm}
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
  const [wanted, setWanted] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [opening, setOpening] = useState(0);
  const cancelMenu = useCallback(() => setMenuOpen(false), []);
  const warmed = titlebarFold.useModule(wanted);
  const mod = useOverlayPart(titlebarFold, menuOpen, cancelMenu) ?? warmed;
  if (hostPage && carried === undefined) return null;
  const portalScopeKey = `${carried ?? "none"}:${orchestration ? (workspaceId ?? "none") : "off"}`;
  return (
    <TitlebarOverflowMenu
      key={portalScopeKey}
      open={menuOpen && mod !== undefined}
      onOpenChange={(next) => {
        setMenuOpen(next);
        if (next) {
          setWanted(true);
          setOpening((n) => n + 1);
        }
      }}
      onWarm={() => setWanted(true)}
      mod={mod}
      orchestration={orchestration}
      folds={folds}
      opening={opening}
      className={className}
    />
  );
}
