import { Popover } from "@base-ui/react/popover";
import type { ThreadId } from "@gram/contracts";
import { ChevronDown, Search } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import { useExternalSync } from "@/lib/effects";

import { StatusDot } from "./status-dot";
import { rowsInOrder, type PanelRow, type StatusGroup } from "./workers-panel-model";

/** The open worker's name, which lists the others to go to. */
export function Switcher({
  trigger,
  title,
  worker,
  groups,
  word,
  onPick,
}: {
  trigger: RefObject<HTMLButtonElement | null>;
  title: string;
  worker: ThreadId;
  groups: readonly StatusGroup[];
  word: string;
  onPick: (row: PanelRow) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<ThreadId | undefined>(undefined);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  useExternalSync(() => {
    if (!open || active === undefined) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(active)}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [open, active]);
  const needle = query.trim().toLowerCase();
  const shown = groups
    .map((group) => ({
      ...group,
      rows: group.rows.filter((row) => needle === "" || row.title.toLowerCase().includes(needle)),
    }))
    .filter((group) => group.rows.length > 0);
  const rows = rowsInOrder(shown);
  const at = rows.findIndex((row) => row.threadId === active);
  const pick = (row: PanelRow | undefined) => {
    if (row === undefined) return;
    setOpen(false);
    onPick(row);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next =
        rows.length === 0
          ? -1
          : event.key === "ArrowDown"
            ? Math.min(at + 1, rows.length - 1)
            : Math.max(at - 1, 0);
      setActive(rows[next]?.threadId);
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(rows[at] ?? rows[0]);
    }
  };
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setQuery("");
          setActive(worker);
        }
      }}
    >
      <Popover.Trigger
        ref={trigger}
        data-testid="beside-title"
        aria-label={`${title}: go to another`}
        title={title}
        className="flex min-w-0 shrink items-center gap-1 rounded-sm px-1.5 py-0.5 font-heading text-body-strong text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent"
      >
        <span className="min-w-0 truncate">{title}</span>
        <ChevronDown aria-hidden className="size-icon-chip shrink-0 text-muted-foreground" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={4} className="isolate z-50">
          <Popover.Popup
            data-testid="beside-switcher"
            data-surface="overlay"
            className="flex max-h-96 w-80 flex-col overflow-hidden rounded-md border border-edge bg-popover text-popover-foreground shadow-overlay outline-none"
          >
            <div className="flex items-center gap-2 border-b border-edge px-2.5 py-2">
              <Search aria-hidden className="size-icon-chip shrink-0 text-muted-foreground" />
              <input
                autoFocus
                data-testid="beside-switcher-filter"
                role="combobox"
                aria-expanded
                aria-controls={listId}
                aria-activedescendant={active === undefined ? undefined : `${listId}-${active}`}
                aria-label={`Go to another of the ${word.toLowerCase()}`}
                placeholder="Go to…"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(undefined);
                }}
                onKeyDown={onKeyDown}
                className="min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-muted-foreground"
              />
            </div>
            <div
              ref={listRef}
              id={listId}
              role="listbox"
              className="min-h-0 flex-1 overflow-y-auto p-1"
            >
              {shown.length === 0 && (
                <p className="px-2 py-1.5 text-meta text-muted-foreground">No matches</p>
              )}
              {shown.map((group) => (
                <div key={group.id} role="group" aria-label={group.label}>
                  <div className="px-2 pt-1.5 pb-0.5 text-meta text-muted-foreground">
                    {group.label}
                  </div>
                  {group.rows.map((row) => (
                    <div
                      key={row.threadId}
                      id={`${listId}-${row.threadId}`}
                      role="option"
                      data-testid="beside-switcher-row"
                      data-thread-id={row.threadId}
                      aria-selected={row.threadId === active}
                      aria-current={row.threadId === worker || undefined}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseMove={() => setActive(row.threadId)}
                      onClick={() => pick(row)}
                      className="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-body aria-selected:row-cursor"
                    >
                      <StatusDot state={row.dot} className="shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{row.title}</span>
                      <span className="shrink-0 text-meta text-muted-foreground tabular-nums">
                        {row.age}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <p className="flex gap-3 border-t border-edge px-2.5 py-1.5 text-meta text-muted-foreground">
              <span>↑ ↓ move</span>
              <span>⏎ open</span>
              <span>Esc close</span>
            </p>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
