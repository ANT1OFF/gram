import {
  COMPANION_STATE_PRIORITY,
  type CompanionState,
  type CompanionToolKind,
  type GramUIMessage,
  type OrchestratorLedger,
  type ThreadId,
  type ThreadPlan,
  type ThreadSummary,
  type WorkerLedgerEntry,
  wordsOf,
  wordsToPerson,
} from "@gram/contracts";

import { isToolPart, toolNameOf, toolPhase, type AnyToolPart } from "@/thread/parts";
import { stepLabel } from "@/thread/tool-group-model";
import { withoutOpenItems } from "./open-items";

/** What the threads alone say: its own thread failed, something it watches runs, or rest. */
export type AvatarMood = "idle" | "working" | "error";

/**
 * The one state the avatar shows: `gram.companion-skin/2`'s state input. When several hold,
 * error outranks needs, then reply, then working (`COMPANION_STATE_PRIORITY`).
 */
export type AvatarState = CompanionState;

/** What the tool under way is, for the avatar's glyph. */
export type ToolKind = CompanionToolKind;

/** What every renderer is given: the state, and the window's own signals beside it. */
export interface AvatarSignals {
  readonly state: AvatarState;
  /** The pointer is over the icon, or the keyboard is on it. */
  readonly hover: boolean;
  /** The dropdown's input has focus and words in it. */
  readonly listening: boolean;
  readonly tool: ToolKind | "none";
}

/** One-shot cues a renderer plays: a blink from Gram's timer, a pop when a reply or ask lands. */
export type AvatarTrigger = "blink" | "pop";

/** A state or signal shown on its own, as the Settings preview lays them out. */
export type AvatarPose = AvatarState | "hover" | "listening";

/** Every pose, in the order the Settings preview shows them. */
export const AVATAR_POSES: readonly AvatarPose[] = [
  "idle",
  "hover",
  "listening",
  "working",
  "needs",
  "reply",
  "error",
];

/** The signals that draw `pose` alone, for previews. */
export const signalsOfPose = (pose: AvatarPose): AvatarSignals => ({
  state: pose === "hover" || pose === "listening" ? "idle" : pose,
  hover: pose === "hover",
  listening: pose === "listening",
  tool: pose === "working" ? "terminal" : "none",
});

/** The state to show when what holds is `mood`, an ask (`asks`) and a reply on show (`replying`). */
export function companionState({
  mood,
  asks,
  replying,
}: {
  readonly mood: AvatarMood;
  readonly asks: boolean;
  readonly replying: boolean;
}): AvatarState {
  const holds: Record<AvatarState, boolean> = {
    error: mood === "error",
    needs: asks,
    reply: replying,
    working: mood === "working",
    idle: true,
  };
  return COMPANION_STATE_PRIORITY.find((state) => holds[state]) ?? "idle";
}

/** A pop plays when the state turns to a reply or an ask, not while one stays. */
export const popsOn = (before: AvatarState, now: AvatarState): boolean =>
  now !== before && (now === "reply" || now === "needs");

/** The shortest and longest wait between blinks: a still face with a blink now and then. */
export const BLINK_MS = { min: 4000, max: 9000 } as const;

/** The wait before the next blink, `random` in [0, 1). */
export const nextBlinkDelay = (random: number): number =>
  Math.round(BLINK_MS.min + random * (BLINK_MS.max - BLINK_MS.min));

export interface ActiveTool {
  readonly kind: ToolKind;
  /** The step in a few words, as the transcript's collapsed line names it. */
  readonly label: string;
  /** It waits on the person rather than working. */
  readonly waiting?: true;
}

/** The avatar's mood: its own thread failed, or something it watches runs, or it rests. */
export function avatarState(
  own: Pick<ThreadSummary, "status"> | undefined,
  threads: readonly Pick<ThreadSummary, "status">[],
): AvatarMood {
  if (own?.status === "error") return "error";
  if (threads.some((t) => t.status === "running" || t.status === "starting")) return "working";
  return "idle";
}

/** Whether anything waits on the person: an ask in Needs you, or a thread held at an approval. */
export const needsPerson = (
  threads: readonly Pick<ThreadSummary, "status">[],
  needsYou: number,
): boolean =>
  needsYou > 0 || threads.some((t) => t.status === "needsApproval" || t.status === "needsInput");

/**
 * What the orchestrator's workers are doing, for the hint: how many run, and what the first of
 * them is at ("2 workers · Running tests"). Nothing while none runs.
 */
export function workersLine(
  threads: readonly ThreadSummary[],
  own: ThreadId | undefined,
): ActiveTool | undefined {
  const running = threads.filter(
    (t) => t.thread.id !== own && (t.status === "running" || t.status === "starting"),
  );
  if (running.length === 0) return undefined;
  const count = `${running.length} worker${running.length === 1 ? "" : "s"}`;
  const doing = running.find((t) => t.activity !== undefined && t.activity.trim() !== "")?.activity;
  return {
    kind: "worker",
    label: doing === undefined ? `${count} · working` : `${count} · ${doing}`,
  };
}

export const textOf = (message: GramUIMessage): string =>
  withoutOpenItems(
    message.parts
      .flatMap((part) => wordsOf(part) ?? [])
      .join("\n\n")
      .trim(),
  );

const fromGram = (message: GramUIMessage): boolean =>
  message.metadata?.author === "server" ||
  message.parts.some((part) => part.type.startsWith("data-") && part.type !== "data-screen");

/**
 * The person's last words and the agent's reply to them, which is all the bubble shows. What the
 * agent posted after a notice from Gram (a worker's report, a wake) answers that, not the person.
 */
export function lastExchange(messages: readonly GramUIMessage[]): {
  readonly asked: string | undefined;
  readonly reply: string | undefined;
  readonly replyId?: string;
} {
  let reply: { text: string; id: string } | undefined;
  const saidBy = wordsToPerson(messages);
  const found = (asked: string | undefined) =>
    reply === undefined
      ? { asked, reply: undefined }
      : { asked, reply: reply.text, replyId: reply.id };
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "user") {
      if (fromGram(message)) {
        reply = undefined;
        continue;
      }
      const text = textOf(message);
      if (text === "") continue;
      return found(text);
    }
    const text = withoutOpenItems(saidBy(message));
    if (text !== "") reply ??= { text, id: message.id };
  }
  return { asked: undefined, reply: undefined };
}

const kindOf = (tool: string): ToolKind => {
  if (/spawn_worker|send_message|message_orchestrator|code_(threads|workers|projects)/u.test(tool))
    return "worker";
  if (/^(Bash|BashOutput|exec|shell)$|command/u.test(tool)) return "terminal";
  if (/^(Grep|Glob|search)|_search|find/u.test(tool)) return "search";
  if (/^(Read|Write|Edit|MultiEdit|NotebookEdit)$|file/u.test(tool)) return "file";
  if (/Web|browser_|fetch|navigate/u.test(tool)) return "web";
  return "other";
};

/** The call still running in the latest turn, or `undefined` when none is. */
export function activeTool(messages: readonly GramUIMessage[]): ActiveTool | undefined {
  const last = messages.at(-1);
  if (last === undefined || last.role !== "assistant") return undefined;
  const running = last.parts.filter(isToolPart).findLast((part: AnyToolPart) => {
    const phase = toolPhase(
      part.state,
      part.state === "output-error" ? part.errorText : undefined,
      part.state === "output-available" && part.preliminary === true,
    );
    return phase === "running" || phase === "pending";
  });
  if (running === undefined) return undefined;
  const kind = kindOf(toolNameOf(running));
  if (running.state === "input-streaming") return { kind, label: "Working…" };
  return { kind, label: stepLabel(running) };
}

/**
 * Threads a host started for the person, or owns a conversation of (`Thread.conversations`): what
 * an embedding host's service calls and chat apps make through `/embed/v1/thread-starts`. Live
 * first, most recent first, at most `limit`.
 */
export function hostThreads(
  threads: readonly ThreadSummary[],
  limit = 3,
): readonly ThreadSummary[] {
  return threads
    .filter(
      (t) =>
        (t.thread.conversations?.length ?? 0) > 0 &&
        t.status !== "ended" &&
        t.thread.parked !== true,
    )
    .toSorted(
      (a, b) =>
        Number(b.status === "running") - Number(a.status === "running") ||
        b.thread.lastActivityAt - a.thread.lastActivityAt,
    )
    .slice(0, limit);
}

/** Where a host thread came from, as the host labelled its conversation. */
export const hostLabel = (summary: ThreadSummary): string =>
  summary.thread.conversations?.find((c) => c.label !== undefined)?.label ?? "From a host";

/** The thread to talk to without a workspace orchestrator: the latest one still open. */
export const latestThread = (
  threads: readonly ThreadSummary[],
): ThreadSummary["thread"]["id"] | undefined =>
  threads
    .filter(
      (t) => t.thread.parked !== true && t.status !== "ended" && t.thread.spawnedBy === undefined,
    )
    .toSorted((a, b) => b.thread.lastActivityAt - a.thread.lastActivityAt)[0]?.thread.id;

/** The first `max` characters of `text` on one line, cut at a word, for the avatar's speech drop. */
export const excerpt = (text: string, max: number): string => {
  const line = text
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/https?:\/\/\S+/gu, "")
    .replace(/(?:~|\/[\w.-]+)(?:\/[\w.-]+)+\/([\w.-]+)/gu, "$1")
    .replace(/[#*_`>]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
};

/**
 * What the companion's own thread is doing in words, for when no tool call names it: waiting on
 * the person, the server's live activity line, or just working.
 */
export function ownLine(
  summary: Pick<ThreadSummary, "status" | "activity" | "pendingRequests"> | undefined,
  somethingHereNeedsYou = false,
): ActiveTool | undefined {
  if (summary === undefined) return undefined;
  if (
    somethingHereNeedsYou ||
    summary.status === "needsApproval" ||
    summary.status === "needsInput" ||
    summary.pendingRequests.length > 0
  )
    return { kind: "other", label: "Waiting for you", waiting: true };
  if (summary.activity !== undefined && summary.activity.trim() !== "")
    return { kind: "other", label: summary.activity };
  if (summary.status === "running" || summary.status === "starting")
    return { kind: "other", label: "Working…" };
  return undefined;
}

/** What drops out of the icon while the dropdown is closed: a new ask, a task's end, or a reply. */
export interface Drop {
  readonly key: string;
  readonly tone: "reply" | "needs" | "done" | "failed";
  readonly text: string;
  /** The task it ends, for a `done` or `failed` drop. */
  readonly title?: string;
  /** The heading's word when it isn't the tone's own: "Blocked" for a task that stopped short. */
  readonly word?: string;
  /** The workspace it came from, named when the companion follows every workspace. */
  readonly workspace?: string;
  readonly workspaceId?: string;
  /** The thread the event came from (orchestrator for replies, worker for tasks, target for asks). */
  readonly threadId?: ThreadId;
  /** The reply's message id, for opening its exact source. */
  readonly messageId?: string;
  /** Canonical workspace+thread+event key for deduplicating cards and OS alerts. */
  readonly eventKey?: string;
}

/** A reply as the drops see it: its message, so the same reply never speaks twice. */
export interface SeenReply {
  readonly id: string;
  readonly text: string;
  readonly threadId?: ThreadId;
}

/** One orchestrator's latest reply, for a companion that follows several. */
export interface FollowedReply extends SeenReply {
  /** The turn that wrote it is over: nothing runs and nothing streams. */
  readonly settled: boolean;
  readonly workspace?: string;
  readonly workspaceId?: string;
}

const fromWorkspace = (source: {
  readonly workspace?: string | undefined;
  readonly workspaceId?: string | undefined;
}) => ({
  ...(source.workspace === undefined ? {} : { workspace: source.workspace }),
  ...(source.workspaceId === undefined ? {} : { workspaceId: source.workspaceId }),
});

/** Canonical key for a reply event, scoped by workspace and thread when known. */
export const replyEventKey = (
  reply: Pick<FollowedReply, "id" | "threadId" | "workspaceId">,
): string =>
  reply.workspaceId === undefined && reply.threadId === undefined
    ? reply.id
    : `${reply.workspaceId ?? ""}:${reply.threadId ?? ""}:${reply.id}`;

/** What the drops have already noticed, so only something new speaks. */
export interface DropSeen {
  /** Every reply already shown or already there when the thread loaded. */
  readonly replies: readonly string[];
  readonly keys: readonly string[];
  /** Task endings already noticed, by `endingKey`. */
  readonly endings: readonly string[];
  /** The thread's messages were in, so a reply that comes now is new rather than loaded. */
  readonly loaded: boolean;
  /** The tasks were in, so a task that ends now is news rather than history. */
  readonly tasksLoaded: boolean;
}

const SEEN_KEEP = 200;
const keep = (list: readonly string[], add: string | undefined): readonly string[] =>
  add === undefined || list.includes(add) ? list : [...list, add].slice(-SEEN_KEEP);

/**
 * What changed since `seen`: a new ask drops out first, then a task that ended, then a reply once
 * the turn that wrote it has settled. A reply is known by its message, so one that shows again
 * after a tool call, a worker's report or a reload never drops out a second time. Nothing speaks
 * while the dropdown is open or before the thread's messages are in.
 */
export function noticeDrops(
  seen: DropSeen,
  now: {
    readonly reply: SeenReply | undefined;
    /** The turn that wrote `reply` is over: nothing runs and nothing streams. */
    readonly settled: boolean;
    /** Every followed orchestrator's latest reply, in place of `reply` when it follows several. */
    readonly replies?: readonly FollowedReply[];
    readonly needs: readonly {
      readonly key: string;
      readonly title: string;
      readonly threadId?: ThreadId | undefined;
      readonly workspace?: string | undefined;
      readonly workspaceId?: string | undefined;
    }[];
    readonly endings: readonly CompanionTask[];
    /** The tasks are in; until they are, every ending is history. */
    readonly tasksLoaded: boolean;
    readonly loaded: boolean;
    readonly open: boolean;
  },
): {
  readonly seen: DropSeen;
  readonly ask?: Drop;
  readonly ended?: Drop;
  readonly reply?: Drop;
} {
  const keys = now.needs.map((item) => item.key);
  const speaks = seen.loaded && !now.open;
  const fresh = now.needs.find((item) => !seen.keys.includes(item.key));
  const ask: Drop | undefined =
    speaks && fresh !== undefined
      ? {
          key: fresh.key,
          tone: "needs",
          text: excerpt(fresh.title, 90),
          ...(fresh.threadId === undefined ? {} : { threadId: fresh.threadId }),
          eventKey: `needs:${fresh.workspaceId ?? ""}:${fresh.threadId ?? ""}:${fresh.key}`,
          ...fromWorkspace(fresh),
        }
      : undefined;
  const newEnding = now.endings.find((task) => !seen.endings.includes(endingKey(task)));
  const ended: Drop | undefined =
    speaks && seen.tasksLoaded && ask === undefined && newEnding !== undefined
      ? {
          key: `end:${endingKey(newEnding)}`,
          tone: newEnding.phase === "failed" ? "failed" : "done",
          title: newEnding.title,
          ...(newEnding.blocked === true ? { word: "Blocked" } : {}),
          text: excerpt(newEnding.line ?? newEnding.title, 140),
          threadId: newEnding.id,
          eventKey: `end:${newEnding.workspaceId ?? ""}:${newEnding.id}:${newEnding.phase}:${newEnding.at}`,
          ...fromWorkspace(newEnding),
        }
      : undefined;
  const followed: readonly FollowedReply[] =
    now.replies ?? (now.reply === undefined ? [] : [{ ...now.reply, settled: now.settled }]);
  const replyNew = followed.find(
    (each) =>
      each.settled &&
      !seen.replies.includes(replyEventKey(each)) &&
      !seen.replies.includes(each.id),
  );
  const reply: Drop | undefined =
    speaks && ask === undefined && replyNew !== undefined
      ? {
          key: `reply:${replyEventKey(replyNew)}`,
          tone: "reply",
          text: excerpt(replyNew.text, 160),
          ...(replyNew.threadId === undefined ? {} : { threadId: replyNew.threadId }),
          messageId: replyNew.id,
          eventKey: `reply:${replyNew.workspaceId ?? ""}:${replyNew.threadId ?? ""}:${replyNew.id}`,
          ...fromWorkspace(replyNew),
        }
      : undefined;
  const quiet = !speaks;
  const replies = quiet
    ? followed.map(replyEventKey).reduce(keep, seen.replies)
    : keep(
        seen.replies,
        reply === undefined || replyNew === undefined ? undefined : replyEventKey(replyNew),
      );
  const endings = now.endings
    .map(endingKey)
    .filter(() => quiet || !seen.tasksLoaded || ended !== undefined)
    .reduce(keep, seen.endings);
  return {
    seen: { replies, keys, endings, loaded: now.loaded, tasksLoaded: now.tasksLoaded },
    ...(ask === undefined ? {} : { ask }),
    ...(ended === undefined ? {} : { ended }),
    ...(reply === undefined ? {} : { reply }),
  };
}

/** Where a task the companion follows stands, in the four words a person needs. */
export type TaskPhase = "doing" | "needs" | "done" | "failed";

/** One piece of work the companion follows: a worker its orchestrator started. */
export interface CompanionTask {
  readonly id: ThreadId;
  readonly title: string;
  readonly phase: TaskPhase;
  /** What it is at, what it asks, how it ended or why it failed, in a few words. */
  readonly line?: string;
  /** It stopped short and says why (`blocked`), rather than failing outright. */
  readonly blocked?: true;
  /** Plan progress while it works, as `2/4`. */
  readonly progress?: string;
  readonly at: number;
  /** The workspace it is in, named when the companion follows every workspace. */
  readonly workspace?: string;
  readonly workspaceId?: string;
}

const PHASE_OF: Record<WorkerLedgerEntry["state"], TaskPhase | undefined> = {
  briefed: "doing",
  working: "doing",
  needsUser: "needs",
  question: "needs",
  blocked: "failed",
  done: "done",
  inReview: "done",
  readyToMerge: "done",
  delivered: "done",
  merged: "done",
  error: "failed",
  archived: undefined,
};

const taskOf = (worker: WorkerLedgerEntry): CompanionTask | undefined => {
  const phase = worker.status === "error" ? "failed" : PHASE_OF[worker.state];
  if (phase === undefined) return undefined;
  const report = worker.lastReport?.summary.trim();
  const line =
    phase === "failed"
      ? (worker.lastError?.text ?? report)
      : phase === "needs"
        ? "asks you"
        : phase === "done"
          ? report
          : (worker.activity ?? worker.plan?.headline ?? worker.nextStep);
  const progress =
    phase === "doing" && worker.plan !== undefined && worker.plan.total > 0
      ? `${worker.plan.done}/${worker.plan.total}`
      : undefined;
  return {
    id: worker.threadId,
    title: worker.title,
    phase,
    ...(line === undefined || line === "" ? {} : { line }),
    ...(progress === undefined ? {} : { progress }),
    ...(worker.state === "blocked" && worker.status !== "error" ? { blocked: true as const } : {}),
    at: worker.lastReport?.at ?? 0,
  };
};

const PHASE_RANK: Record<TaskPhase, number> = { needs: 0, doing: 1, failed: 2, done: 3 };

/**
 * The tasks the companion follows for the person: every worker in the orchestrator's ledger but
 * the archived, what asks first, then what runs, then how the rest ended, newest first.
 */
export function tasksOf(
  ledger: Pick<OrchestratorLedger, "features"> | undefined,
): readonly CompanionTask[] {
  if (ledger === undefined) return [];
  return ledger.features
    .flatMap((feature) => feature.workers)
    .flatMap((worker) => taskOf(worker) ?? [])
    .toSorted((a, b) => PHASE_RANK[a.phase] - PHASE_RANK[b.phase] || b.at - a.at);
}

/** A task's ending, as the drops and pings know it: the same ending never speaks twice. */
export const endingKey = (task: Pick<CompanionTask, "id" | "phase">): string =>
  `${task.id}:${task.phase}`;

/** The tasks that have ended, done or failed. */
export const endingsOf = (tasks: readonly CompanionTask[]): readonly CompanionTask[] =>
  tasks.filter((task) => task.phase === "done" || task.phase === "failed");

/** The counts the hint and the tasks heading show: "2 running · 1 done". */
export function tasksLine(tasks: readonly CompanionTask[]): string | undefined {
  const count = (phase: TaskPhase | "blocked") =>
    tasks.filter((task) =>
      phase === "blocked"
        ? task.blocked === true
        : task.phase === phase && !(phase === "failed" && task.blocked === true),
    ).length;
  const parts = (
    [
      ["needs", "ask"],
      ["doing", "running"],
      ["blocked", "blocked"],
      ["failed", "failed"],
    ] as const
  )
    .map(([phase, words]) => ({ n: count(phase), words }))
    .filter(({ n }) => n > 0)
    .map(({ n, words }) => `${n} ${words === "ask" && n > 1 ? "asks" : words}`);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

/**
 * The tasks the companion still shows: those under way, asking, blocked or failed. A finished one
 * is announced once (its line in the chat, its drop) and then drops out; a blocked or failed one
 * stays until it changes or the person dismisses it (by `endingKey`, so a new failure shows again).
 */
export const openTasks = (
  tasks: readonly CompanionTask[],
  dismissed: readonly string[],
): readonly CompanionTask[] =>
  tasks.filter((task) => task.phase !== "done" && !dismissed.includes(endingKey(task)));

/** A plan the orchestrator keeps for one piece of work: its stages and the one it stands on. */
export interface CompanionPlan {
  readonly title: string;
  readonly steps: readonly { readonly text: string; readonly status: "done" | "doing" | "todo" }[];
  readonly done: number;
  readonly total: number;
  readonly current?: string;
  /** When its stage last moved, so the latest plan leads. */
  readonly at?: number;
  /** The tasks that carry it out. */
  readonly taskIds?: readonly string[];
}

/**
 * The orchestrator's plans (a feature's stages, `set_stage`), live ones first: what the bubble
 * lists and the hint counts. A finished feature's plan reads as all done.
 */
export function plansOf(
  ledger: Pick<OrchestratorLedger, "features" | "groups"> | undefined,
): readonly CompanionPlan[] {
  if (ledger === undefined) return [];
  const staged = [
    ...(ledger.groups ?? []).map((group) => ({
      title: group.group,
      state: group.state,
      stage: group.stage,
      taskIds: ledger.features
        .filter((feature) => group.features.includes(feature.feature))
        .flatMap((feature) => feature.workers.map((worker) => worker.threadId)),
    })),
    ...ledger.features
      .filter((feature) => feature.group === undefined)
      .map((feature) => ({
        title: feature.workers.at(-1)?.title ?? feature.feature,
        state: feature.state,
        stage: feature.stage,
        taskIds: feature.workers.map((worker) => worker.threadId),
      })),
  ];
  return staged
    .flatMap(({ title, state, stage, taskIds }) => {
      if (stage === undefined) return [];
      const list = stage.plan ?? [];
      const finished =
        PHASE_OF[state] === "done" && (list.length === 0 || stage.stage === list.at(-1));
      const at = finished ? list.length : Math.max(0, list.indexOf(stage.stage));
      const steps = list.map((text, index) => ({
        text,
        status:
          index < at ? ("done" as const) : index === at ? ("doing" as const) : ("todo" as const),
      }));
      return [
        {
          title,
          steps,
          done: at,
          total: steps.length,
          ...(finished ? {} : { current: stage.stage }),
          at: stage.setAt,
          taskIds,
        },
      ];
    })
    .toSorted(
      (a, b) =>
        Number(a.current === undefined) - Number(b.current === undefined) ||
        (b.at ?? 0) - (a.at ?? 0),
    );
}

/**
 * The plan worth showing: one under way, else the last one to finish while nothing newer has
 * started since; once other work begins, a finished plan steps aside.
 */
export function shownPlan(
  plans: readonly CompanionPlan[],
  tasks: readonly CompanionTask[],
): CompanionPlan | undefined {
  const [first] = plans;
  if (first === undefined || first.current !== undefined) return first;
  const newest = tasks.toSorted((a, b) => b.at - a.at)[0];
  return newest === undefined || (first.taskIds ?? []).includes(newest.id) ? first : undefined;
}

/** A thread's own plan (`set_plan`) in the same shape, for a solo thread the companion talks to. */
export function threadPlanOf(
  plan: Pick<ThreadPlan, "goal" | "steps"> | undefined,
): CompanionPlan | undefined {
  const line = planLine(plan);
  if (plan === undefined || line === undefined) return undefined;
  return {
    title: plan.goal,
    steps: plan.steps
      .filter((step) => step.status !== "dropped")
      .map((step) => ({
        text: step.text,
        status: step.status === "done" ? "done" : step.status === "todo" ? "todo" : "doing",
      })),
    done: line.done,
    total: line.total,
    ...(line.current === undefined ? {} : { current: line.current }),
  };
}

/** Where a plan stands, for the hint: "Step 2 of 3 · Review". */
export const planHint = (plan: CompanionPlan | undefined): string | undefined =>
  plan?.current === undefined
    ? undefined
    : plan.total === 0
      ? plan.current
      : `Step ${Math.min(plan.done + 1, plan.total)} of ${plan.total} · ${plan.current}`;

/** The plan's progress in a few words: its step under way and how far along it is. */
export function planLine(
  plan: Pick<ThreadPlan, "goal" | "steps"> | undefined,
): { readonly done: number; readonly total: number; readonly current?: string } | undefined {
  if (plan === undefined) return undefined;
  const steps = plan.steps.filter((step) => step.status !== "dropped");
  if (steps.length === 0) return undefined;
  const current =
    steps.find((step) => step.status === "doing") ??
    steps.find((step) => step.status === "blocked") ??
    steps.find((step) => step.status === "todo");
  return {
    done: steps.filter((step) => step.status === "done").length,
    total: steps.length,
    ...(current === undefined ? {} : { current: current.text }),
  };
}

/**
 * The bubble's history: the last `limit` messages with words or a mock, the person's own and the
 * agent's replies to them. What the agent posts on its own, after a notice from Gram or before the
 * person said anything, stays in full Gram.
 */
export function historyOf(
  messages: readonly GramUIMessage[],
  limit = 12,
): readonly GramUIMessage[] {
  let answering = false;
  return messages
    .filter((message) => {
      if (message.role === "user") {
        answering = !fromGram(message);
        return (
          answering &&
          (textOf(message) !== "" || message.parts.some((part) => part.type === "file"))
        );
      }
      return (
        answering &&
        (textOf(message) !== "" ||
          message.parts.some(
            (part) =>
              part.type === "data-mock" ||
              part.type === "data-doc" ||
              part.type === "data-widget" ||
              (part.type === "data-tool-image" && part.data.path !== undefined),
          ))
      );
    })
    .slice(-limit);
}

/**
 * The keys of what Activity shows that can be new: each task as it stands and the plan's progress.
 * A run's current step is left out, so a run going on is not news by itself.
 */
export const activityKeys = (
  tasks: readonly Pick<CompanionTask, "id" | "phase">[],
  plan: Pick<CompanionPlan, "title" | "done" | "total"> | undefined,
): readonly string[] => [
  ...tasks.map((task) => `task:${task.id}:${task.phase}`),
  ...(plan === undefined ? [] : [`plan:${plan.title}:${plan.done}/${plan.total}`]),
];

/** The bubble's one top line: what asks, else where the work stands, else how the tasks ended. */
export interface TopLine {
  readonly tone: "needs" | "working" | "stuck" | "quiet";
  readonly text: string;
}

/**
 * What the top line says. Only `needs` shows at rest; the rest waits for the pointer, so the chat
 * keeps nothing but messages.
 */
export function topLineOf({
  needs,
  step,
  plan,
  tasks,
}: {
  needs: readonly { readonly title: string }[];
  step: ActiveTool | undefined;
  plan: CompanionPlan | undefined;
  tasks: readonly CompanionTask[];
}): TopLine | undefined {
  const [first] = needs;
  if (first !== undefined)
    return {
      tone: "needs",
      text: `${needs.length === 1 ? "Asks you" : `${needs.length} ask you`} · ${first.title}`,
    };
  if (step !== undefined)
    return { tone: step.waiting === true ? "needs" : "working", text: step.label };
  const where = planHint(plan);
  if (where !== undefined) return { tone: "working", text: where };
  const counts = tasksLine(tasks);
  if (counts === undefined) return undefined;
  return {
    tone: tasks.some((task) => task.phase === "failed") ? "stuck" : "quiet",
    text: counts,
  };
}

/**
 * The answer an answered question's message carries (`answerMessage`): what the person picked or
 * typed, so the chat can say "Answered: …" in place of the notice the orchestrator reads.
 */
export function answerIn(text: string): string | undefined {
  const match =
    /^Answer to \S+ in questions\.md \(“[\s\S]*?”\): ([\s\S]*?)\n\nGram has closed /u.exec(text);
  return match?.[1]?.trim();
}
