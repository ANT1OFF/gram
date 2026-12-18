import { ChevronDown } from "lucide-react";
import type { KeyboardEvent } from "react";

import { cn } from "@/lib/utils";
import { revealVirtualRow, virtualRowOf } from "@/lib/virtual-rows";

/**
 * The rows' grid, which a section's heading and its "N more" share: a 10 px mark column, then the
 * title, then its age, so marks centre on one column and words start on one edge.
 */
export const ROW_GRID = "grid w-full grid-cols-[0.625rem_minmax(0,1fr)_auto] gap-x-2 px-1.5";

/** A quiet line under a section's rows that acts: "12 more", "2 need you elsewhere · Open Inbox". */
export const ROW_NOTE = cn(
  ROW_GRID,
  "rounded-xs py-1 text-left text-meta text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring",
);

/**
 * A section's heading: the chevron that folds it, centred on the rows' marks, then its name where
 * their titles start and its count, quiet beside it.
 */
export function GroupHeading({
  label,
  count,
  folded,
  controls,
  onToggle,
}: {
  label: string;
  count: number;
  folded: boolean;
  /** The id of the rows it folds. */
  controls: string;
  onToggle: () => void;
}) {
  return (
    <h3>
      <button
        type="button"
        aria-expanded={!folded}
        aria-controls={controls}
        aria-label={`${label}, ${count}`}
        onClick={onToggle}
        className={cn(
          ROW_GRID,
          "h-7 items-center rounded-xs text-left text-body text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring",
        )}
      >
        <span className="flex justify-center">
          <ChevronDown
            aria-hidden
            className={cn(
              "size-icon-chip shrink-0 transition-transform duration-(--dur-fast)",
              folded && "-rotate-90",
            )}
          />
        </span>
        <span className="flex min-w-0 items-baseline gap-inset">
          <span className="truncate font-medium text-foreground">{label}</span>
          <span data-testid="workers-group-count" className="text-meta tabular-nums">
            {count}
          </span>
        </span>
      </button>
    </h3>
  );
}

const KEYED_ROWS = '[data-testid="workers-panel-row"], [data-testid="doc-row"]';

const focusPanelRow = async (list: HTMLElement, index: number) => {
  const row = await revealVirtualRow(list, index);
  row?.querySelector<HTMLElement>(KEYED_ROWS)?.focus();
};

/** Moves focus across worker and doc rows in the Workers panel, revealing virtualized rows as needed. */
export function workersPanelRowKeys(event: KeyboardEvent<HTMLElement>): void {
  const from =
    event.target instanceof Element ? event.target.closest<HTMLElement>(KEYED_ROWS) : null;
  if (from === null) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(KEYED_ROWS)].filter(
    (row) => row.closest("[hidden]") === null,
  );
  const at = rows.indexOf(from);
  const next =
    event.key === "ArrowDown"
      ? Math.min(at + 1, rows.length - 1)
      : event.key === "ArrowUp"
        ? Math.max(at - 1, 0)
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? rows.length - 1
            : undefined;
  if (next === undefined) return;
  event.preventDefault();
  const target = rows[next];
  const last = event.key === "ArrowUp" || event.key === "End";
  const origin = virtualRowOf(from);
  if (origin !== undefined && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
    const step = origin.index + (last ? -1 : 1);
    const inSame =
      target !== undefined && next !== at && virtualRowOf(target)?.list === origin.list;
    if (!inSame && step >= 0 && step < origin.count) return void focusPanelRow(origin.list, step);
  }
  const into = target === undefined ? undefined : virtualRowOf(target);
  if (
    into !== undefined &&
    (into.list !== origin?.list || event.key === "Home" || event.key === "End")
  ) {
    const index = last ? into.count - 1 : 0;
    if (index !== into.index) return void focusPanelRow(into.list, index);
  }
  target?.focus();
}

const GROUP_HEADING_HEIGHT = 28;
const GROUP_SECTION_GAP = 16;

/** Estimated vertical offset of each status group's row list, to avoid mounting offscreen groups on frame 1. */
export function groupRowMargins<Id extends string>(
  groups: readonly { readonly id: Id; readonly rows: readonly unknown[] }[],
  rowHeight: number,
  isFolded: (id: Id) => boolean,
  cap: (id: Id, count: number) => number,
): readonly number[] {
  const margins: number[] = [];
  let offset = 0;
  for (const group of groups) {
    margins.push(offset + GROUP_HEADING_HEIGHT);
    const rows = isFolded(group.id) ? 0 : cap(group.id, group.rows.length);
    offset += GROUP_HEADING_HEIGHT + rows * (rowHeight + 1) + GROUP_SECTION_GAP;
  }
  return margins;
}
