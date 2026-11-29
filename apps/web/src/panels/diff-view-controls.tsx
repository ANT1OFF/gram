import { Menu } from "@base-ui/react/menu";
import { CheckIcon, ChevronDown, ListTree, type LucideIcon, SlidersHorizontal } from "lucide-react";
import type { ReactNode } from "react";

import { Hint } from "@/components/hint";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { DiffLayout } from "@/stores/layout";

const LAYOUTS = [
  { kind: "unified", label: "Unified" },
  { kind: "split", label: "Split" },
] as const;

const VIEW_TOGGLE =
  "flex size-7 shrink-0 items-center justify-center rounded-(--radius-sm) text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent aria-pressed:text-foreground";

const VIEW_MENU_POPUP =
  "z-50 min-w-56 origin-(--transform-origin) rounded-md border border-edge bg-popover p-1 text-popover-foreground shadow-overlay outline-none transition-[opacity,scale] duration-(--dur-fast) data-[ending-style]:scale-98 data-[ending-style]:opacity-0 data-[starting-style]:scale-98 data-[starting-style]:opacity-0";
const VIEW_MENU_ITEM =
  "flex cursor-default items-start gap-2 rounded-sm px-2 py-1.5 text-body outline-none select-none data-[highlighted]:row-cursor data-[disabled]:text-muted-foreground [&_svg]:size-icon-row [&_svg]:shrink-0";

function MenuCheck({ children }: { children: ReactNode }) {
  return <span className="flex h-lh w-4 shrink-0 items-center justify-center">{children}</span>;
}

/** The diff bar's view controls: the file tree's toggle and the View menu. */
export function DiffViewControls({
  layout,
  onLayout,
  splitFits,
  wrap,
  onWrap,
  ignoreWhitespace,
  onIgnoreWhitespace,
  tree,
}: {
  layout: DiffLayout;
  onLayout: (layout: DiffLayout) => void;
  splitFits: boolean;
  wrap: boolean;
  onWrap: () => void;
  ignoreWhitespace: boolean;
  onIgnoreWhitespace: () => void;
  tree: { open: boolean; toggle: () => void } | undefined;
}) {
  const shown = layout === "split" && splitFits ? "split" : "unified";
  const wrapFixed = shown === "split";
  return (
    <div data-testid="diff-view" className="flex shrink-0 items-center gap-1">
      {tree !== undefined && (
        <ViewToggle
          label="File tree"
          icon={ListTree}
          pressed={tree.open}
          onToggle={tree.toggle}
          testId="diff-tree-toggle"
        />
      )}
      <Menu.Root>
        <Menu.Trigger
          data-testid="diff-view-menu"
          aria-label="View options"
          title="View options"
          className={cn(
            buttonVariants({ variant: "ghost", size: "sm" }),
            "px-2 data-popup-open:bg-accent data-popup-open:text-foreground",
          )}
        >
          <SlidersHorizontal aria-hidden className="size-icon-row @[21rem]/diffbar:hidden" />
          <span className="@max-[21rem]/diffbar:hidden">View</span>
          <ChevronDown
            aria-hidden
            className="size-icon-chip text-muted-foreground @max-[21rem]/diffbar:hidden"
          />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner align="end" sideOffset={4} className="isolate z-50 outline-none">
            <Menu.Popup
              data-testid="diff-view-options"
              data-surface="overlay"
              className={VIEW_MENU_POPUP}
            >
              <Menu.RadioGroup
                aria-label="Diff layout"
                value={layout}
                onValueChange={(next: DiffLayout) => onLayout(next)}
              >
                {LAYOUTS.map((option) => (
                  <Menu.RadioItem
                    key={option.kind}
                    value={option.kind}
                    data-layout={option.kind}
                    className={VIEW_MENU_ITEM}
                  >
                    <MenuCheck>
                      <Menu.RadioItemIndicator>
                        <CheckIcon aria-hidden />
                      </Menu.RadioItemIndicator>
                    </MenuCheck>
                    <span className="flex min-w-0 flex-col">
                      {option.label}
                      {option.kind === "split" && !splitFits && (
                        <span className="text-meta text-muted-foreground">
                          Needs a wider panel; showing unified
                        </span>
                      )}
                    </span>
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
              <Menu.Separator className="mx-2 my-1 h-px bg-border" />
              <Menu.CheckboxItem
                checked={wrapFixed || wrap}
                disabled={wrapFixed}
                onCheckedChange={onWrap}
                className={VIEW_MENU_ITEM}
              >
                <MenuCheck>
                  <Menu.CheckboxItemIndicator>
                    <CheckIcon aria-hidden />
                  </Menu.CheckboxItemIndicator>
                </MenuCheck>
                <span className="flex min-w-0 flex-col">
                  Wrap lines
                  {wrapFixed && (
                    <span className="text-meta text-muted-foreground">Always on in split view</span>
                  )}
                </span>
              </Menu.CheckboxItem>
              <Menu.CheckboxItem
                checked={ignoreWhitespace}
                onCheckedChange={onIgnoreWhitespace}
                className={VIEW_MENU_ITEM}
              >
                <MenuCheck>
                  <Menu.CheckboxItemIndicator>
                    <CheckIcon aria-hidden />
                  </Menu.CheckboxItemIndicator>
                </MenuCheck>
                Hide whitespace changes
              </Menu.CheckboxItem>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
}

function ViewToggle({
  label,
  icon: Icon,
  pressed,
  onToggle,
  testId,
}: {
  label: string;
  icon: LucideIcon;
  pressed: boolean;
  onToggle: () => void;
  testId?: string;
}) {
  return (
    <Hint
      label={`${label}: ${pressed ? "on" : "off"}`}
      side="bottom"
      render={
        <button
          type="button"
          aria-label={label}
          aria-pressed={pressed}
          data-testid={testId}
          onClick={onToggle}
          className={VIEW_TOGGLE}
        />
      }
    >
      <Icon aria-hidden className="size-icon-row" />
    </Hint>
  );
}
