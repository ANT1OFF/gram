import { Menu } from "@base-ui/react/menu";
import { CheckIcon, ChevronDown, ListFilter, Search, X, type LucideIcon } from "lucide-react";
import { useRef, type KeyboardEvent } from "react";

import { Hint } from "@/components/hint";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { closePane } from "./beside-store";
import type { PersonKey } from "./work-people";
import type { SharedWork } from "./work-shared";
import { filterLabel, STATUS_GROUPS } from "./workers-panel-model";
import { useWorkersPanelStore } from "./workers-panel-store";

/** One of the orchestrator's own views, which its menu in the list's head opens in the pane. */
export interface OrchestratorView {
  readonly value: string;
  readonly label: string;
  readonly icon: LucideIcon;
}

/**
 * The views of the thread in the main view, for the menu in the list's head: the orchestrator's,
 * named so; `label` names them otherwise (a worker opened in the main view: "This thread").
 */
export interface OrchestratorViews {
  readonly views: readonly OrchestratorView[];
  readonly onPick: (value: string) => void;
  readonly label?: string | undefined;
}

/** The list's head: its name and counts, search, filter and the thread's other views. */
export function WorkersPanelHeader({
  word,
  counts,
  work,
  person,
  query,
  onQuery,
  orchestrator,
  closable,
}: {
  word: string;
  work: SharedWork | undefined;
  person: PersonKey | undefined;
  counts: { readonly live: number; readonly done: number } | undefined;
  query: string | undefined;
  onQuery: (query: string | undefined) => void;
  orchestrator: OrchestratorViews | undefined;
  closable: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const close = () => onQuery(undefined);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  return (
    <div className="flex shrink-0 flex-col gap-inset px-section pt-list">
      <div className="flex items-center gap-tight">
        <h2
          data-testid="workers-panel-title"
          className="flex min-w-0 flex-1 items-baseline gap-inset truncate text-body-strong text-foreground"
        >
          <span className="phone:sr-only">{word}</span>
          {counts !== undefined && (
            <span
              data-testid="workers-panel-counts"
              className="truncate font-normal text-muted-foreground tabular-nums"
            >
              {counts.live} open
              {counts.done > 0 && ` · ${counts.done} done`}
            </span>
          )}
        </h2>
        <Hint
          label={query === undefined ? `Search ${word.toLowerCase()}` : "Close search"}
          side="bottom"
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              data-testid="workers-panel-search-toggle"
              aria-label={query === undefined ? `Search ${word.toLowerCase()}` : "Close search"}
              aria-pressed={query !== undefined}
              className="text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
              onClick={() => (query === undefined ? onQuery("") : close())}
            />
          }
        >
          <Search />
        </Hint>
        <FilterMenu work={work} person={person} />
        {orchestrator !== undefined && orchestrator.views.length > 0 && (
          <OrchestratorMenu
            views={orchestrator.views}
            onPick={orchestrator.onPick}
            label={orchestrator.label}
          />
        )}
        {closable && (
          <Hint
            label="Close"
            side="bottom"
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                data-testid="workers-panel-close"
                aria-label="Close"
                className="text-muted-foreground"
                onClick={closePane}
              />
            }
          >
            <X />
          </Hint>
        )}
      </div>
      {query !== undefined && (
        <div className="flex h-8 items-center gap-inset rounded-xs bg-muted px-inset">
          <Search aria-hidden className="size-icon-chip shrink-0 text-muted-foreground" />
          <input
            ref={input}
            autoFocus
            data-testid="workers-panel-search"
            aria-label={`Search ${word.toLowerCase()}`}
            placeholder={`Search ${word.toLowerCase()}…`}
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={onKeyDown}
            className="min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-muted-foreground"
          />
          {query !== "" && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                onQuery("");
                input.current?.focus();
              }}
              className="flex size-5 shrink-0 items-center justify-center rounded-2xs text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring"
            >
              <X aria-hidden className="size-icon-chip" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const POPUP =
  "z-50 min-w-48 origin-(--transform-origin) rounded-md border border-edge bg-popover p-1 text-popover-foreground shadow-overlay outline-none transition-[opacity,scale] duration-(--dur-fast) data-[ending-style]:scale-98 data-[ending-style]:opacity-0 data-[starting-style]:scale-98 data-[starting-style]:opacity-0";
const ITEM =
  "flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-body outline-none select-none data-[highlighted]:row-cursor";

function OrchestratorMenu({
  views,
  onPick,
  label,
}: {
  views: readonly OrchestratorView[];
  onPick: (value: string) => void;
  label: string | undefined;
}) {
  return (
    <Menu.Root>
      <Menu.Trigger
        data-testid="workers-panel-orchestrator"
        aria-label={label === undefined ? "The orchestrator's own views" : `${label}: its views`}
        className="ml-tight flex h-7 shrink-0 items-center gap-1 rounded-xs px-1.5 text-meta text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:focus-ring data-popup-open:bg-accent data-popup-open:text-foreground"
      >
        {label ?? "Orchestrator"}
        <ChevronDown aria-hidden className="size-icon-chip" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={4} className="isolate z-50 outline-none">
          <Menu.Popup
            data-surface="overlay"
            data-testid="workers-panel-orchestrator-menu"
            className={POPUP}
          >
            {views.map((view) => (
              <Menu.Item
                key={view.value}
                data-view={view.value}
                className={ITEM}
                onClick={() => onPick(view.value)}
              >
                <view.icon aria-hidden className="size-icon-row shrink-0 text-muted-foreground" />
                {view.label}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function FilterMenu({
  work,
  person,
}: {
  work: SharedWork | undefined;
  person: PersonKey | undefined;
}) {
  const setWhose = useWorkersPanelStore((s) => s.setWhose);
  const whose = work?.people.find((each) => each.key === person)?.name;
  const shown = useWorkersPanelStore((s) => s.shown);
  const setShown = useWorkersPanelStore((s) => s.setShown);
  const showAll = useWorkersPanelStore((s) => s.showAll);
  const label = `Filter: ${filterLabel(shown)}${whose === undefined ? "" : `, ${whose}`}`;
  const filtering = shown.size > 0 || whose !== undefined;
  return (
    <Menu.Root>
      <Hint
        label={label}
        side="bottom"
        render={
          <Menu.Trigger
            data-testid="workers-panel-filter"
            data-filtering={filtering || undefined}
            aria-label={label}
            className={cn(
              "flex size-7 shrink-0 items-center justify-center rounded-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:focus-ring data-popup-open:bg-accent data-popup-open:text-foreground",
              filtering && "bg-accent text-foreground",
            )}
          />
        }
      >
        <ListFilter aria-hidden className="size-icon-row" />
      </Hint>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={4} className="isolate z-50 outline-none">
          <Menu.Popup
            data-surface="overlay"
            data-testid="workers-panel-filter-menu"
            className={POPUP}
          >
            <Menu.CheckboxItem
              checked={shown.size === 0}
              onCheckedChange={() => showAll()}
              className={ITEM}
            >
              <Check />
              All work
            </Menu.CheckboxItem>
            {STATUS_GROUPS.map((spec) => (
              <Menu.CheckboxItem
                key={spec.id}
                data-group={spec.id}
                checked={shown.has(spec.id)}
                onCheckedChange={(on) => setShown(spec.id, on)}
                className={ITEM}
              >
                <Check />
                {spec.label}
              </Menu.CheckboxItem>
            ))}
            {work !== undefined && (
              <>
                <Menu.Separator className="my-1 h-px bg-border" />
                {[{ key: undefined, name: "Everyone" }, ...work.people].map((each) => (
                  <Menu.CheckboxItem
                    key={each.key ?? "everyone"}
                    data-testid="work-person"
                    checked={person === each.key}
                    onCheckedChange={() => setWhose(each.key)}
                    className={ITEM}
                  >
                    <Check />
                    {each.name}
                  </Menu.CheckboxItem>
                ))}
              </>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function Check() {
  return (
    <span className="flex size-icon-row items-center justify-center">
      <Menu.CheckboxItemIndicator>
        <CheckIcon aria-hidden className="size-icon-chip" />
      </Menu.CheckboxItemIndicator>
    </span>
  );
}
