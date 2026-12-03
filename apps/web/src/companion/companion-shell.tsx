import type { GramUIMessage, ThreadId, ThreadSummary, WorkspaceState } from "@gram/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";

import { useApi } from "@/api/context";
import { useExternalSync, useLatest, useSubscription } from "@/lib/effects";
import { useDebounced } from "@/lib/timers";
import { Markdown } from "@/components/ai-elements/markdown";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { newestFirst, type NeedsYouItem } from "@/orchestration/needs-you-items";
import { StatusDot } from "@/orchestration/status-dot";
import { useNeedsYouList } from "@/orchestration/use-needs-you";
import { useOrchestratorLedgers, useWorkspaces } from "@/orchestration/use-orchestration";
import { useThreadFeed } from "@/stores/feeds";
import { useThreadsStore } from "@/stores/threads";

import { useAwareness, useAwarenessSync } from "./companion-awareness";
import { CompanionPresence } from "./companion-avatar";
import { AskSlot, AskStack } from "./companion-asks";
import { CompanionIcon } from "./companion-glyphs";
import { LookingMark, ScreenNote } from "./companion-look";
import { SharedCard, sharedIn } from "./companion-cards";
import { useCompanionDocument } from "./companion-customize";
import { Decide } from "./companion-decide";
import { withoutFocusControl } from "./companion-focus";
import { FocusBottom, FocusTop } from "./companion-focus-slot";
import { useFocusThread, type FocusThread } from "./companion-focus-thread";
import { ResizeGrip, sizedStyle } from "./companion-resize";
import { Sheet } from "./companion-sheet";
import * as Side from "./companion-side";
import { ActivityTool, Peek } from "./companion-peek";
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
  withEndings,
  excerpt,
  answerIn,
  replyKey,
  type ActiveTool,
  type CompanionPlan,
  type CompanionTask,
} from "./companion-model";
import { followStoredCompanion, openTask, useCompanion } from "./companion-store";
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
 * Companion mode: the whole window is a round avatar in its corner, and a small bubble with one
 * input and the latest reply. It talks to the workspace's orchestrator, which runs its workers as
 * ever; asks, approvals and threads an embedding host started show as compact cards.
 */
export function CompanionShell({ windowed = false }: { windowed?: boolean }) {
  useAwarenessSync();
  const scope = useCompanionScope();
  const workspace = scope.target;
  const all = useThreadsStore((s) => s.byId);
  const params: { threadId?: ThreadId } = useParams({ strict: false });
  const routeThread = params.threadId;
  const summaries = useMemo(() => Object.values(all), [all]);
  const focusId = useCompanion((s) => s.focus);
  const source = useCompanion((s) => s.focuses.find((f) => f.id === s.focus));
  const homeId =
    workspace?.workspace.orchestratorThreadId ??
    (workspace === undefined
      ? routeThread !== undefined && all[routeThread] !== undefined
        ? routeThread
        : latestThread(summaries)
      : undefined);
  const focus = useFocusThread(source, homeId === undefined ? undefined : all[homeId]?.thread);
  const threadId = focus === undefined ? homeId : focus.threadId;
  const allNeeds = useNeedsYouList().items;
  const needs = useMemo(() => scopedNeeds(allNeeds, scope), [allNeeds, scope]);
  const target = threadId === undefined ? undefined : all[threadId];
  const followedIds = useMemo(() => scope.followed.map((w) => w.workspace.id), [scope.followed]);
  const watched = useMemo(
    () =>
      summaries.filter(
        (s) =>
          s.thread.id === threadId ||
          (s.thread.workspaceId !== undefined && followedIds.includes(s.thread.workspaceId)) ||
          (s.thread.conversations?.length ?? 0) > 0,
      ),
    [summaries, threadId, followedIds],
  );
  const state = avatarState(target, watched);
  const ledgers = useOrchestratorLedgers(followedIds);
  const ledger = workspace === undefined ? undefined : ledgers.get(workspace.workspace.id);
  const dismissed = useCompanion((s) => s.dismissed);
  const tasks = useMemo(() => scopedTasks(ledgers, scope), [ledgers, scope]);
  const others = useMemo(
    () =>
      scope.all
        ? scope.followed.flatMap(({ workspace: each }) => {
            const orchestrator = each.orchestratorThreadId;
            if (orchestrator === undefined) return [];
            const status = all[orchestrator]?.status;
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
    [scope, all],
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

  useTrayWorkspaces(windowed, currentChoice(scope, focusId));
  useCompanionCommands(windowed);
  useSubscription(() => followStoredCompanion(), []);
  useSubscription(() => followStoredSkins(), []);

  useCompanionDocument(windowed);
  const looking = useAwareness((s) => s.looking);
  const screen = Side.useSharedScreen();
  const side = { ...Side.useSideView(screen), screen };

  return (
    <div
      data-testid="companion"
      data-windowed={windowed || undefined}
      data-looking={looking || undefined}
      className="relative h-dvh w-full overflow-hidden text-foreground"
    >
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
        beside={<Side.SidePanel {...side} talkTo={target?.thread.id} tasks={tasks} />}
        panel={
          <Bubble
            workspace={workspace}
            all={scope.all}
            target={target}
            needs={needs}
            hosts={hostThreads(summaries)}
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
    </div>
  );
}

function Bubble({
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
  const [talk, setTalk] = useState(false);
  const [inside, setInside] = useState(false);
  const [left, setLeft] = useState(false);
  const [atNewest, setAtNewest] = useState(true);
  const fold = useDebounced(talk && left && atNewest, FOLD_MS);
  if (fold && talk && left && atNewest) setTalk(false);
  const toggleTalk = () => {
    setTalk(!talk);
    setLeft(false);
    setAtNewest(true);
  };
  const sheet = useCompanion((s) => s.sheet);
  const sized = useCompanion((s) => s.sizes.chat);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const asked = useMemo(() => newestFirst(needs), [needs]);
  const byId = useThreadsStore((s) => s.byId);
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
    void api
      .openOrchestrator({ workspaceId: workspace.workspace.id })
      .catch((error: unknown) => console.error("companion: start orchestrator", error))
      .finally(() => setStarting(false));
  };
  if (sheet?.kind === "decide" && needs.length > 0)
    return <Decide needs={asked} start={sheet.start} onOpen={openFull} namesWorkspace={all} />;
  if (sheet !== undefined && sheet.kind !== "decide")
    return (
      <Sheet
        sheet={sheet}
        talkTo={orchestratorFor(
          "threadId" in sheet ? sheet.threadId : undefined,
          byId,
          workspaces,
          target?.thread.id,
        )}
        tasks={tasks}
        onOpen={openFull}
      />
    );
  return (
    <section
      data-testid="companion-bubble"
      data-thread-id={target?.thread.id}
      data-pointer-inside={inside || undefined}
      aria-label="Gram companion"
      data-talk={talk || undefined}
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse") return;
        setInside(true);
        setLeft(false);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== "mouse") return;
        setInside(false);
        setLeft(true);
      }}
      style={
        talk || target === undefined
          ? sizedStyle(sized)
          : sized === undefined
            ? undefined
            : { width: sized.width, maxWidth: "none" }
      }
      className="companion-glass companion-panel relative flex max-h-[min(36rem,calc(100dvh-6rem))] w-85 max-w-full flex-col gap-2 p-3 pt-1.5"
    >
      {(talk || target === undefined) && <ResizeGrip surface="chat" />}
      <div ref={setSlot} className="contents" />
      <AskStack needs={asked} namesWorkspace={all} />
      <Peek
        threadId={target?.thread.id}
        needs={needs}
        hosts={hosts}
        tasks={open}
        plan={plan}
        busy={busy}
        working={working}
        icons={
          <>
            {target !== undefined && (
              <ReplyIcon
                threadId={target.thread.id}
                focused={focus !== undefined}
                talk={talk}
                onToggle={toggleTalk}
              />
            )}
            <LookingMark />
            <Side.SideChip {...side} />
          </>
        }
      />
      {focus !== undefined && <FocusTop focus={focus} />}
      <div
        className={cn(
          "flex min-h-0 flex-col gap-2 overflow-y-auto empty:hidden",
          sized !== undefined && (talk || target === undefined) && "flex-1",
        )}
      >
        {focus !== undefined && target === undefined ? null : target !== undefined ? (
          talk && (
            <Exchange
              sized={sized !== undefined}
              summary={target}
              onAtNewest={setAtNewest}
              onOpen={openFull}
              tasks={tasks}
              focused={focus !== undefined}
            />
          )
        ) : workspace !== undefined ? (
          <div className="flex flex-col items-start gap-2 text-body text-muted-foreground">
            <span>No orchestrator runs in {workspace.workspace.name} yet.</span>
            <Button size="sm" disabled={starting} onClick={start}>
              Start orchestrator
            </Button>
          </div>
        ) : (
          <span className="text-body text-muted-foreground">
            Add a workspace in full Gram to talk to it here.
          </span>
        )}
      </div>
      {target !== undefined && (
        <AskSlot value={slot}>
          <Say
            key={target.thread.id}
            summary={target}
            placeholder={
              focus === undefined ? undefined : `Ask about your ${focus.source.name} work…`
            }
            tools={
              <>
                <TalkTool threadId={target.thread.id} talk={talk} onToggle={toggleTalk} />
                <ActivityTool
                  threadId={target.thread.id}
                  working={working}
                  plan={plan}
                  tasks={open}
                />
              </>
            }
            to={
              focus === undefined && all && workspace !== undefined
                ? {
                    current: workspace.workspace.id,
                    choices: workspaces
                      .filter((w) => w.workspace.orchestratorThreadId !== undefined)
                      .map((w) => ({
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

const FOLD_MS = 900;

const useHistory = (threadId: ThreadId, focused: boolean) => {
  const messages = useThreadFeed(threadId, (s) => s.messages);
  return focused ? withoutFocusControl(historyOf(messages)) : historyOf(messages);
};

function ReplyIcon({
  threadId,
  focused,
  talk,
  onToggle,
}: {
  threadId: ThreadId;
  focused: boolean;
  talk: boolean;
  onToggle: () => void;
}) {
  const key = replyKey(threadId, useHistory(threadId, focused));
  const fresh = useCompanion((s) => key !== undefined && !s.seen.includes(key));
  useExternalSync(() => {
    if (talk && fresh && key !== undefined) useCompanion.getState().see([key]);
  }, [talk, fresh, key]);
  if (!fresh && !talk) return null;
  return (
    <CompanionIcon
      kind="reply"
      label={talk ? "Fold the talk" : "New reply"}
      mark={fresh && !talk ? "new" : undefined}
      pressed={talk}
      testId="companion-reply-icon"
      onClick={onToggle}
    />
  );
}

function TalkTool({
  threadId,
  talk,
  onToggle,
}: {
  threadId: ThreadId;
  talk: boolean;
  onToggle: () => void;
}) {
  const any = useThreadFeed(threadId, (s) => s.messages.length > 0);
  if (!any) return null;
  return (
    <CompanionIcon
      kind="reply"
      label={talk ? "Fold the talk" : "Show the talk"}
      pressed={talk}
      testId="companion-talk"
      onClick={onToggle}
      className="companion-tool"
    />
  );
}

function Exchange({
  sized,
  summary,
  onAtNewest,
  onOpen,
  tasks,
  focused = false,
}: {
  focused?: boolean;
  tasks: readonly CompanionTask[];
  sized: boolean;
  summary: ThreadSummary;
  onAtNewest: (atNewest: boolean) => void;
  onOpen: (threadId?: ThreadId) => void;
}) {
  const threadId = summary.thread.id;
  const history = useHistory(threadId, focused);
  const lastReply = history.findLast((message) => message.role === "assistant");
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const reportNewest = useLatest(onAtNewest);
  useSubscription(() => {
    const element = scroller.current;
    if (element === null) return undefined;
    const toEnd = () => {
      if (!pinned.current) return;
      element.scrollTop = newestReplyTop(element) ?? element.scrollHeight;
    };
    const onScroll = () => {
      const at = element.scrollHeight - element.scrollTop - element.clientHeight < 8;
      if (at !== pinned.current) reportNewest.current(at);
      pinned.current = at;
    };
    const observer = new ResizeObserver(toEnd);
    const watchAll = () => {
      for (const child of element.children) observer.observe(child);
      toEnd();
    };
    const added = new MutationObserver(() => {
      pinned.current = true;
      watchAll();
    });
    added.observe(element, { childList: true });
    element.addEventListener("scroll", onScroll, { passive: true });
    watchAll();
    return () => {
      observer.disconnect();
      added.disconnect();
      element.removeEventListener("scroll", onScroll);
    };
  }, [reportNewest]);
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
        {withEndings(history, tasks).map((row) => {
          if (row.kind === "ending")
            return <EndingLine key={`end:${row.task.id}`} task={row.task} />;
          const message = row.message;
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
    </>
  );
}

const LONG_REPLY = 700;

const firstLine = (text: string): string => {
  const line = text.split("\n").find((each) => each.trim() !== "") ?? "Reply";
  return excerpt(line.replace(/[*_`#>]/gu, "").trim(), 60);
};

const newestReplyTop = (scroller: HTMLElement): number | undefined => {
  const last = scroller.lastElementChild;
  if (!(last instanceof HTMLElement) || last.dataset["reply"] === undefined) return undefined;
  if (last.offsetHeight <= scroller.clientHeight) return undefined;
  return (
    scroller.scrollTop + last.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 4
  );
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
    <div className="flex shrink-0 flex-col gap-0.5">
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

const ENDING_WORD = {
  done: "done",
  failed: "failed",
  doing: "",
  needs: "",
} as const;

function EndingLine({ task }: { task: CompanionTask }) {
  const word = task.blocked === true ? "blocked" : ENDING_WORD[task.phase];
  return (
    <button
      type="button"
      data-testid="companion-ending"
      data-phase={task.phase}
      onClick={() => openTask(task)}
      className="flex min-w-0 shrink-0 cursor-pointer items-center gap-1.5 self-start rounded-md text-left text-meta text-subtle hover:text-muted-foreground"
    >
      <StatusDot state={task.phase === "failed" ? "error" : "done"} still />
      <span className="truncate">
        {task.title} · {word}
        {task.line === undefined ? "" : ` · ${excerpt(task.line, 70)}`}
      </span>
    </button>
  );
}
