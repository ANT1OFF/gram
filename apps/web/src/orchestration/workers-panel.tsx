import type { ThreadId, WorkspaceId } from "@gram/contracts";
import { Workflow } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type MouseEvent } from "react";

import { openThreadPanel } from "@/components/git-badges";
import { EmptyState } from "@/components/empty-state";
import { useWorkersWord } from "@/embed/store";
import { useShortcut } from "@/keyboard/registry";
import { useLatest } from "@/lib/effects";
import { useNow } from "@/lib/use-now";
import { scrollVirtualRow, virtualCurrent, virtualLists, VirtualRows } from "@/lib/virtual-rows";
import { focusWhenRendered } from "@/shell/focus-regions";
import { useOpenThread } from "@/shell/thread-switcher";
import { useInboxStore } from "@/inbox/inbox-store";
import { useRouteThreadId } from "@/shell/route-params";
import { useThreadsStore } from "@/stores/threads";

import { askKeysByThread } from "./ask-model";
import { firstTool, keepBeside, openRecordBeside, useBesideStore } from "./beside-store";
import { useWorkspaceAsks } from "./ask-stack";
import { useAnsweredWorkers } from "./needs-you-store";
import { useOverviewFeatures } from "./use-overview-features";
import { useMessageOrchestrator } from "./message-orchestrator";
import { useFinishedWorkerPages } from "./use-finished-workers";
import { HeldBriefLine } from "./held-brief";
import { needsYouThreads } from "./needs-you-items";
import { NeedsYouUndo } from "./needs-you-row";
import { NoCiNote } from "./no-ci-note";
import type { OverviewFeature } from "./overview-model";
import { useFeatureCards } from "./use-feature-cards";
import { ClashLine, useSharedWork } from "./work-shared";
import { useNeedsYouIn } from "./use-needs-you";
import { useOrchestratorLedgers, useWorkspaces } from "./use-orchestration";
import { QuestionRows, useOrchestratorQuestions } from "./orchestrator-questions";
import { usePlacedGroups } from "./use-placed-groups";
import { WorkersDocs } from "./workers-docs";
import {
  GroupHeading,
  groupRowMargins,
  movePanelRow,
  ROW_NOTE,
  workersPanelRowKeys,
} from "./workers-group";
import { workersByTab } from "./workers-model";
import {
  DONE_SHOWN,
  filteredGroups,
  filterLabel,
  listedCardRow,
  onOneMachine,
  overviewRowOf,
  rowsInOrder,
  statusGroups,
  type PanelRow,
  type StatusGroup,
} from "./workers-panel-model";
import { WorkersPanelHeader, type OrchestratorViews } from "./workers-panel-header";
import { folded, useWorkersPanelStore } from "./workers-panel-store";
import { reviewStage, useLooksGood } from "./work-review";
import { besideKey, WorkerRow } from "./worker-row";
import { WIDE_ROW_PARTS } from "./worker-row-wide";

export const WORKERS_PANEL_TEST_ID = "workers-panel";

/**
 * A workspace's workers by group, the ⌘J rows' facts, and which ask each waits on: what the list,
 * the switcher and ↑ ↓ all read, so they agree on what each worker is and where it stands.
 */
export function useWorkerGroups(workspaceId: WorkspaceId, query = "") {
  const byId = useThreadsStore((s) => s.byId);
  const statusDetail = useThreadsStore((s) => s.statusDetail);
  const ids = useMemo(() => [workspaceId], [workspaceId]);
  const ledger = useOrchestratorLedgers(ids).get(workspaceId);
  const finished = useFinishedWorkerPages(ids).finished.get(workspaceId);
  const now = useNow(true, undefined, 60_000);
  const asks = useWorkspaceAsks();
  const askKeys = useMemo(
    () => askKeysByThread(asks.find((w) => w.workspaceId === workspaceId)?.asks ?? []),
    [asks, workspaceId],
  );
  const asking = useMemo(() => new Set(askKeys.keys()), [askKeys]);
  const answered = useAnsweredWorkers();
  const needs = useNeedsYouIn({ workspaceId });
  const needing = useMemo(() => needsYouThreads(needs.here), [needs.here]);
  const tabs = useMemo(
    () => workersByTab(ledger, { byId, statusDetail, now, asking, answered }, finished),
    [ledger, byId, statusDetail, now, asking, answered, finished],
  );
  const looksGood = useLooksGood();
  const stages = useMemo(
    () =>
      new Map(
        tabs.now
          .flatMap((feature) => feature.rows)
          .flatMap((row) => {
            const stage = reviewStage(byId[row.threadId], looksGood);
            return stage === undefined ? [] : [[row.threadId, stage] as const];
          }),
      ),
    [tabs, byId, looksGood],
  );
  const placed = usePlacedGroups(workspaceId, tabs, needing, stages);
  const groups = useMemo(
    () => statusGroups(tabs, byId, now, needing, query, placed),
    [tabs, byId, now, needing, query, placed],
  );
  return { groups, askKeys };
}

function useCardRows(features: readonly OverviewFeature[]) {
  return useMemo(
    () =>
      new Map(
        features.flatMap((feature) =>
          feature.rows.map(
            (row) =>
              [row.threadId, { row, feature: feature.feature, at: feature.updatedAt }] as const,
          ),
        ),
      ),
    [features],
  );
}

/**
 * Opens a worker from the list in the pane, beside its orchestrator's chat, the keys staying in
 * the pane; a finished one whose worktree was cleaned up as its record. A solo thread, or any with
 * ⌘/Ctrl, opens in the main view. The one place that choice is made.
 */
export function useOpenWorker(): (
  row: PanelRow,
  event: Pick<MouseEvent, "metaKey" | "ctrlKey">,
  options?: { readonly keepTool?: boolean },
) => void {
  const openThread = useOpenThread();
  return (row, event, options = {}) => {
    const full = besideKey(event) || row.source.solo === true;
    if (full) return openThread(row.threadId);
    if (row.source.cleanedUp === true) {
      if (!openRecordBeside(row.threadId, options)) openThread(row.threadId);
      return;
    }
    if (keepBeside(row.threadId, openThread, { keepFocus: true, ...options })) return;
    if (firstTool(row.threadId) === "changes") openThreadPanel(row.threadId, "diff");
    else openThread(row.threadId);
  };
}

/**
 * The Workers list for the workspace the open thread is in. `orchestrator` is the orchestrator's
 * own views, for the menu in its head; left out (a phone's strip, or an app that offers the pane
 * for workers alone) there is none. `closable` puts ✕ in its head, the pane's own close: beside a chat, not over it as on a phone.
 */
export function WorkersPanel({
  workspaceId,
  orchestrator,
  closable = false,
}: {
  workspaceId: WorkspaceId;
  orchestrator?: OrchestratorViews | undefined;
  closable?: boolean;
}) {
  const storedQuery = useWorkersPanelStore((s) => s.query);
  const queryFor = useWorkersPanelStore((s) => s.queryFor);
  const setQuery = useWorkersPanelStore((s) => s.setQuery);
  const query = queryFor === workspaceId ? storedQuery : undefined;
  const { groups: all, askKeys } = useWorkerGroups(workspaceId, query ?? "");
  const shown = useWorkersPanelStore((s) => s.shown);
  const oneMachine = useThreadsStore((s) => onOneMachine(all, s.byId));
  const features = useOverviewFeatures(workspaceId);
  const cards = useCardRows(features);
  const held = useMemo(() => features.flatMap((feature) => feature.held), [features]);
  const work = useSharedWork(useFeatureCards(workspaceId));
  const whose = useWorkersPanelStore((s) => s.whose);
  const person = work?.people.some(({ key }) => key === whose) === true ? whose : undefined;
  const groups = useMemo(() => {
    const kept = filteredGroups(all, shown);
    if (work === undefined || person === undefined) return kept;
    return kept.map((group) => ({
      ...group,
      rows: group.rows.filter((row) => work.of(row.threadId) === person),
    }));
  }, [all, shown, work, person]);
  const searching = query !== undefined && query.trim() !== "";
  const matches = groups.some((group) => group.rows.length > 0);
  const questions = useOrchestratorQuestions(workspaceId);
  const none =
    !searching &&
    held.length === 0 &&
    questions.length === 0 &&
    all.every((group) => group.rows.length === 0);
  const messageOrchestrator = useMessageOrchestrator();
  const asked =
    searching || person !== undefined || !groups.some(({ id }) => id === "needs") ? [] : questions;
  const orchestratorId = useWorkspaces().find(({ workspace }) => workspace.id === workspaceId)
    ?.workspace.orchestratorThreadId;
  const listed = groups.filter(
    (group) => group.rows.length > 0 || (group.id === "needs" && asked.length > 0),
  );
  const docsFolded = useWorkersPanelStore((s) => s.docsFolded);
  const toggleDocs = useWorkersPanelStore((s) => s.toggleDocs);
  const word = useWorkersWord();
  const current = useBesideStore((s) => s.current);
  const scroller = useRef<HTMLDivElement>(null);
  const openWorker = useOpenWorker();
  const inboxOpen = useInboxStore((s) => s.open);
  const viewed = useRouteThreadId();
  const byOrchestrator = useThreadsStore(
    (s) => viewed !== undefined && s.byId[viewed]?.thread.role === "orchestrator",
  );
  const undoElsewhere = inboxOpen || (closable && byOrchestrator);
  const doneCount = all.find((group) => group.id === "done")?.rows.length ?? 0;
  const liveCount = all.reduce((sum, group) => sum + group.rows.length, 0) - doneCount;
  usePlaceKept(scroller, all, current);

  const rowMap = useMemo(() => {
    const map = new Map<ThreadId, { row: PanelRow; index: number }>();
    let index = 0;
    for (const group of listed) {
      for (const row of group.rows) map.set(row.threadId, { row, index: index++ });
    }
    return map;
  }, [listed]);
  const openRef = useLatest({ openWorker, rowMap });
  const openById = useCallback(
    (threadId: ThreadId, event: Pick<MouseEvent, "metaKey" | "ctrlKey">) => {
      const entry = openRef.current.rowMap.get(threadId);
      if (entry === undefined) return;
      useWorkersPanelStore.setState({
        place: { scroll: scroller.current?.scrollTop ?? 0, index: entry.index },
      });
      openRef.current.openWorker(entry.row, event);
    },
    [openRef],
  );

  const toggled = useWorkersPanelStore((s) => s.toggled);
  const doneAll = useWorkersPanelStore((s) => s.doneAll);
  const margins = groupRowMargins(
    listed,
    WIDE_ROW_ESTIMATE,
    (id) => !searching && folded(toggled, id),
    (id, count) =>
      id === "done" && !doneAll && !searching && count > DONE_SHOWN + 1 ? DONE_SHOWN : count,
  );

  const inList = () => scroller.current?.contains(document.activeElement) === true;
  const moveBy = (key: "ArrowDown" | "ArrowUp") => {
    if (scroller.current !== null) movePanelRow(scroller.current, document.activeElement, key);
  };
  useShortcut({
    id: "work.next",
    keys: "j",
    label: "Next piece of work",
    group: "Navigation",
    focusScope: inList,
    run: () => moveBy("ArrowDown"),
  });
  useShortcut({
    id: "work.previous",
    keys: "k",
    label: "Previous piece of work",
    group: "Navigation",
    focusScope: inList,
    run: () => moveBy("ArrowUp"),
  });

  return (
    <div
      data-testid={WORKERS_PANEL_TEST_ID}
      className="flex min-h-0 flex-1 flex-col"
      aria-label={word}
      role="region"
    >
      <WorkersPanelHeader
        word={word}
        counts={none ? undefined : { live: liveCount, done: doneCount }}
        work={work}
        person={person}
        query={query}
        onQuery={(next) => setQuery(workspaceId, next)}
        orchestrator={orchestrator}
        closable={closable}
      />
      <div
        ref={scroller}
        data-testid="workers-panel-list"
        onKeyDown={workersPanelRowKeys}
        className="flex min-h-0 flex-1 flex-col gap-section overflow-y-auto px-section pt-inset pb-section"
      >
        {work !== undefined && (
          <ClashLine work={work} onOpen={(threadId) => openById(threadId, PLAIN)} />
        )}
        {none ? (
          <EmptyState
            testId="workers-empty"
            icon={Workflow}
            title="No work yet"
            line="Ask the orchestrator for something. Each piece of it shows here."
            action={{
              label: "Message the orchestrator",
              onClick: () => messageOrchestrator(workspaceId),
            }}
          />
        ) : searching && !matches ? (
          <p role="status" className="text-body text-muted-foreground">
            No matches
          </p>
        ) : (
          <>
            {listed.map((group, index) => (
              <Group
                key={group.id}
                group={group}
                open={searching}
                current={current}
                initialMargin={margins[index] ?? 0}
                lead={
                  group.id === "needs" && asked.length > 0
                    ? {
                        count: asked.length,
                        rows: (
                          <QuestionRows
                            workspaceId={workspaceId}
                            orchestrator={orchestratorId}
                            questions={asked}
                          />
                        ),
                      }
                    : undefined
                }
                render={(row) => {
                  const card = cards.get(row.threadId);
                  const done = row.source.tab === "done";
                  return (
                    <WorkerRow
                      key={row.threadId}
                      row={
                        card === undefined
                          ? overviewRowOf(row, askKeys.get(row.threadId))
                          : listedCardRow(card.row, row)
                      }
                      feature={card?.feature ?? row.source.feature}
                      updatedAt={card?.at ?? row.atMs ?? 0}
                      wide={WIDE_ROW_PARTS}
                      betweenTurns={group.id === "working"}
                      oneMachine={oneMachine}
                      current={current === row.threadId}
                      onOpenThread={openById}
                      {...(done ? { at: row.atMs, mark: row.dot } : {})}
                    />
                  );
                }}
              />
            ))}
            {!searching && held.length > 0 && (
              <ul aria-label="Held" data-testid="work-held" className="flex flex-col gap-tight">
                {held.map((each) => (
                  <HeldBriefLine key={each.id} workspaceId={workspaceId} held={each} />
                ))}
              </ul>
            )}
            {listed.length === 0 && (searching || held.length === 0) && (
              <p
                role="status"
                data-testid="workers-filter-empty"
                className="text-body text-muted-foreground"
              >
                {person === undefined ? `Nothing in ${filterLabel(shown)}` : "Nothing here"}
              </p>
            )}
          </>
        )}
        {!searching && <NoCiNote workspaceId={workspaceId} />}
        {!searching && (
          <WorkersDocs workspaceId={workspaceId} folded={docsFolded} onToggle={toggleDocs} />
        )}
      </div>
      {!undoElsewhere && (
        <NeedsYouUndo className="shrink-0 border-t border-border px-section py-tight" />
      )}
    </div>
  );
}

const PLAIN = { metaKey: false, ctrlKey: false } as const;
const LIST_ROWS = '[data-testid="workers-panel-row"]';

function usePlaceKept(
  scroller: React.RefObject<HTMLDivElement | null>,
  groups: readonly StatusGroup[],
  current: ThreadId | undefined,
) {
  const restore = useBesideStore((s) => s.returned);
  useLayoutEffect(() => {
    if (!restore || current === undefined) return;
    const group = groups.find((each) => each.rows.some((row) => row.threadId === current));
    if (group === undefined) return;
    const store = useWorkersPanelStore.getState();
    if (folded(store.toggled, group.id)) store.toggle(group.id);
    if (group.id === "done" && !store.doneAll) {
      const at = group.rows.findIndex((row) => row.threadId === current);
      if (at >= DONE_SHOWN) store.setDoneAll(true);
    }
  }, [restore, current, groups]);
  const listed =
    current !== undefined && groups.some((g) => g.rows.some((r) => r.threadId === current));
  useEffect(() => {
    if (!restore) return;
    const { place } = useWorkersPanelStore.getState();
    useBesideStore.setState({ returned: false });
    const box = scroller.current;
    if (box === null) return;
    if (place !== undefined) box.scrollTo({ top: place.scroll });
    for (const list of virtualLists(box)) {
      const index = virtualCurrent(list);
      if (index >= 0) scrollVirtualRow(list, index);
    }
    const rows = () =>
      [...box.querySelectorAll<HTMLElement>(LIST_ROWS)].filter(
        (row) => row.closest("[hidden]") === null,
      );
    let tries = 0;
    void focusWhenRendered(() => {
      const all = rows();
      const own = all.find((row) => row.dataset.threadId === current);
      if (own !== undefined) return own;
      if (listed && ++tries < 20) return null;
      if (all.length > 0) return all[Math.min(place?.index ?? 0, all.length - 1)]!;
      return box.querySelector<HTMLElement>("button");
    }, 30).then(() => {
      document.activeElement?.scrollIntoView?.({ block: "nearest" });
    });
  }, [restore, scroller, current, listed]);
}

const WIDE_ROW_ESTIMATE = 84;
const WORKERS_OVERSCAN = 3;
const VIRTUALIZE_FROM = 6;
const panelRowKey = (row: PanelRow): string => row.threadId;

function Group({
  group,
  open,
  current,
  initialMargin,
  lead,
  render,
}: {
  group: StatusGroup;
  open: boolean;
  current: ThreadId | undefined;
  initialMargin: number;
  /** What stands before the group's workers and counts with them. */
  lead?: { readonly count: number; readonly rows: React.ReactNode } | undefined;
  render: (row: PanelRow) => React.ReactNode;
}) {
  const isFolded = useWorkersPanelStore((s) => !open && folded(s.toggled, group.id));
  const toggle = useWorkersPanelStore((s) => s.toggle);
  const doneAll = useWorkersPanelStore((s) => s.doneAll);
  const setDoneAll = useWorkersPanelStore((s) => s.setDoneAll);
  const body = `workers-group-${group.id}-rows`;
  const count = group.rows.length;
  const capped = group.id === "done" && !doneAll && !open && count > DONE_SHOWN + 1;
  const rows = capped ? group.rows.slice(0, DONE_SHOWN) : group.rows;
  const currentIndex =
    current === undefined ? -1 : rows.findIndex((row) => row.threadId === current);
  return (
    <section
      aria-label={group.label}
      data-testid={`workers-group-${group.id}`}
      data-count={count + (lead?.count ?? 0)}
      className="flex flex-col gap-tight"
    >
      <GroupHeading
        label={group.label}
        count={count + (lead?.count ?? 0)}
        folded={isFolded}
        controls={body}
        onToggle={() => toggle(group.id)}
      />
      <div id={body} hidden={isFolded} className="flex flex-col gap-px">
        {!isFolded && (
          <>
            {lead?.rows}
            {rows.length > VIRTUALIZE_FROM ? (
              <VirtualRows
                items={rows}
                rowKey={panelRowKey}
                estimate={WIDE_ROW_ESTIMATE}
                initialMargin={initialMargin}
                gap={1}
                overscan={WORKERS_OVERSCAN}
                current={currentIndex}
              >
                {(row) => render(row)}
              </VirtualRows>
            ) : (
              rows.map(render)
            )}
            {capped && (
              <button
                type="button"
                data-testid="workers-done-more"
                onClick={() => setDoneAll(true)}
                className={ROW_NOTE}
              >
                <span className="col-start-2">{count - DONE_SHOWN} more</span>
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/** Every worker in the list's order, for ↑ ↓ and the switcher: the groups' rows, all of Done. */
export function useWorkerOrder(workspaceId: WorkspaceId) {
  const { groups, askKeys } = useWorkerGroups(workspaceId);
  return { groups, order: rowsInOrder(groups), askKeys };
}
