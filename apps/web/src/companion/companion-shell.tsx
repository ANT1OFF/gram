import type {
  GramUIMessage,
  ThreadId,
  ThreadSummary,
  UserInput,
  WorkspaceState,
} from "@gram/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { ArrowUp, Plus } from "lucide-react";
import { useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";

import { useApi } from "@/api/context";
import { useLatest, useLayoutSync, useMountEffect, useSubscription } from "@/lib/effects";
import { useDebounced } from "@/lib/timers";
import { Markdown } from "@/components/ai-elements/markdown";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { AttachmentChips } from "@/composer/attachment-chips";
import { useAttachments } from "@/composer/use-attachments";
import type { NeedsYouItem } from "@/orchestration/needs-you-items";
import { StatusDot } from "@/orchestration/status-dot";
import { useNeedsYouList } from "@/orchestration/use-needs-you";
import { useOrchestratorLedgers, useWorkspaces } from "@/orchestration/use-orchestration";
import { useThreadFeed } from "@/stores/feeds";
import { useThreadsStore } from "@/stores/threads";

import { CompanionPresence } from "./companion-avatar";
import { SharedCard, sharedIn } from "./companion-cards";
import { useCompanionDocument } from "./companion-customize";
import { Decide } from "./companion-decide";
import { withoutFocusControl } from "./companion-focus";
import { FocusBottom, FocusTop } from "./companion-focus-slot";
import { useFocusThread, type FocusThread } from "./companion-focus-thread";
import { ResizeGrip, sizedStyle } from "./companion-resize";
import { Sheet } from "./companion-sheet";
import * as Side from "./companion-side";
import { Peek } from "./companion-peek";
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
  type ActiveTool,
  type CompanionPlan,
  type CompanionTask,
} from "./companion-model";
import { followStoredCompanion, openTask, useCompanion } from "./companion-store";
import { followStoredSkins } from "./skin-store";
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

  useTrayWorkspaces(windowed, currentChoice(scope, focusId));
  useSubscription(() => followStoredCompanion(), []);
  useSubscription(() => followStoredSkins(), []);

  useCompanionDocument(windowed);
  const screen = Side.useSharedScreen();
  const side = { ...Side.useSideView(screen), screen };

  return (
    <div
      data-testid="companion"
      data-windowed={windowed || undefined}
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
  focus,
  side,
}: {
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
  const [expanded, setExpanded] = useState(false);
  const [inside, setInside] = useState(false);
  const [atNewest, setAtNewest] = useState(true);
  const shrink = useDebounced(expanded && !inside && atNewest, SHRINK_MS);
  if (shrink && expanded && !inside && atNewest) setExpanded(false);
  const sheet = useCompanion((s) => s.sheet);
  const sized = useCompanion((s) => s.sizes.chat);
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
    return <Decide needs={needs} start={sheet.start} onOpen={openFull} namesWorkspace={all} />;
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
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setInside(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") setInside(false);
      }}
      style={sizedStyle(sized)}
      className="companion-glass companion-panel relative flex max-h-[min(36rem,calc(100dvh-6rem))] w-85 max-w-full flex-col gap-2 p-3 pt-1.5"
    >
      <ResizeGrip surface="chat" />
      <Side.SideChip {...side} />
      <Peek
        threadId={target?.thread.id}
        needs={needs}
        hosts={hosts}
        tasks={open}
        plan={plan}
        busy={busy}
      />
      {focus !== undefined && <FocusTop focus={focus} />}
      <div
        className={cn(
          "flex min-h-0 flex-col gap-2 overflow-y-auto",
          sized !== undefined && "flex-1",
        )}
      >
        {focus !== undefined && target === undefined ? null : target !== undefined ? (
          <Exchange
            sized={sized !== undefined}
            summary={target}
            expanded={expanded}
            onExpand={() => setExpanded(true)}
            onAtNewest={setAtNewest}
            onOpen={openFull}
            tasks={tasks}
            focused={focus !== undefined}
          />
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
        <Say
          key={target.thread.id}
          summary={target}
          placeholder={
            focus === undefined ? undefined : `Ask about your ${focus.source.name} work…`
          }
          to={
            focus === undefined && all && workspace !== undefined
              ? {
                  current: workspace.workspace.id,
                  choices: workspaces
                    .filter((w) => w.workspace.orchestratorThreadId !== undefined)
                    .map((w) => ({ id: w.workspace.id, name: w.workspace.name })),
                }
              : undefined
          }
        />
      )}
      {focus !== undefined && <FocusBottom focus={focus} />}
    </section>
  );
}

const SHRINK_MS = 600;

function Exchange({
  sized,
  summary,
  expanded,
  onExpand,
  onAtNewest,
  onOpen,
  tasks,
  focused = false,
}: {
  focused?: boolean;
  tasks: readonly CompanionTask[];
  sized: boolean;
  summary: ThreadSummary;
  expanded: boolean;
  onExpand: () => void;
  onAtNewest: (atNewest: boolean) => void;
  onOpen: (threadId?: ThreadId) => void;
}) {
  const threadId = summary.thread.id;
  const messages = useThreadFeed(threadId, (s) => s.messages);
  const history = focused ? withoutFocusControl(historyOf(messages)) : historyOf(messages);
  const lastReply = history.findLast((message) => message.role === "assistant");
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const reportNewest = useLatest(onAtNewest);
  const settling = useRef(false);
  const wasExpanded = useRef(expanded);
  useLayoutSync(() => {
    const element = scroller.current;
    const shrinking = wasExpanded.current && !expanded;
    wasExpanded.current = expanded;
    if (!shrinking || element === null) return;
    pinned.current = true;
    settling.current = getComputedStyle(element)
      .transitionDuration.split(",")
      .some((each) => Number.parseFloat(each) > 0);
    element.scrollTop = element.scrollHeight;
  }, [expanded]);
  useSubscription(() => {
    const element = scroller.current;
    if (element === null) return undefined;
    const toEnd = () => {
      if (!pinned.current && !settling.current) return;
      element.scrollTop = newestReplyTop(element) ?? element.scrollHeight;
    };
    const settled = () => {
      settling.current = false;
      toEnd();
    };
    const onScroll = () => {
      if (settling.current) return;
      const at = element.scrollHeight - element.scrollTop - element.clientHeight < 8;
      if (at !== pinned.current) reportNewest.current(at);
      pinned.current = at;
    };
    const observer = new ResizeObserver(toEnd);
    const box = new ResizeObserver(() => {
      if (settling.current) toEnd();
    });
    box.observe(element);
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
    element.addEventListener("transitionend", settled);
    watchAll();
    return () => {
      observer.disconnect();
      box.disconnect();
      added.disconnect();
      element.removeEventListener("scroll", onScroll);
      element.removeEventListener("transitionend", settled);
    };
  }, [reportNewest]);
  return (
    <>
      <div
        ref={scroller}
        data-testid="companion-history"
        data-expanded={expanded || undefined}
        onWheel={sized ? undefined : onExpand}
        className={cn(
          "flex flex-col gap-2 overflow-y-auto overscroll-contain text-body leading-relaxed [overflow-anchor:none] transition-[max-height] duration-(--dur-move-base) ease-in-out motion-reduce:transition-none",
          sized ? "min-h-0 flex-1" : expanded ? "max-h-104" : "max-h-48",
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
  return (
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
  );
}

const ENDING_WORD = { done: "done", failed: "failed", doing: "", needs: "" } as const;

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

interface SayTo {
  readonly current: string;
  readonly choices: readonly { readonly id: string; readonly name: string }[];
}

function Say({
  summary,
  to,
  placeholder = "Message the orchestrator…",
}: {
  summary: ThreadSummary;
  to?: SayTo | undefined;
  placeholder?: string | undefined;
}) {
  const api = useApi();
  const setSendTo = useCompanion((s) => s.setSendTo);
  const [text, setText] = useState("");
  const setListening = useCompanion((s) => s.setListening);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const attachments = useAttachments({ threadId: summary.thread.id });
  useMountEffect(() => input.current?.focus({ preventScroll: true }));
  const ready = attachments.ready;
  const canSend = !attachments.uploading && (text.trim() !== "" || ready.length > 0);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSend) return;
    const message = text.trim();
    const sent: UserInput = {
      text: message,
      ...(ready.length > 0 ? { attachments: ready } : {}),
    };
    setText("");
    setListening(false);
    attachments.clear();
    if (to !== undefined) setSendTo(to.current);
    const going =
      summary.status === "running"
        ? api.steer(summary.thread.id, sent)
        : api.send(summary.thread.id, sent);
    void going.catch((error: unknown) => {
      console.error("companion: send", error);
      setText(message);
      if (sent.attachments !== undefined) attachments.adopt(sent.attachments);
    });
  };
  const onDrop = (event: DragEvent<HTMLFormElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    attachments.add(event.dataTransfer.files);
  };
  return (
    <form
      onSubmit={submit}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={onDrop}
      className="companion-inset flex flex-col gap-1.5 rounded-xl p-1"
    >
      {to !== undefined && (
        <label className="flex items-center gap-1.5 px-2 pt-1 text-meta text-muted-foreground">
          <span>To</span>
          <select
            data-testid="companion-send-to"
            value={to.current}
            onChange={(event) => setSendTo(event.target.value)}
            className="min-w-0 truncate rounded-xs bg-transparent font-medium text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {to.choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <AttachmentChips
        items={attachments.items}
        onRemove={attachments.remove}
        className="px-1 pt-1"
      />
      <div className="flex items-end gap-1">
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          data-testid="companion-file-input"
          onChange={(event) => {
            if (event.target.files !== null) attachments.add(event.target.files);
            event.target.value = "";
          }}
        />

        <label className="sr-only" htmlFor="companion-input">
          {placeholder.replace(/…$/u, "")}
        </label>
        <textarea
          id="companion-input"
          ref={input}
          rows={1}
          autoComplete="off"
          aria-label={placeholder.replace(/…$/u, "")}
          placeholder={placeholder}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setListening(event.target.value.trim() !== "");
          }}
          onFocus={() => setListening(text.trim() !== "")}
          onBlur={() => setListening(false)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
          onPaste={(event) => {
            if (attachments.add(event.clipboardData.files)) event.preventDefault();
          }}
          className="max-h-24 min-w-0 flex-1 resize-none self-center bg-transparent py-1 text-body leading-snug outline-none [field-sizing:content] placeholder:text-subtle"
        />
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="order-first rounded-full"
          aria-label="Attach files"
          data-testid="companion-attach"
          onClick={() => picker.current?.click()}
        >
          <Plus />
        </Button>
        <Button
          type="submit"
          size="icon-sm"
          className="rounded-full"
          aria-label="Send"
          disabled={!canSend}
        >
          <ArrowUp />
        </Button>
      </div>
    </form>
  );
}
