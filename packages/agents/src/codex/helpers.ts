import type { AgentEvent, BackgroundTask, RequestId } from "@gram/contracts";
import type { ServerNotification } from "./protocol/ServerNotification.ts";
import type { FileUpdateChange } from "./protocol/v2/FileUpdateChange.ts";
import type { ThreadItem } from "./protocol/v2/ThreadItem.ts";
import { codexRequestId } from "./requests.ts";
import type { ServerMessage } from "./rpc.ts";

/** What a card waits for, as the thread's status says it. */
export type CardWait = "awaitingApproval" | "awaitingInput";

const helpersIn = (message: ServerMessage): ReadonlyArray<string> => {
  if (message.method !== "item/started" && message.method !== "item/completed") return [];
  const { item } = message.params;
  if (item.type === "subAgentActivity") return [item.agentThreadId];
  if (item.type === "collabAgentToolCall") return item.receiverThreadIds;
  return [];
};

/**
 * Which subscribed thread each helper agent of an app-server works for. Codex runs a helper, at any
 * depth, as a thread of its own that nobody subscribed to, and asks its approvals there.
 */
export const makeHelperRoutes = (
  listeners: ReadonlyMap<string, Iterable<{ readonly helper?: (message: ServerMessage) => void }>>,
) => {
  const leadOf = new Map<string, string>();
  return {
    /** Who hears a helper's message; learns the helpers any message names. */
    hearers: (
      message: ServerMessage,
      threadId: string | undefined,
    ): ReadonlyArray<(message: ServerMessage) => void> => {
      if (threadId === undefined) return [];
      const subscribed = listeners.has(threadId);
      const root = subscribed ? threadId : leadOf.get(threadId);
      if (root === undefined) return [];
      for (const helper of helpersIn(message))
        if (helper !== root && !leadOf.has(helper)) leadOf.set(helper, root);
      return subscribed
        ? []
        : [...(listeners.get(root) ?? [])].flatMap(({ helper }) => helper ?? []);
    },
    forget: (lead: string): void => {
      for (const [helper, of] of leadOf) if (of === lead) leadOf.delete(helper);
    },
  };
};

export type HelperRuns = ReturnType<typeof makeHelperRuns>;

/** The helper turns running under one thread, as its mapper reports them. */
export const makeHelperRuns = (deps: {
  readonly now: () => number;
  readonly requestScope: string;
  /** Whether the thread's own turn is open, whose status covers the helpers it started. */
  readonly leading: () => boolean;
  /** Reports the thread's background work anew. */
  readonly changed: (out: Array<AgentEvent>) => void;
  readonly fileChange: (itemId: string, changes: ReadonlyArray<FileUpdateChange>) => void;
}) => {
  const running = new Map<string, { turnId: string; startedAt: number; reported: boolean }>();
  const names = new Map<string, string>();
  const note = (item: ThreadItem): void => {
    if (item.type !== "subAgentActivity" || item.kind !== "started") return;
    const name = item.agentPath.split("/").at(-1);
    if (name) names.set(item.agentThreadId, name);
  };
  return {
    note,
    any: () => running.size > 0,
    turns: () => [...running].map(([threadId, { turnId }]) => ({ threadId, turnId })),
    /** Those that count as background work: every one that outlived the thread's own turn. */
    tasks: (): ReadonlyArray<BackgroundTask> =>
      [...running].flatMap(([threadId, helper]) => {
        helper.reported ||= !deps.leading();
        if (!helper.reported) return [];
        const description = names.get(threadId) ?? "Helper agent";
        return [
          { taskId: threadId, kind: "subagent", description, startedAt: helper.startedAt },
        ] satisfies ReadonlyArray<BackgroundTask>;
      }),
    /** Forgets them all, and says whether any had been reported. */
    clear: (): boolean => {
      const reported = [...running.values()].some((helper) => helper.reported);
      running.clear();
      return reported;
    },
    map: (notification: ServerNotification): Array<AgentEvent> => {
      const out: Array<AgentEvent> = [];
      if (notification.method === "turn/started") {
        const { threadId, turn } = notification.params;
        running.set(threadId, { turnId: turn.id, startedAt: deps.now(), reported: false });
        if (!deps.leading()) deps.changed(out);
      } else if (notification.method === "turn/completed") {
        const { threadId, turn } = notification.params;
        const known = running.get(threadId);
        if (known?.turnId !== turn.id) return out;
        running.delete(threadId);
        if (known.reported) deps.changed(out);
      } else if (notification.method === "item/started") {
        const { item } = notification.params;
        note(item);
        if (item.type === "fileChange") deps.fileChange(item.id, item.changes);
      } else if (notification.method === "serverRequest/resolved") {
        const { requestId } = notification.params;
        out.push({
          type: "requestResolved",
          requestId: codexRequestId(requestId, deps.requestScope),
        });
      }
      return out;
    },
  };
};

/** The cards helpers have up on a thread, which waits with them. */
export const makeHelperCards = (pending: Map<RequestId, unknown>) => {
  const waits = new Map<RequestId, CardWait>();
  return {
    up: (id: RequestId, wait: CardWait) => waits.set(id, wait),
    asking: (): CardWait | undefined => waits.values().next().value,
    /** Passes on what a helper did; `answered` is the thread's status once no card is left. */
    hear: (
      events: ReadonlyArray<AgentEvent>,
      emit: (event: AgentEvent) => void,
      answered: () => ReadonlyArray<AgentEvent>,
    ): void => {
      for (const event of events) {
        emit(event);
        if (event.type !== "requestResolved") continue;
        pending.delete(event.requestId);
        waits.delete(event.requestId);
        if (pending.size === 0) for (const next of answered()) emit(next);
      }
    },
  };
};
