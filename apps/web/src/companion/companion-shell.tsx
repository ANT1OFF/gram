import type { GramUIMessage, ThreadId, ThreadSummary, WorkspaceState } from "@gram/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useShallow } from "zustand/react/shallow";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { FormError } from "@/components/form-error";
import { useExternalSync, useSubscription } from "@/lib/effects";
import { Markdown } from "@/components/ai-elements/markdown";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { shortcutPressed } from "@/keyboard/bindings";
import { newestFirst, type NeedsYouItem } from "@/orchestration/needs-you-items";
import { useNeedsYouList } from "@/orchestration/use-needs-you";
import {
  selectQuietLedger,
  useOrchestratorLedgersSelect,
  useWorkspaces,
} from "@/orchestration/use-orchestration";
import { useThreadFeed } from "@/stores/feeds";
import { useThreadsStore } from "@/stores/threads";

import { useAwareness, useAwarenessSync } from "./companion-awareness";
import { CompanionPresence } from "./companion-avatar";
import { AskSlot, AskStack } from "./companion-asks";
import { CompanionApprovalDock } from "./companion-approval-dock";
import { DockReceiptLine } from "./companion-dock-receipt";
import { bringToFront, useDockReceipts, type DockReceipt } from "./companion-dock-model";
import { LookingMark, ScreenNote } from "./companion-look";
import { SharedCard, sharedIn } from "./companion-cards";
import { useCompanionDocument } from "./companion-customize";
import { Decide } from "./companion-decide";
import { HostedCompanion } from "./companion-hosted-shell";
import { CompanionHostContext, stepBack, type CompanionHost } from "./companion-host";
import { Newest } from "./companion-newest";
import { NoOne } from "./companion-none";
import { useChatFollow } from "./companion-scroll";
import { followPage } from "./companion-return";
import { withoutFocusControl } from "./companion-focus";
import { FocusBottom, FocusTop } from "./companion-focus-slot";
import { useFocusThread, type FocusThread } from "./companion-focus-thread";
import { ResizeGrip, sizedStyle } from "./companion-resize";
import { Sheet } from "./companion-sheet";
import * as Side from "./companion-side";
import { ActivityTool, Peek, useActivityControl, type ActivityControl } from "./companion-peek";
import {
  avatarState,
  hostThreads,
  historyOf,
  textOf,
  latestThread,
  needsPerson,
  ownLine,
  planHint,
  plansOf,
  shownPlan,
  openTasks,
  threadPlanOf,
  workersLine,
  excerpt,
  answerIn,
  type ActiveTool,
  type CompanionPlan,
  type CompanionTask,
} from "./companion-model";
import { followStoredCompanion, useCompanion, type CompanionSheet } from "./companion-store";
import { followStoredSkins } from "./skin-store";
import { Say, useCompanionCommands } from "./companion-say";
import { isCompanionWindow, leaveCompanion } from "./desktop-companion";
import {
  currentChoice,
  orchestratorFor,
  scopedNeeds,
  scopedTasks,
  useCompanionScope,
  useTrayWorkspaces,
} from "./companion-workspace";

/**
 * Over the page, keys pressed in the companion stay in the companion: the page's shortcuts (an
 * approval's number keys, Escape's way back, Mod+Enter's send) never act on what the person can't
 * see they are in. Only what the companion answers through the app's keys passes: its own toggle,
 * so the same keys put it away, and the dictation key while its box is there to take the words
 * (the newest box to register it answers). Escape steps back here instead, as it does from the
 * companion's window.
 */
export const keepKeys = (event: KeyboardEvent<HTMLDivElement>) => {
  if (shortcutPressed("view.companion", event.nativeEvent)) return;
  if (
    shortcutPressed("composer.dictate", event.nativeEvent) &&
    event.currentTarget.querySelector("#companion-input") !== null
  )
    return;
  event.stopPropagation();
  if (event.key !== "Escape" || event.defaultPrevented) return;
  event.preventDefault();
  stepBack("overlay");
};

/**
 * Companion mode: a round avatar in its corner, and a small bubble with one input and the latest
 * reply. It talks to the workspace's orchestrator, which runs its workers as ever; asks, approvals
 * and threads an embedding host started show as compact cards. It is the whole of the desktop
 * app's companion window; in Gram's page it floats over the page (`overlay`), which stays where it
 * was and keeps working underneath, or takes the page's place in its dedicated mode.
 */
export function CompanionShell({
  windowed = false,
  overlay = false,
}: {
  windowed?: boolean;
  overlay?: boolean;
}) {
  const host: CompanionHost = windowed ? "window" : overlay ? "overlay" : "page";
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  useSubscription(
    () => (layer === null || host !== "overlay" ? undefined : followPage(layer)),
    [layer, host],
  );
  useAwarenessSync();
  useCompanionCommands(windowed);
  useSubscription(() => followStoredCompanion(), []);
  useSubscription(() => followStoredSkins(), []);
  useCompanionDocument(windowed);
  const looking = useAwareness((s) => s.looking);
  const hosted = useCompanion((s) => s.hosted);
  const current = currentChoice(
    useCompanionScope(),
    useCompanion((s) => s.focus),
    hosted,
  );
  useTrayWorkspaces(windowed, current);
  return (
    <CompanionHostContext.Provider value={host}>
      <div
        ref={setLayer}
        data-testid="companion"
        data-windowed={windowed || undefined}
        data-companion-overlay={overlay || undefined}
        data-looking={looking || undefined}
        onKeyDown={overlay ? keepKeys : undefined}
        className={cn(
          "overflow-hidden text-foreground",
          overlay
            ? "companion-overlay pointer-events-none fixed inset-0 z-40"
            : "relative h-dvh w-full",
        )}
      >
        {hosted === undefined ? (
          <GramCompanion windowed={windowed} />
        ) : (
          <HostedCompanion key={current} pick={hosted} windowed={windowed} />
        )}
      </div>
    </CompanionHostContext.Provider>
  );
}

function GramCompanion({ windowed }: { windowed: boolean }) {
  const scope = useCompanionScope();
  const workspace = scope.target;
  const params: { threadId?: ThreadId } = useParams({ strict: false });
  const routeThread = params.threadId;
  const source = useCompanion((s) => s.focuses.find((f) => f.id === s.focus));
  const fallbackHome = useThreadsStore((s) =>
    workspace !== undefined
      ? undefined
      : routeThread !== undefined && s.byId[routeThread] !== undefined
        ? routeThread
        : latestThread(Object.values(s.byId)),
  );
  const homeId = workspace?.workspace.orchestratorThreadId ?? fallbackHome;
  const home = useThreadsStore((s) => (homeId === undefined ? undefined : s.byId[homeId]?.thread));
  const focus = useFocusThread(source, home);
  const threadId = focus === undefined ? homeId : focus.threadId;
  const allNeeds = useNeedsYouList().items;
  const needs = useMemo(() => scopedNeeds(allNeeds, scope), [allNeeds, scope]);
  const target = useThreadsStore((s) => (threadId === undefined ? undefined : s.byId[threadId]));
  const followedIds = useMemo(() => scope.followed.map((w) => w.workspace.id), [scope.followed]);
  const watched = useThreadsStore(
    useShallow((s) =>
      Object.values(s.byId).filter(
        (t) =>
          t.thread.id === threadId ||
          (t.thread.workspaceId !== undefined && followedIds.includes(t.thread.workspaceId)) ||
          (t.thread.conversations?.length ?? 0) > 0,
      ),
    ),
  );
  const hosts = useThreadsStore(useShallow((s) => hostThreads(Object.values(s.byId))));
  const statuses = useThreadsStore(
    useShallow((s) =>
      scope.followed.map(({ workspace: each }) =>
        each.orchestratorThreadId === undefined
          ? undefined
          : s.byId[each.orchestratorThreadId]?.status,
      ),
    ),
  );
  const state = avatarState(target, watched);
  const ledgers = useOrchestratorLedgersSelect(followedIds, selectQuietLedger);
  const ledger = workspace === undefined ? undefined : ledgers.get(workspace.workspace.id);
  const dismissed = useCompanion((s) => s.dismissed);
  const tasks = useMemo(() => scopedTasks(ledgers, scope), [ledgers, scope]);
  const others = useMemo(
    () =>
      scope.all
        ? scope.followed.flatMap(({ workspace: each }, index) => {
            const orchestrator = each.orchestratorThreadId;
            if (orchestrator === undefined) return [];
            const status = statuses[index];
            return [
              {
                threadId: orchestrator,
                settled: status !== "running" && status !== "starting",
                workspace: each.name,
                workspaceId: each.id,
              },
            ];
          })
        : undefined,
    [scope, statuses],
  );
  const open = useMemo(() => openTasks(tasks, dismissed), [tasks, dismissed]);
  const asks = needsPerson(watched, needs.length) || open.some((task) => task.phase === "needs");
  const asksHere = needs.some((item) => item.threadId !== undefined && item.threadId === threadId);

  const ledgerIn = followedIds.every((id) => ledgers.has(id));
  const plans = useMemo(() => plansOf(ledger), [ledger]);
  const plan = workspace === undefined ? threadPlanOf(target?.plan) : shownPlan(plans, tasks);
  const where = planHint(plan);
  const workers = workersLine(
    workspace === undefined
      ? watched
      : watched.filter(
          (s) => s.thread.workspaceId !== undefined && followedIds.includes(s.thread.workspaceId),
        ),
    threadId,
  );
  const busy =
    (asksHere ? ownLine(target, true) : undefined) ??
    (workers === undefined
      ? undefined
      : {
          ...workers,
          label:
            where === undefined
              ? workers.label
              : `${where} · ${workers.label.replace(/ · working$/u, "")}`,
        }) ??
    ownLine(target) ??
    (where === undefined ? undefined : { kind: "other" as const, label: where });
  const settled =
    target === undefined || (target.status !== "running" && target.status !== "starting");
  const working = !settled || workers !== undefined;

  const screen = Side.useSharedScreen();
  const side = { ...Side.useSideView(screen), screen };
  const sideState = useCompanion((s) => s.side);
  const visibleTab = Side.visibleTab(sideState, side.tabs);
  const activity = useActivityControl({
    tasks: open,
    plan,
    folded: Side.foldedTab(sideState, side.tabs, side.screen) === "activity",
    inPanel: visibleTab !== undefined && side.tabs.includes("activity"),
    selected: visibleTab === "activity",
  });

  return (
    <>
      <Side.SharingStatus screen={screen} />
      <CompanionPresence
        threadId={threadId}
        state={state}
        asks={asks}
        busy={busy}
        needs={needs}
        tasks={ledgerIn ? tasks : undefined}
        settled={settled}
        windowed={windowed}
        others={others}
        workspace={
          scope.all && workspace !== undefined
            ? { name: workspace.workspace.name, id: workspace.workspace.id }
            : undefined
        }
        beside={
          <Side.SidePanel
            {...side}
            talkTo={target?.thread.id}
            tasks={tasks}
            freshActivity={activity.fresh}
          />
        }
        panel={
          <Bubble
            activity={activity}
            workspace={workspace}
            all={scope.all}
            target={target}
            needs={needs}
            hosts={hosts}
            tasks={tasks}
            open={open}
            plan={plan}
            busy={busy}
            working={working}
            focus={focus}
            side={side}
          />
        }
      />
    </>
  );
}

function Bubble({
  activity,
  workspace,
  all,
  target,
  needs,
  hosts,
  tasks,
  open,
  plan,
  busy,
  working,
  focus,
  side,
}: {
  working: boolean;
  focus?: FocusThread | undefined;
  side: Side.SideView;
  activity: ActivityControl;
  open: readonly CompanionTask[];
  workspace: WorkspaceState | undefined;
  all: boolean;
  target: ThreadSummary | undefined;
  needs: readonly NeedsYouItem[];
  hosts: readonly ThreadSummary[];
  tasks: readonly CompanionTask[];
  plan: CompanionPlan | undefined;
  busy: ActiveTool | undefined;
}) {
  const api = useApi();
  const navigate = useNavigate();
  const [starting, setStarting] = useState(false);
  const [issue, setIssue] = useState<string>();
  const [inside, setInside] = useState(false);
  const sheet = useCompanion((s) => s.sheet);
  const [decided, setDecided] = useState<CompanionSheet>();
  const sized = useCompanion((s) => s.sizes.chat);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const asked = useMemo(() => newestFirst(needs), [needs]);
  const approvals = useMemo(() => asked.filter((item) => item.kind === "approval"), [asked]);
  const others = useMemo(() => asked.filter((item) => item.kind !== "approval"), [asked]);
  const decideStart = sheet?.kind === "decide" ? sheet.start : undefined;
  const toDock =
    sheet?.kind === "decide" &&
    (approvals.some((item) => item.key === decideStart) ||
      (others.length === 0 && approvals.length > 0));
  const sheetThreadId = sheet !== undefined && "threadId" in sheet ? sheet.threadId : undefined;
  const sheetThread = useThreadsStore((s) =>
    sheetThreadId === undefined ? undefined : s.byId[sheetThreadId],
  );
  const workspaces = useWorkspaces();
  const openFull = (threadId?: ThreadId) => {
    if (isCompanionWindow()) {
      leaveCompanion(threadId);
      return;
    }
    leaveCompanion();
    if (threadId !== undefined) void navigate({ to: "/t/$threadId", params: { threadId } });
  };
  const start = () => {
    if (workspace === undefined) return;
    setStarting(true);
    setIssue(undefined);
    void api
      .openOrchestrator({ workspaceId: workspace.workspace.id })
      .catch((error: unknown) =>
        setIssue(errorMessage(error) || "Couldn't start the orchestrator."),
      )
      .finally(() => setStarting(false));
  };
  if (sheet?.kind === "decide" && !toDock && others.length > 0) {
    if (decided !== sheet) setDecided(sheet);
    return <Decide needs={others} opened={sheet} onOpen={openFull} namesWorkspace={all} />;
  }
  if (sheet !== undefined && sheet.kind !== "decide")
    return (
      <Sheet
        sheet={sheet}
        talkTo={orchestratorFor(
          sheetThreadId,
          sheetThreadId === undefined || sheetThread === undefined
            ? {}
            : { [sheetThreadId]: sheetThread },
          workspaces,
          target?.thread.id,
        )}
        tasks={tasks}
        onOpen={openFull}
      />
    );
  const compact = sized !== undefined && (sized.width <= 300 || sized.height <= 240);
  const stack = others.length > 0 && <AskStack needs={others} namesWorkspace={all} />;
  const destinations = workspaces.filter((w) => w.workspace.orchestratorThreadId !== undefined);
  return (
    <section
      data-testid="companion-bubble"
      data-thread-id={target?.thread.id}
      data-pointer-inside={inside || undefined}
      aria-label="Gram companion"
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setInside(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") setInside(false);
      }}
      style={sizedStyle(sized)}
      data-compact={compact || undefined}
      className="companion-glass companion-panel relative flex flex-col"
    >
      <ResizeGrip surface="chat" />
      <div ref={setSlot} className="contents" />
      {!compact && stack}
      <DockRoute
        start={toDock ? decideStart : undefined}
        routed={toDock || (sheet?.kind === "decide" && sheet === decided)}
      />
      <Peek
        stack={compact && stack}
        activity={target === undefined ? activity : undefined}
        topic={workspace?.workspace.name ?? target?.thread.title ?? "Gram"}
        threadId={target?.thread.id}
        needs={needs}
        hosts={hosts}
        tasks={open}
        plan={plan}
        busy={busy}
        working={working}
        icons={
          <>
            <LookingMark />
            <Side.SideChip {...side} />
          </>
        }
      />
      {focus !== undefined && <FocusTop focus={focus} />}
      <div
        className={cn(
          "companion-exchange flex min-h-0 flex-col gap-2 overflow-y-auto empty:hidden",
          sized !== undefined && "flex-1 [contain:size]",
        )}
      >
        {focus !== undefined && target === undefined ? null : target !== undefined ? (
          <Exchange
            key={target.thread.id}
            sized={sized !== undefined}
            summary={target}
            onOpen={openFull}
            focused={focus !== undefined}
          />
        ) : workspace !== undefined ? (
          <div className="flex flex-col items-start gap-2 text-body text-muted-foreground">
            <span>No orchestrator runs in {workspace.workspace.name} yet.</span>
            <Button size="sm" disabled={starting} onClick={start}>
              Start orchestrator
            </Button>
            {issue !== undefined && <FormError message={issue} />}
          </div>
        ) : (
          <NoOne />
        )}
      </div>
      <CompanionApprovalDock
        approvals={approvals}
        chat={target?.thread.id}
        namesWorkspace={all}
        onOpen={openFull}
      />
      {target !== undefined && (
        <AskSlot value={slot}>
          <Say
            key={`${target.thread.id}:${target.thread.createdAt}`}
            summary={target}
            label={focus === undefined ? undefined : `Ask about your ${focus.source.name} work`}
            tools={
              !activity.inPanel && (
                <ActivityTool
                  activity={activity}
                  threadId={target.thread.id}
                  working={working}
                  plan={plan}
                  tasks={open}
                />
              )
            }
            to={
              focus === undefined && all && workspace !== undefined && destinations.length > 1
                ? {
                    current: workspace.workspace.id,
                    choices: destinations.map((w) => ({
                      id: w.workspace.id,
                      name: w.workspace.name,
                    })),
                  }
                : undefined
            }
          />
        </AskSlot>
      )}
      {focus !== undefined && <FocusBottom focus={focus} />}
    </section>
  );
}

function DockRoute({ start, routed }: { start: string | undefined; routed: boolean }) {
  useExternalSync(() => {
    if (!routed) return;
    if (start !== undefined) bringToFront(start);
    useCompanion.getState().showSheet(undefined);
  }, [start, routed]);
  return null;
}

const withReceipts = <
  M extends { readonly metadata?: { readonly createdAt?: number } | undefined },
>(
  history: readonly M[],
  receipts: readonly DockReceipt[],
): ({ readonly message: M } | { readonly receipt: DockReceipt })[] => {
  const rows: ({ readonly message: M } | { readonly receipt: DockReceipt })[] = [];
  const left = receipts.toSorted((a, b) => a.at - b.at);
  for (const [index, message] of history.entries()) {
    rows.push({ message });
    const after = history[index + 1]?.metadata?.createdAt;
    if (after === undefined) continue;
    while (left[0] !== undefined && left[0].at < after) {
      rows.push({ receipt: left[0] });
      left.shift();
    }
  }
  for (const receipt of left) rows.push({ receipt });
  return rows;
};

const useHistory = (threadId: ThreadId, focused: boolean) => {
  const messages = useThreadFeed(threadId, (s) => s.messages);
  return focused ? withoutFocusControl(historyOf(messages)) : historyOf(messages);
};

function Exchange({
  sized,
  summary,
  onOpen,
  focused = false,
}: {
  focused?: boolean;
  sized: boolean;
  summary: ThreadSummary;
  onOpen: (threadId?: ThreadId) => void;
}) {
  const threadId = summary.thread.id;
  const history = useHistory(threadId, focused);
  const receipts = useDockReceipts(threadId);
  const rows = useMemo(() => withReceipts(history, receipts), [history, receipts]);
  const lastReply = history.findLast((message) => message.role === "assistant");
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useChatFollow(scroller);
  return (
    <>
      <div
        ref={scroller}
        data-testid="companion-history"
        className={cn(
          "flex flex-col gap-2 overflow-y-auto overscroll-contain text-body leading-relaxed [overflow-anchor:none]",
          sized ? "min-h-0 flex-1" : "max-h-104",
        )}
      >
        {rows.map((row) => {
          if ("receipt" in row)
            return <DockReceiptLine key={row.receipt.key} receipt={row.receipt} />;
          const { message } = row;
          return message.role === "user" ? (
            <OwnMessage key={message.id} message={message} />
          ) : (
            <div
              key={message.id}
              className="flex shrink-0 flex-col gap-1.5"
              data-testid={message === lastReply ? "companion-reply" : undefined}
              data-reply
            >
              {textOf(message) !== "" && <Markdown mode="static">{textOf(message)}</Markdown>}
              {message === lastReply && textOf(message).length > LONG_REPLY && (
                <button
                  type="button"
                  data-testid="companion-read-reply"
                  onClick={() =>
                    useCompanion.getState().showSheet({
                      kind: "reply",
                      threadId,
                      messageId: message.id,
                      title: firstLine(textOf(message)),
                    })
                  }
                  className="cursor-pointer self-start rounded-md text-meta text-link outline-none hover:underline focus-visible:focus-ring"
                >
                  Read in full
                </button>
              )}
              {sharedIn(message).map((shared, index) => (
                <SharedCard key={index} threadId={threadId} shared={shared} onOpen={onOpen} />
              ))}
            </div>
          );
        })}
      </div>
      <Newest follow={follow} />
    </>
  );
}

const LONG_REPLY = 700;

const firstLine = (text: string): string => {
  const line = text.split("\n").find((each) => each.trim() !== "") ?? "Reply";
  return excerpt(line.replace(/[*_`#>]/gu, "").trim(), 60);
};

function OwnMessage({ message }: { message: GramUIMessage }) {
  const [whole, setWhole] = useState(false);
  const text = textOf(message);
  const answer = answerIn(text);
  const files = message.parts.flatMap((part) =>
    part.type === "file" ? [part.filename ?? part.url.split("/").pop() ?? part.url] : [],
  );
  const screen = message.parts.find((part) => part.type === "data-screen")?.data;
  return (
    <div data-own className="flex shrink-0 flex-col gap-0.5">
      <div
        data-testid="companion-own"
        className="companion-inset flex max-w-[85%] shrink-0 flex-col gap-1 self-end rounded-lg px-2 py-1 text-meta text-muted-foreground"
      >
        {text !== "" && (
          <button
            type="button"
            aria-expanded={whole}
            onClick={() => setWhole(!whole)}
            className={cn(
              "cursor-pointer text-left whitespace-pre-wrap outline-none focus-visible:focus-ring",
              !whole && "line-clamp-4",
            )}
          >
            {answer === undefined ? text : `Answered: ${answer}`}
          </button>
        )}
        {files.length > 0 && (
          <ul aria-label="Attached files" className="flex flex-wrap gap-1">
            {files.map((name, index) => (
              <li
                key={`${name}:${index}`}
                className="max-w-40 truncate rounded-md border border-edge px-1.5 font-mono text-meta"
              >
                {name}
              </li>
            ))}
          </ul>
        )}
      </div>
      {screen !== undefined && <ScreenNote screen={screen} />}
    </div>
  );
}
