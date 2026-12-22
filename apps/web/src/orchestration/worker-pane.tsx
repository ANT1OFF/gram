import type { FinishedWorkerDetail, ThreadId, WorkspaceId } from "@gram/contracts";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  SquareArrowOutUpRight,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, type KeyboardEvent, type ReactNode } from "react";

import { useApi } from "@/api/context";
import { Hint } from "@/components/hint";
import { useWorkersWord } from "@/embed/store";
import { useShortcut } from "@/keyboard/registry";
import { cn } from "@/lib/utils";
import { DiffPanel } from "@/panels/diff-panel";
import { FilesPanel } from "@/panels/files/files-panel";
import { OutboundLink } from "@/panels/outbound-link";
import { prDetailQuery, prDetailStamp } from "@/panels/pr-detail-query";
import { PrPanel } from "@/panels/pr-panel";
import { ProofPanel, useVerifyState } from "@/panels/proof-panel";
import { TerminalPanel } from "@/panels/terminal/terminal-panel";
import { focusWhenRendered } from "@/shell/focus-regions";
import { useOpenThread } from "@/shell/thread-switcher";
import { useThreadsStore } from "@/stores/threads";
import { ReadOnlyTranscript } from "@/thread/read-only-transcript";
import { ThreadView } from "@/thread/thread-view";

import {
  backToWorkers,
  closeBeside,
  closePane,
  useBesideStore,
  WORKER_PANE_TEST_ID,
  type BesideTab,
} from "./beside-store";
import { FinishedFiles, FinishedWorkerView } from "./finished-worker-view";
import { WorkActions } from "./work-actions";
import { WorkerHeadPlan } from "./worker-head-plan";
import { RecordLine, StateLine } from "./worker-pane-state";
import { Switcher } from "./worker-switcher";
import { neighbour, rowsInOrder, type PanelRow } from "./workers-panel-model";
import { useOpenWorker, useWorkerGroups } from "./workers-panel";
import { liveTools, recordTools, type Tool } from "./worker-tools";

export { WORKER_PANE_TEST_ID };

function useRecord(worker: ThreadId, record: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: ["orchestrator", "finishedWorker", worker],
    queryFn: () => api.finishedWorker(worker),
    enabled: record,
    retry: false,
    staleTime: 60_000,
  });
}

const typedIn = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    return target.value !== "";
  }
  return target.isContentEditable && (target.textContent ?? "").trim() !== "";
};

const heldInPane = (root: HTMLElement | null): boolean => {
  const held = document.activeElement;
  return (
    held instanceof HTMLElement &&
    held !== root &&
    root?.contains(held) === true &&
    !(held instanceof HTMLButtonElement && held.disabled)
  );
};

const inField = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target.isContentEditable);

/** Back to the list, which puts back its place and the keys on the current worker's row. */
export const goBackToWorkers = backToWorkers;

function usePrFiles(worker: ThreadId, enabled: boolean) {
  const api = useApi();
  const git = useThreadsStore((s) => s.byId[worker]?.git);
  const boundPr = useThreadsStore((s) => s.byId[worker]?.thread.boundPr);
  const stamp = prDetailStamp(git, boundPr);
  const { data } = useQuery({
    ...prDetailQuery(api, worker, stamp),
    enabled: enabled && stamp !== null,
  });
  const files = data?.detail?.files;
  return files === undefined || files.length === 0 ? undefined : files;
}

const draftIn = (root: HTMLElement | null): boolean =>
  [...(root?.querySelectorAll<HTMLTextAreaElement>("textarea") ?? [])].some(
    (field) => field.value.trim() !== "",
  );

/**
 * The worker open in the pane, for the workspace whose list it came from. `record` is a finished
 * worker whose worktree was cleaned up, read from what Gram kept of it.
 */
export function WorkerPane({
  workspaceId,
  worker,
  record,
}: {
  workspaceId: WorkspaceId;
  worker: ThreadId;
  record: boolean;
}) {
  const summary = useThreadsStore((s) => s.byId[worker]);
  const kept = useRecord(worker, record);
  const detail = kept.data;
  const word = useWorkersWord();
  const title = summary?.thread.title ?? detail?.worker.title ?? "";
  const { groups } = useWorkerGroups(workspaceId);
  const order = useMemo(() => rowsInOrder(groups), [groups]);
  const openWorker = useOpenWorker();
  const tab = useBesideStore((s) => s.tab);
  const setTab = useBesideStore((s) => s.setTab);
  const focused = useBesideStore((s) => s.focused);
  const setFocused = useBesideStore((s) => s.setFocused);
  const root = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLButtonElement>(null);
  const git = summary?.git;
  const row = order.find((each) => each.threadId === worker);
  const finished =
    !record &&
    (row !== undefined ? row.source.tab === "done" : summary?.thread.completedAt !== undefined);
  const prFiles = usePrFiles(worker, finished);
  const verify = useVerifyState(worker, git?.head, !record && git?.repo === true).data;
  const tools = record
    ? recordTools(detail)
    : liveTools({
        git,
        boundPr: summary?.thread.boundPr,
        finished,
        prFiles: prFiles?.length,
        verify,
      });
  const shownTab = tools.find((tool) => tool.id === tab && tool.off === undefined)?.id ?? "thread";
  const before = neighbour(order, worker, -1);
  const after = neighbour(order, worker, 1);
  const reviews = groups.find((group) => group.id === "review")?.rows ?? NO_ROWS;
  const nextReview =
    neighbour(reviews, worker, 1) ?? reviews.find((each) => each.threadId !== worker);
  const step = (next: PanelRow | undefined) => {
    if (next !== undefined) openWorker(next, PLAIN, KEEP_TOOL);
  };
  const takeKeys = useBesideStore((s) => s.takeKeys);
  useEffect(() => {
    if (!takeKeys) return;
    useBesideStore.setState({ takeKeys: false });
    if (heldInPane(root.current)) return;
    void focusWhenRendered(() => titleRef.current);
  }, [takeKeys]);
  const toolKeys = useBesideStore((s) => s.toolKeys);
  useEffect(() => {
    if (!toolKeys) return;
    useBesideStore.setState({ toolKeys: false });
    void focusWhenRendered(() => {
      const active = document.activeElement;
      if (heldInPane(root.current)) return active instanceof HTMLElement ? active : null;
      return root.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? null;
    });
  }, [toolKeys]);
  useEffect(() => {
    const away = (event: PointerEvent) => {
      const { target } = event;
      if (!(target instanceof Node) || !root.current?.contains(target)) setFocused(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      setFocused(false);
    };
  }, [setFocused]);

  const inPane = () => root.current?.contains(document.activeElement) === true;
  useShortcut({
    id: "work.next",
    keys: "j",
    label: "Next piece of work",
    group: "Navigation",
    focusScope: inPane,
    run: () => step(after),
  });
  useShortcut({
    id: "work.previous",
    keys: "k",
    label: "Previous piece of work",
    group: "Navigation",
    focusScope: inPane,
    run: () => step(before),
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.repeat) return;
    if (typedIn(event.target) || draftIn(root.current)) return;
    event.preventDefault();
    goBackToWorkers();
  };
  const onHeadKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.shiftKey || inField(event.target)) return;
    const next = event.key === "ArrowUp" ? before : after;
    event.preventDefault();
    step(next);
  };

  return (
    <div
      ref={root}
      data-testid={WORKER_PANE_TEST_ID}
      data-thread-id={worker}
      data-record={record || undefined}
      data-focused={focused}
      aria-label={`${word}: ${title}`}
      role="region"
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col bg-thread outline-none"
      onKeyDown={onKeyDown}
      onPointerDownCapture={() => setFocused(true)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <header
        data-testid="worker-pane-head"
        onKeyDown={onHeadKeyDown}
        className="flex shrink-0 flex-col gap-1 border-b border-border px-section pt-list pb-1.5"
      >
        <div className="flex min-w-0 items-center gap-0.5">
          <Hint
            label="Back (Esc)"
            side="bottom"
            render={
              <button
                type="button"
                data-testid="beside-back"
                aria-label={`Back to ${word}`}
                aria-keyshortcuts="Escape"
                onClick={goBackToWorkers}
                className="flex h-7 shrink-0 items-center gap-0.5 rounded-sm pr-1 text-body text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              />
            }
          >
            <ChevronLeft aria-hidden className="size-icon-row" />
            <span data-testid="beside-crumb">{word}</span>
          </Hint>
          <ChevronRight aria-hidden className="size-icon-chip shrink-0 text-muted-foreground" />
          <Switcher
            trigger={titleRef}
            title={title}
            worker={worker}
            groups={groups}
            word={word}
            onPick={(picked) => openWorker(picked, PLAIN, KEEP_TOOL)}
          />
          <span className="flex-1" />
          {!record && !finished && (
            <WorkActions
              worker={worker}
              pane={root}
              onNext={() => step(nextReview)}
              onAsk={() => {
                setTab("thread");
                void focusWhenRendered(
                  () => root.current?.querySelector<HTMLElement>('[aria-label="Message"]') ?? null,
                );
              }}
            />
          )}
          <Hint
            label={before === undefined ? "Nothing before" : `Previous: ${before.title} (K)`}
            side="bottom"
            render={
              <button
                type="button"
                data-testid="beside-prev"
                aria-label={before === undefined ? "Previous worker" : `Previous: ${before.title}`}
                aria-keyshortcuts="K ArrowUp"
                disabled={before === undefined}
                onClick={() => step(before)}
                className={ICON_BUTTON}
              />
            }
          >
            <ArrowUp aria-hidden className="size-icon-row" />
          </Hint>
          <Hint
            label={after === undefined ? "Nothing after" : `Next: ${after.title} (J)`}
            side="bottom"
            render={
              <button
                type="button"
                data-testid="beside-next"
                aria-label={after === undefined ? "Next worker" : `Next: ${after.title}`}
                aria-keyshortcuts="J ArrowDown"
                disabled={after === undefined}
                onClick={() => step(after)}
                className={ICON_BUTTON}
              />
            }
          >
            <ArrowDown aria-hidden className="size-icon-row" />
          </Hint>
          <MainViewButton worker={worker} />
          <Hint
            label="Close"
            side="bottom"
            render={
              <button
                type="button"
                aria-label="Close"
                data-testid="beside-close"
                className={ICON_BUTTON}
                onClick={closePane}
              />
            }
          >
            <X aria-hidden className="size-icon-row" />
          </Hint>
        </div>
        {record ? (
          <RecordLine detail={detail} />
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <StateLine worker={worker} row={row} />
            <WorkerHeadPlan worker={worker} />
          </div>
        )}
        <ToolRow tools={tools} shown={shownTab} onPick={setTab} />
      </header>
      <ToolBody
        tool={shownTab}
        worker={worker}
        record={record}
        finished={finished}
        prFiles={prFiles}
        head={git?.head}
        detail={detail}
        loading={record && kept.isPending}
        title={title}
        focused={focused}
      />
    </div>
  );
}

const ICON_BUTTON =
  "grid size-7 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40";

function MainViewButton({ worker }: { worker: ThreadId }) {
  const open = useOpenThread();
  return (
    <Hint
      label="Open in the main view"
      side="bottom"
      render={
        <button
          type="button"
          aria-label="Open in the main view"
          data-testid="beside-open"
          className={ICON_BUTTON}
          onClick={() => {
            closeBeside();
            open(worker);
          }}
        />
      }
    >
      <SquareArrowOutUpRight aria-hidden className="size-icon-row" />
    </Hint>
  );
}

function ToolRow({
  tools,
  shown,
  onPick,
}: {
  tools: readonly Tool[];
  shown: BesideTab;
  onPick: (tab: BesideTab) => void;
}) {
  const reasons = useId();
  const row = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = [...(row.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const at = all.findIndex((tab) => tab === event.target);
    if (at === -1) return;
    const next =
      event.key === "ArrowRight"
        ? (at + 1) % all.length
        : event.key === "ArrowLeft"
          ? (at - 1 + all.length) % all.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? all.length - 1
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    all[next]?.focus();
  };
  return (
    <div
      ref={row}
      role="tablist"
      aria-label="The worker's tools"
      onKeyDown={onKeyDown}
      className="-mx-1 flex min-w-0 items-center gap-0.5 overflow-x-auto text-meta"
    >
      {tools.map((tool) => {
        const off = tool.off !== undefined;
        const selected = tool.id === shown;
        const button = (
          <button
            key={tool.id}
            type="button"
            role="tab"
            data-testid={`beside-tab-${tool.id}`}
            data-off={off || undefined}
            aria-selected={selected}
            aria-disabled={off || undefined}
            aria-describedby={off ? `${reasons}-${tool.id}` : undefined}
            tabIndex={selected ? 0 : -1}
            onMouseDown={(event) => {
              if (!keepsKeys(document.activeElement, row.current)) return;
              event.preventDefault();
            }}
            onClick={(event) => {
              if (!keepsKeys(document.activeElement, row.current)) event.currentTarget.focus();
              if (!off) onPick(tool.id);
            }}
            className={cn(
              "flex h-7 shrink-0 items-center gap-1 rounded-sm px-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring",
              off
                ? "cursor-not-allowed text-subtle line-through decoration-subtle"
                : selected
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <tool.icon aria-hidden className="size-icon-chip shrink-0" />
            {tool.label}
            {tool.count !== undefined && (
              <span className="tabular-nums opacity-80">{tool.count}</span>
            )}
            {off && (
              <span id={`${reasons}-${tool.id}`} className="sr-only">
                {tool.off}
              </span>
            )}
          </button>
        );
        return off ? <Hint key={tool.id} label={tool.off} side="bottom" render={button} /> : button;
      })}
    </div>
  );
}

const keepsKeys = (held: Element | null, row: HTMLElement | null): boolean =>
  inField(held) && row?.closest(`[data-testid="${WORKER_PANE_TEST_ID}"]`)?.contains(held) !== true;

function ToolBody({
  tool,
  worker,
  record,
  finished,
  prFiles,
  head,
  detail,
  loading,
  title,
  focused,
}: {
  tool: BesideTab;
  worker: ThreadId;
  record: boolean;
  finished: boolean;
  prFiles: readonly { path: string; additions: number; deletions: number }[] | undefined;
  head: string | undefined;
  detail: FinishedWorkerDetail | undefined;
  loading: boolean;
  title: string;
  focused: boolean;
}): ReactNode {
  if (record) {
    if (loading) return <Note>Loading…</Note>;
    if (detail === undefined) return <Note>Nothing kept of this worker</Note>;
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {tool === "changes" ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <FinishedFiles files={detail.files} />
          </div>
        ) : tool === "pr" ? (
          <ul className="flex flex-col gap-1 px-4 py-3 text-reading">
            {detail.worker.prs.map((pr) => (
              <li key={`${pr.repo}#${pr.number}`}>
                <OutboundLink href={pr.url} className="hover:underline">
                  {pr.repo}#{pr.number}
                  {pr.merged === true ? " · merged" : ""}
                </OutboundLink>
              </li>
            ))}
          </ul>
        ) : (
          <FinishedWorkerView detail={detail} bare />
        )}
        <p
          data-testid="beside-record-note"
          className="mx-section mb-section shrink-0 rounded-md border border-dashed border-edge px-3 py-2 text-meta text-muted-foreground"
        >
          Finished. Its worktree is cleaned up, so this is its record: read only.
        </p>
      </div>
    );
  }
  switch (tool) {
    case "thread":
      return finished ? (
        <ReadOnlyTranscript.Provider value>
          <ThreadView
            key={worker}
            threadId={worker}
            focused={focused}
            beside={{ header: null, readOnly: true, ownHead: true }}
          />
        </ReadOnlyTranscript.Provider>
      ) : (
        <ThreadView
          key={worker}
          threadId={worker}
          focused={focused}
          beside={{ header: null, placeholder: `Steer ${title}…`, ownHead: true }}
        />
      );
    case "terminal":
      return <TerminalPanel key={worker} threadId={worker} focusOnOpen={false} />;
    case "changes":
      if (finished && prFiles !== undefined) {
        return (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <FinishedFiles files={prFiles} />
          </div>
        );
      }
      return (
        <ReadOnlyTranscript.Provider value>
          <div className="flex min-h-0 flex-1 flex-col">
            <DiffPanel key={worker} threadId={worker} />
          </div>
        </ReadOnlyTranscript.Provider>
      );
    case "pr":
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          <PrPanel key={worker} threadId={worker} />
        </div>
      );
    case "files":
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          <FilesPanel key={worker} threadId={worker} />
        </div>
      );
    case "proof":
      return <ProofPanel key={worker} threadId={worker} head={head} />;
  }
}

function Note({ children }: { children: ReactNode }) {
  return (
    <p className="flex flex-1 items-center justify-center text-reading text-muted-foreground">
      {children}
    </p>
  );
}

const NO_ROWS: readonly PanelRow[] = [];

const PLAIN = { metaKey: false, ctrlKey: false } as const;
const KEEP_TOOL = { keepTool: true } as const;
