import type {
  OrchestratorLedger,
  Thread,
  ThreadId,
  ThreadSummary,
  WorkspaceId,
  WorkspaceState,
} from "@gram/contracts";
import { useParams } from "@tanstack/react-router";
import {
  ChevronDown,
  ChevronsLeft,
  FoldHorizontal,
  PanelLeft,
  PanelLeftClose,
  X,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useShallow } from "zustand/react/shallow";

import { Hint } from "@/components/hint";
import { Button } from "@/components/ui/button";
import { useWindowLights } from "@/desktop/window-lights";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { EmbedAccount, EmbedNavigation, EmbedSidebarHeader, EmbedSwitcher } from "@/embed/slots";
import { useScrollFade } from "@/embed/scroll-fade";
import { useEmbedShell, useRoomySidebar, useThreadsListed } from "@/embed/store";
import { useShortcutHint, withHint } from "@/keyboard/use-shortcut-hint";
import { formatRelative, formatStamp } from "@/lib/time";
import { useNow } from "@/lib/use-now";
import { EXPLAIN } from "@/lib/explain";
import { cn } from "@/lib/utils";
import { revealVirtualRow, virtualRowOf, VirtualRows } from "@/lib/virtual-rows";
import { focusLost } from "@/lib/use-return-focus";
import { focusSidebar, overviewStops } from "@/shell/focus-regions";
import { useOpenThread } from "@/shell/thread-switcher";
import { UpdatePill } from "@/updates/update-pill";
import { useSwitchWorkspace } from "@/shell/workspace-switcher";
import { OrderHeld, useHeldOrder, useOrderHold } from "@/sidebar/order-hold";
import { settledRow, threadStatusOf } from "@/sidebar/status";
import { useLayoutStore, type ShellFit } from "@/stores/layout";
import { useHasThreads } from "@/stores/thread-selectors";
import { useRouteThreadId } from "@/shell/route-params";
import { useThreadsStore } from "@/stores/threads";
import { RowMenuItems, rowMenuKeys, threadDragProps } from "@/thread/row-menu";
import { threadDisplayTitle } from "@/thread/thread-title";
import {
  focusInOverview,
  inOverview,
  OVERVIEW_ROOT,
  toggleOverviewSidebar,
} from "@/views/shell-layout";
import { parkedSoloThreads, snoozedSoloThreads, soloThreads } from "@/views/solo-threads";
import { useSettleRule } from "@/views/use-settle-rule";
import { useViewSolo, useViewWorkspace } from "@/views/view-workspace";
import { useBeforeSetup } from "@/welcome/welcome-state";

import { threadNeed } from "./needs-you-items";
import { useDerivedAsks } from "./needs-you-store";
import { askKeysByThread } from "./ask-model";
import { NeedsYouEntry } from "./needs-you-entry";
import { WorkspaceMenuItems } from "./workspace-menu-items";
import { HostedWorkspaceRows, useHostedRows } from "./hosted-workspace-rows";
import { NewEntryMenu } from "./new-entry-menu";
import { OverviewEmptyHint } from "./overview-empty-hint";
import { useWorkspaceAsks } from "./ask-stack";
import {
  OverviewDone,
  OverviewFoot,
  OverviewHistory,
  OverviewPullRequests,
  OverviewSearch,
  RoomyFoot,
  useOverviewDone,
  useOverviewPrRows,
} from "./overview-extras";
import { ledgerSlotsText } from "./overview-extras-model";
import {
  orchestratorHover,
  stateWord,
  orchestratorLine,
  overviewState,
  soloDisplay,
  stateWordShown,
  type OverviewState,
} from "./overview-model";
import {
  CURRENT_ROW,
  ROW,
  ROW_STATUS,
  ROW_TRAIL,
  ROW_TITLE,
  RowMenu,
  Section,
  SECTION_CHEVRON,
  SECTION_TITLE,
  SETTLED,
  STOP,
} from "./overview-section";
import { threadHost } from "@/thread/machine-mark";
import { MachineMarker, useMachineMark } from "@/thread/machine-marker";
import { useNeedsYouCounts } from "./use-needs-you";
import { useWorkerTally, useWorkspaceStatuses } from "./use-workspace-statuses";
import { accentStyle, useWorkspaceAccent } from "./workspace-accent";
import { useWorkspaces } from "./use-orchestration";
import { useOrchestratorWaiting } from "./use-waiting-on";
import { DOT, TALL_DOT, TWO_LINE_ROW, UNREAD_TITLE, WORKER_ROW, WORKER_TRAIL } from "./worker-row";
import { WaitingLine } from "./waiting-line";

/** ⌘/Ctrl-click: beside the chat rather than in its own view. */

export const overviewKeys = (event: KeyboardEvent<HTMLElement>) => {
  if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const stops = overviewStops(event.currentTarget);
  const active = document.activeElement;
  let from = stops.findIndex((stop) => stop === active);
  if (from === -1 && active !== null && event.currentTarget.contains(active)) {
    from = stops.findLastIndex(
      (stop) => (stop.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    );
    if (from !== -1 && event.key === "ArrowUp") from += 1;
  }
  if (from === -1) return;
  const to =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? stops.length - 1
        : Math.max(0, Math.min(stops.length - 1, from + (event.key === "ArrowUp" ? -1 : 1)));
  event.preventDefault();
  const target = stops[to];
  const last = event.key === "ArrowUp" || event.key === "End";
  const origin = stops[from];
  const at = origin === undefined ? undefined : virtualRowOf(origin);
  if (at !== undefined && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
    const next = at.index + (last ? -1 : 1);
    const inRow = target !== undefined && to !== from && at.row.contains(target);
    if (!inRow && next >= 0 && next < at.count) return void focusVirtualRow(at.list, next, last);
  }
  const into = target === undefined ? undefined : virtualRowOf(target);
  if (into !== undefined && (into.list !== at?.list || event.key === "End")) {
    const index = last ? into.count - 1 : 0;
    if (index !== into.index) return void focusVirtualRow(into.list, index, last);
  }
  target?.focus();
};

const focusVirtualRow = async (list: HTMLElement, index: number, last: boolean) => {
  const row = await revealVirtualRow(list, index);
  const stops = row === null ? [] : overviewStops(row);
  (last ? stops.at(-1) : stops[0])?.focus();
};

/**
 * Where the thread in view lists in the overview, for `useRevealViewed`: "solo" for a solo thread,
 * its workspace's id for a worker, and nothing for an orchestrator (its line is the workspace's own,
 * always shown) or a thread not loaded yet.
 */
export const viewedSection = (
  thread: Pick<Partial<Thread>, "workspaceId" | "spawnedBy"> | undefined,
): "solo" | WorkspaceId | undefined => {
  if (thread === undefined) return undefined;
  if (thread.workspaceId === undefined) return "solo";
  return thread.spawnedBy === undefined ? undefined : thread.workspaceId;
};

function useRevealViewed() {
  const viewed = useRouteThreadId();
  const section = useThreadsStore((s) =>
    viewedSection(viewed === undefined ? undefined : s.byId[viewed]?.thread),
  );
  const revealed = useRef(viewed);
  useEffect(() => {
    if (viewed === undefined || section === undefined || revealed.current === viewed) return;
    revealed.current = viewed;
    if (section === "solo") useLayoutStore.getState().unfoldOverviewSection("solo");
  }, [viewed, section]);
}

/**
 * The Orchestrator layout's left column: what needs you, the orchestrators and the solo threads. On
 * a phone it is the drawer's content: Search and New task at its top, no sidebar toggles, and no
 * usage at its foot (the header's More has it).
 */
export function OverviewSidebar({
  phone = false,
  onPin,
  onClose,
}: {
  phone?: boolean;
  /**
   * Shown over the page from the hosted compact strip: its header's one toggle keeps it open
   * (`onPin`) in place of Hide and Compact.
   */
  onPin?: () => void;
  /** Shown over the page from the navigation dock: its header's one toggle closes it. */
  onClose?: () => void;
}) {
  const hideHint = useShortcutHint("sidebar.toggle");
  useRevealViewed();
  const hidden = useLayoutStore((s) => s.overviewHidden);
  const threadsListed = useThreadsListed();
  const hasHeader = useEmbedShell((s) => s.sidebar.header !== undefined);
  const beforeSetup = useBeforeSetup();
  const roomyLook = useRoomySidebar();
  const roomy = roomyLook && !phone;
  const scroller = useScrollFade(roomyLook);
  const hold = useOrderHold();
  const underLights = useWindowLights((s) => s.inset > 0) && !phone;
  const roomyControls = roomy && (
    <>
      {onClose !== undefined && <CloseOver onClose={onClose} />}
      {onPin !== undefined && (
        <Hint
          label="Keep sidebar open"
          side="bottom"
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Keep sidebar open"
              data-testid="overview-pin"
              className="text-muted-foreground [:where(&)_svg]:text-sidebar-icon"
              onClick={onPin}
            />
          }
        >
          <PanelLeft />
        </Hint>
      )}
      {onPin === undefined && onClose === undefined && (
        <Hint
          label={withHint("Collapse sidebar to a strip", hideHint)}
          side="bottom"
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Collapse sidebar"
              data-testid="overview-compact"
              className="text-muted-foreground [:where(&)_svg]:text-sidebar-icon"
              onClick={() => switchOverview("compact")}
            />
          }
        >
          <ChevronsLeft />
        </Hint>
      )}
      <UpdatePill size="xs" />
      <NewEntryMenu />
    </>
  );
  return (
    <aside
      aria-label="Overview"
      data-testid="overview-sidebar"
      data-surface="chrome"
      {...{ [OVERVIEW_ROOT]: "open" }}
      data-overlay={onPin === undefined && onClose === undefined ? undefined : ""}
      data-look={roomy ? "roomy" : undefined}
      className={cn(
        "flex min-h-0 flex-1 flex-col border-r border-sidebar-divider bg-sidebar text-sidebar-foreground",
        !phone &&
          onPin === undefined &&
          onClose === undefined &&
          "m-(--sidebar-inset) rounded-(--sidebar-radius) border-y-(length:--sidebar-edge) border-l-(length:--sidebar-edge)",
      )}
    >
      {roomy ? (
        <>
          {underLights && (
            <div
              data-testid="overview-lights-row"
              className="flex h-(--titlebar-height) shrink-0 items-center gap-1 px-inset [-webkit-app-region:drag] [&_button]:[-webkit-app-region:no-drag]"
            >
              <span className="flex-1" />
              {roomyControls}
            </div>
          )}
          {(hasHeader || !underLights) && (
            <div
              className={cn(
                "flex min-h-(--titlebar-height) shrink-0 items-center gap-1 px-inset pb-1.5",
                !underLights && "pt-2.5",
              )}
            >
              <EmbedSidebarHeader />
              {!hasHeader && <span className="flex-1" />}
              {!underLights && roomyControls}
            </div>
          )}
        </>
      ) : phone ? (
        <div className="flex shrink-0 items-center gap-2 px-3 pt-3 pb-2">
          <OverviewSearch phone />
          <NewEntryMenu />
        </div>
      ) : (
        <>
          <div className="@container/overview-head flex min-h-(--titlebar-height) shrink-0 flex-wrap content-start items-center gap-1 px-2 py-1.5 pl-[max(--spacing(2),var(--window-lights-inset))] [-webkit-app-region:drag]">
            {onClose !== undefined ? (
              <CloseOver onClose={onClose} />
            ) : onPin !== undefined ? (
              <Hint
                label="Keep sidebar open"
                side="bottom"
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Keep sidebar open"
                    data-testid="overview-pin"
                    className="text-muted-foreground [:where(&)_svg]:text-sidebar-icon [-webkit-app-region:no-drag]"
                    onClick={onPin}
                  />
                }
              >
                <PanelLeft />
              </Hint>
            ) : (
              <>
                <Hint
                  label={withHint("Hide sidebar", hideHint)}
                  side="bottom"
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Hide sidebar"
                      data-testid="overview-hide"
                      className="text-muted-foreground [:where(&)_svg]:text-sidebar-icon [-webkit-app-region:no-drag]"
                      onClick={toggleOverviewSidebar}
                    />
                  }
                >
                  <PanelLeftClose />
                </Hint>
                <Hint
                  label="Compact sidebar: a strip that opens on hover"
                  side="bottom"
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Compact sidebar"
                      data-testid="overview-compact"
                      className="text-muted-foreground [:where(&)_svg]:text-sidebar-icon [-webkit-app-region:no-drag]"
                      onClick={() => switchOverview("compact")}
                    />
                  }
                >
                  <FoldHorizontal />
                </Hint>
              </>
            )}
            <UpdatePill size="xs" />
            <NewEntryMenu />
          </div>
        </>
      )}
      {!roomy && (
        <EmbedSidebarHeader className={cn("flex-none px-inset pb-tight", roomyLook && "pt-1")} />
      )}
      <EmbedSwitcher placement="sidebar" className="px-inset pb-tight" />
      {roomy && (
        <div className="shrink-0 px-inset pb-tight">
          <OverviewSearch roomy />
        </div>
      )}
      <div
        ref={scroller}
        onKeyDown={overviewKeys}
        {...hold.handlers}
        className={cn(
          "flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-inset pt-tight pb-list text-body",
          roomyLook
            ? "gap-0 [scrollbar-width:thin] [mask-image:linear-gradient(to_bottom,transparent,black_var(--fade-top,0px),black_calc(100%-var(--fade-bottom,0px)),transparent)]"
            : "gap-list",
        )}
      >
        <div className="flex flex-col gap-tight">
          <NeedsYou />
          {!phone && !roomy && <OverviewSearch />}
        </div>
        <EmbedNavigation placement="main" />
        {threadsListed && (
          <OrderHeld value={hold.store}>
            <Orchestrators />
          </OrderHeld>
        )}
      </div>
      {!roomyLook && <EmbedNavigation />}
      {roomyLook ? (
        <>
          {!phone && !beforeSetup && !hidden.includes("usage") && <OverviewFoot />}
          <RoomyFoot showHistory={!hidden.includes("doneToday")} />
        </>
      ) : (
        <>
          <EmbedAccount className="border-t border-border px-inset py-tight" />
          <OverviewHistory showHistory={!hidden.includes("doneToday")} />
          {!phone && !beforeSetup && !hidden.includes("usage") && <OverviewFoot />}
        </>
      )}
    </aside>
  );
}

/**
 * Picks the overview open or compact, from the button the other one has. The focus, on that button,
 * goes to the one the new form has in its place, so it isn't lost with the old form.
 */
export const switchOverview = (mode: "open" | "compact") => {
  const from = focusInOverview();
  useLayoutStore.getState().setOverviewSidebar(mode);
  if (!from) return;
  requestAnimationFrame(() =>
    document
      .querySelector<HTMLElement>(
        mode === "compact" ? '[data-testid="overview-hide"]' : '[data-testid="overview-compact"]',
      )
      ?.focus(),
  );
};

/**
 * Automatic, a window crossing `OVERVIEW_OPEN_FROM` swaps the open overview for the rail or back,
 * and the focus in one would drop to the page with it. Lost that way, it goes to the other's
 * current row or tile instead, as a switch by its buttons hands it on. Only focus that was in the
 * overview moves, and only when nothing else has it.
 */
export function useCarryOverviewFocus(sidebar: ShellFit["sidebar"]): void {
  const inside = useRef(false);
  const was = useRef(sidebar);
  useEffect(() => {
    const note = () => {
      inside.current = focusInOverview();
    };
    const press = (event: PointerEvent) => {
      inside.current = event.target instanceof Element && inOverview(event.target);
    };
    document.addEventListener("focusin", note);
    document.addEventListener("pointerdown", press, true);
    return () => {
      document.removeEventListener("focusin", note);
      document.removeEventListener("pointerdown", press, true);
    };
  }, []);
  useEffect(() => {
    const before = was.current;
    was.current = sidebar;
    const swapped =
      (before === "full" && sidebar === "compact") || (before === "compact" && sidebar === "full");
    if (!swapped || !inside.current || !focusLost()) return;
    if (useLayoutStore.getState().overviewSidebar !== undefined) return;
    void focusSidebar();
  }, [sidebar]);
}

function NeedsYou() {
  if (useBeforeSetup()) return null;
  return <NeedsYouEntry variant="row" {...{ [STOP]: "" }} data-testid="overview-needs-you" />;
}

function Orchestrators() {
  const workspaces = useWorkspaces();
  const solo = useViewSolo();
  const viewed = useViewWorkspace();
  const current = solo ? undefined : viewed;
  const asks = useWorkspaceAsks();
  const { statuses, ledgers } = useWorkspaceStatuses();
  const { byWorkspace } = useNeedsYouCounts();
  const asking = useMemo(
    () => new Map(asks.map((each) => [each.workspaceId as string, askingOf(each.asks)] as const)),
    [asks],
  );
  const hidden = useLayoutStore((s) => s.overviewHidden);
  const anyThread = useHasThreads();
  const hosted = useHostedRows();
  const count = workspaces.length + hosted.length;
  return (
    <>
      {count > 0 && (
        <Section id="orchestrators" title="Orchestrators" count={count}>
          {workspaces.map((state) => {
            const id = state.workspace.id;
            return (
              <WorkspaceRow
                key={id}
                state={state}
                here={id === current?.workspace.id}
                asks={byWorkspace.get(id) ?? 0}
                asking={asking.get(id) ?? NO_ASKING}
                word={overviewState(statuses.get(id), state.paused !== undefined)}
                ledger={ledgers.get(id)}
              />
            );
          })}
          <HostedWorkspaceRows rows={hosted} />
        </Section>
      )}
      <OverviewEmptyHint />
      {!hidden.includes("solo") && <SoloThreads />}
      <AtRest
        prs={(workspaces.length > 0 || anyThread) && !hidden.includes("pullRequests")}
        done={!hidden.includes("doneToday")}
      />
    </>
  );
}

const AtRest = memo(function AtRest({ prs, done }: { prs: boolean; done: boolean }) {
  const prRows = useOverviewPrRows();
  const finished = useOverviewDone();
  const prCount = prs ? prRows.length : 0;
  const doneCount = done ? finished.rows.length : 0;
  const count = prCount + doneCount;
  if (count === 0) return null;
  return (
    <Section
      id="rest"
      title="At rest"
      count={count}
      hint="Pull requests and finished chats: nothing here needs you."
    >
      {prCount > 0 && <OverviewPullRequests rows={prRows} />}
      {doneCount > 0 && <OverviewDone rows={finished.rows} now={finished.now} />}
    </Section>
  );
});

const NO_ASKING: ReadonlySet<ThreadId> = new Set();

/** The workers a workspace's asks wait on. */
export const askingOf = (asks: Parameters<typeof askKeysByThread>[0]): ReadonlySet<ThreadId> =>
  new Set(askKeysByThread(asks).keys());

const WorkspaceRow = memo(function WorkspaceRow({
  state,
  here,
  asks,
  asking,
  word,
  ledger,
}: {
  state: WorkspaceState;
  here: boolean;
  asks: number;
  asking: ReadonlySet<ThreadId>;
  word: OverviewState;
  ledger: OrchestratorLedger | undefined;
}) {
  const switchTo = useSwitchWorkspace();
  const id = state.workspace.id;
  const { live, working } = useWorkerTally(id, ledger, asking);
  const orchestratorWaiting = useOrchestratorWaiting(ledger);
  const waiting = stateWordShown(word) ? undefined : orchestratorWaiting;
  const summary = orchestratorHover(word, { live, working, asks }, ledgerSlotsText(ledger));
  const hover = waiting === undefined ? summary : `${summary}\nOrchestrator: ${waiting.hint}`;
  const line = orchestratorLine(word, { working, asks });
  const name = state.workspace.name;
  const accent = useWorkspaceAccent(id);
  return (
    <div
      data-testid="overview-workspace"
      data-workspace-id={id}
      data-current={here || undefined}
      data-asks={asks}
      className="flex flex-col"
    >
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <div
              className={cn(
                "flex min-w-0 items-center gap-0.5 rounded-(--radius-sm)",
                here && "bg-sidebar-row-active",
                accent !== undefined && "gram-accent-row",
              )}
              data-accent={accent}
              style={accentStyle(accent)}
            />
          }
        >
          <button
            type="button"
            {...{ [STOP]: "" }}
            data-testid="overview-workspace-row"
            data-live={live}
            data-working={working}
            aria-current={here || undefined}
            aria-keyshortcuts="Shift+F10"
            aria-label={`${name}, ${summary}${waiting === undefined ? "" : `, ${waiting.label}`}`}
            title={hover}
            onClick={() => switchTo(state.workspace)}
            onKeyDown={rowMenuKeys}
            className={cn(ROW, "min-w-0 flex-1")}
          >
            <span
              aria-hidden
              data-testid="overview-workspace-dot"
              data-working={line.pulse || undefined}
              className={cn(DOT, "rounded-full", line.dot, line.pulse && "gram-working")}
            />
            <span className="truncate font-medium">{name}</span>
            <span className={ROW_TRAIL}>
              {waiting !== undefined ? (
                <WaitingLine waiting={waiting} testId="overview-orchestrator-waiting" />
              ) : stateWordShown(word) ? (
                <span data-testid="overview-workspace-state" className="truncate capitalize">
                  {stateWord(word)}
                </span>
              ) : null}
              {asks > 0 && (
                <span
                  data-testid="overview-workspace-asks"
                  className="min-w-4.5 shrink-0 rounded-full border border-sidebar-block-border px-1.5 text-center text-caption leading-4 font-semibold text-status-needs tabular-nums"
                >
                  {asks}
                </span>
              )}
            </span>
          </button>
        </ContextMenuTrigger>
        <ContextMenuContent data-testid="overview-workspace-menu">
          <WorkspaceMenuItems state={state} />
        </ContextMenuContent>
      </ContextMenu>
    </div>
  );
});

const SOLO_ROW = 36;
const SOLO_GAP = 1;

const soloKey = (summary: ThreadSummary) => summary.thread.id;
const idKey = (id: ThreadId) => id;

const soloAlarm = (display: { tone: string }) =>
  display.tone === "text-status-needs" || display.tone === "text-destructive";

type SoloSummary = Pick<
  ThreadSummary,
  "thread" | "status" | "activity" | "background" | "terminalProcesses" | "compaction" | "queue"
>;

const SoloRowById = memo(function SoloRowById({ threadId }: { threadId: ThreadId }) {
  const summary = useThreadsStore(
    useShallow((s): SoloSummary | undefined => {
      const cur = s.byId[threadId];
      if (cur === undefined) return undefined;
      return {
        thread: cur.thread,
        status: cur.status,
        queue: cur.queue,
        ...(cur.activity === undefined ? {} : { activity: cur.activity }),
        ...(cur.background === undefined ? {} : { background: cur.background }),
        ...(cur.terminalProcesses === undefined
          ? {}
          : { terminalProcesses: cur.terminalProcesses }),
        ...(cur.compaction === undefined ? {} : { compaction: cur.compaction }),
      };
    }),
  );
  return summary === undefined ? null : <SoloRow summary={summary} />;
});

const SoloThreads = memo(function SoloThreads() {
  const workspaces = useWorkspaces();
  const ids = useMemo(
    () => new Set(workspaces.map((state) => state.workspace.id as string)),
    [workspaces],
  );
  const settle = useSettleRule();
  const solo = useThreadsStore(
    useShallow((s) => soloThreads(Object.values(s.byId), ids, settle).map(soloKey)),
  );
  const parked = useThreadsStore(
    useShallow((s) => parkedSoloThreads(Object.values(s.byId), ids).map(soloKey)),
  );
  const snoozed = useThreadsStore(
    useShallow((s) => snoozedSoloThreads(Object.values(s.byId), ids).map(soloKey)),
  );
  const viewed = useParams({ strict: false }).threadId;
  if (solo.length + parked.length + snoozed.length === 0) return null;
  return (
    <Section id="solo" title="Solo threads" count={solo.length} hint={EXPLAIN.solo} term="solo">
      {solo.length > 0 && <SoloList threadIds={solo} viewed={viewed} />}
      {snoozed.length > 0 && <FoldedThreads kind="snoozed" threadIds={snoozed} viewed={viewed} />}
      {parked.length > 0 && <FoldedThreads kind="parked" threadIds={parked} viewed={viewed} />}
    </Section>
  );
});

function SoloList({
  threadIds: listed,
  viewed,
}: {
  threadIds: readonly ThreadId[];
  viewed: string | undefined;
}) {
  const threadIds = useHeldOrder(listed, idKey);
  const groups = useDerivedAsks((s) => s.needsYou.groups);
  const twoLine = useThreadsStore(
    useShallow((s) =>
      threadIds.filter((id) => {
        const summary = s.byId[id];
        return (
          summary !== undefined &&
          soloAlarm(
            soloDisplay(threadStatusOf(summary, s.statusDetail[id]), threadNeed(groups, id)),
          )
        );
      }),
    ),
  );
  const tall = new Set(twoLine);
  return (
    <VirtualRows
      items={threadIds}
      rowKey={idKey}
      sizeClass={(id) => (tall.has(id) ? "two-line" : "one-line")}
      estimate={SOLO_ROW}
      gap={SOLO_GAP}
      current={threadIds.findIndex((id) => id === viewed)}
    >
      {(id) => <SoloRowById threadId={id} />}
    </VirtualRows>
  );
}

const FOLDED = {
  parked: { label: "Archived", hint: undefined as string | undefined },
  snoozed: {
    label: "Snoozed",
    hint: "Each comes back unread at its time, or sooner if it needs you." as string | undefined,
  },
} as const;

function FoldedThreads({
  kind,
  threadIds,
  viewed,
}: {
  kind: keyof typeof FOLDED;
  threadIds: readonly ThreadId[];
  viewed: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const rows = `overview-${kind}-rows`;
  const { label, hint } = FOLDED[kind];
  return (
    <div data-testid={`overview-${kind}`} className="flex flex-col gap-px">
      <button
        type="button"
        {...{ [STOP]: "" }}
        aria-expanded={open}
        aria-controls={rows}
        aria-label={`${label}, ${threadIds.length}`}
        title={
          hint === undefined
            ? `${label}, ${threadIds.length}`
            : `${label}, ${threadIds.length}. ${hint}`
        }
        onClick={() => setOpen(!open)}
        className={SECTION_TITLE}
      >
        <ChevronDown aria-hidden className={cn(SECTION_CHEVRON, !open && "-rotate-90")} />
        <span className="min-w-0 truncate">{label}</span>
        <span className="tabular-nums">{threadIds.length}</span>
      </button>
      <div id={rows} hidden={!open} className="flex flex-col gap-px">
        <SoloList threadIds={threadIds} viewed={viewed} />
      </div>
    </div>
  );
}

/**
 * A thread outside any workspace. At work its dot pulses and its last activity goes to its hover; a
 * day at rest, or `settled`, it fades until hovered.
 */
export function SoloRow({ summary, settled = false }: { summary: SoloSummary; settled?: boolean }) {
  const openThread = useOpenThread();
  const viewed = useParams({
    strict: false,
    select: (params) => params.threadId === summary.thread.id,
  });
  const now = useNow(true, undefined, 60_000);
  const { thread } = summary;
  const detail = useThreadsStore((s) => {
    if (summary.status !== "idle") return undefined;
    const live = s.statusDetail[thread.id];
    return live === undefined ? undefined : live === "" ? "" : "1";
  });
  const need = useDerivedAsks((s) => threadNeed(s.needsYou.groups, thread.id));
  const display = soloDisplay(threadStatusOf(summary, detail), need);
  const title = threadDisplayTitle(thread);
  const waiting = thread.awaitingMachine;
  const state =
    waiting === undefined
      ? display.label
      : waiting.failed === undefined
        ? `${display.title} · since ${formatStamp(waiting.since)}`
        : display.title;
  const lastActive =
    display.working && waiting === undefined
      ? `Last activity ${formatStamp(thread.lastActivityAt)}`
      : "";
  const faded = settled || settledRow(summary.status, display, thread.lastActivityAt, now);
  const alarm = soloAlarm(display);
  const hostId = threadHost(thread);
  const machine = useMachineMark(hostId, thread.sentTo);
  const where = machine === undefined ? "" : `, ${machine.words}`;
  const twoLines = alarm;
  const age = (
    <span data-testid="overview-solo-age" className="shrink-0 tabular-nums">
      {formatRelative(thread.lastActivityAt, now)}
    </span>
  );
  return (
    <RowMenu menu={<RowMenuItems threadId={thread.id} />}>
      <button
        type="button"
        {...{ [STOP]: "" }}
        {...threadDragProps(thread.id)}
        data-testid="overview-solo"
        data-thread-id={thread.id}
        aria-current={viewed || undefined}
        data-settled={faded || undefined}
        data-unread={thread.unread || undefined}
        aria-label={`${title}${thread.unread ? ", unread" : ""}, ${display.label}${where}${lastActive === "" ? "" : `, ${lastActive}`}`}
        title={`${title}\n${state}${lastActive === "" ? "" : ` · ${lastActive}`}${machine === undefined ? "" : `\n${machine.hint}`}`}
        aria-keyshortcuts="Shift+F10"
        onClick={() => openThread(thread.id)}
        onKeyDown={rowMenuKeys}
        className={cn(ROW, WORKER_ROW, twoLines && TWO_LINE_ROW, CURRENT_ROW, faded && SETTLED)}
      >
        <span
          aria-hidden
          data-working={display.working || undefined}
          data-tall={twoLines || undefined}
          className={cn(
            twoLines ? TALL_DOT : DOT,
            twoLines ? "bg-current" : "rounded-full bg-current",
            display.tone === "text-status-needs" ? "text-status-needs-mark" : display.tone,
            display.working && "gram-working",
          )}
        />
        <span className={cn(ROW_TITLE, thread.unread && UNREAD_TITLE)}>{title}</span>
        <span data-testid="overview-solo-status" className={cn(ROW_TRAIL, WORKER_TRAIL)}>
          <MachineMarker
            hostId={hostId}
            sent={thread.sentTo}
            show={twoLines ? "glyph" : "name"}
            hover="none"
            testId="overview-solo-machine"
          />
          {machine !== undefined && !twoLines && !display.working && <span aria-hidden>·</span>}
          {!twoLines && !display.working && age}
        </span>
        {twoLines && (
          <span data-testid="overview-solo-line" className={ROW_STATUS}>
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                display.tone === "text-status-needs" ? "text-status-needs" : "text-destructive",
              )}
            >
              {display.label}
            </span>
            <span className="ml-auto pl-1">{age}</span>
          </span>
        )}
      </button>
    </RowMenu>
  );
}

function CloseOver({ onClose }: { onClose: () => void }) {
  return (
    <Hint
      label="Close overview"
      side="bottom"
      render={
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Close overview"
          data-testid="overview-close"
          className="text-muted-foreground [:where(&)_svg]:text-sidebar-icon [-webkit-app-region:no-drag]"
          onClick={onClose}
        />
      }
    >
      <X />
    </Hint>
  );
}
