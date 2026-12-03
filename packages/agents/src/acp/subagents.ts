import type { AgentEvent, BackgroundTask } from "@gram/contracts";

import { type Json, record, text } from "./json.ts";

interface Child {
  readonly parent: string;
  title: string | undefined;
  description: string | undefined;
  ownCwd: boolean;
  ownDirectories: boolean;
  runningSince: number | undefined;
}

/** What `update` made of a `subagent_update`: the events to emit, or why it was dropped. */
export type SubagentUpdate =
  | { readonly events: ReadonlyArray<AgentEvent> }
  | { readonly dropped: string };

/** The child sessions an ACP session announced (`subagent_update`), and which of them are at work. */
export interface AcpSubagents {
  /** A `subagent_update` sent on session `parent`. */
  update(parent: string, update: Json): SubagentUpdate;
  /** Whether `sessionId` is a child the session announced, at any depth. */
  known(sessionId: string): boolean;
  /**
   * Whether a known child works in the session's own folders: neither it nor any session between
   * it and the root was placed in folders of its own.
   */
  inheritsFolders(sessionId: string): boolean;
  /** The child's name as its parent gave it, for a card it raises. */
  label(sessionId: string): string;
}

const patchText = (update: Json, key: string, was: string | undefined) => {
  if (!(key in update)) return was;
  const value = text(update[key])?.trim();
  return value === undefined || value === "" ? undefined : value;
};

const WORKING: ReadonlySet<string> = new Set(["running", "requires_action"]);

/**
 * The child sessions of the session `root`. Each `subagent_update` patches its child: a field it
 * leaves out stays, `null` clears it. A child at work (`running`, or waiting on the person) is one
 * of the session's background tasks, so the thread shows it and its session outlives it; Gram
 * neither draws a child's own messages and calls nor stops one, as no ACP agent offers that here.
 */
export const makeSubagents = (root: string, now: () => number = Date.now): AcpSubagents => {
  const children = new Map<string, Child>();
  let listed = "[]";

  const tasks = (): ReadonlyArray<BackgroundTask> =>
    [...children.entries()].flatMap(([taskId, child]): Array<BackgroundTask> =>
      child.runningSince === undefined
        ? []
        : [
            {
              taskId,
              kind: "subagent",
              description: child.title ?? child.description ?? "Subagent",
              startedAt: child.runningSince,
            },
          ],
    );

  return {
    update: (parent, update) => {
      const id = text(update["sessionId"]);
      if (id === undefined || id === "" || id === root) return { dropped: "it names no child" };
      if (parent !== root && !children.has(parent))
        return { dropped: "its parent is no session Gram knows" };
      const known = children.get(id);
      if (known !== undefined && known.parent !== parent)
        return { dropped: "it moves a child to another parent" };
      const child: Child = known ?? {
        parent,
        title: undefined,
        description: undefined,
        ownCwd: false,
        ownDirectories: false,
        runningSince: undefined,
      };
      child.title = patchText(update, "title", child.title);
      child.description = patchText(update, "description", child.description);
      if ("cwd" in update) child.ownCwd = update["cwd"] !== null;
      if ("additionalDirectories" in update)
        child.ownDirectories = update["additionalDirectories"] !== null;
      if ("state" in update) {
        const state = text(record(update["state"])["state"]);
        child.runningSince =
          state !== undefined && WORKING.has(state) ? (child.runningSince ?? now()) : undefined;
      }
      children.set(id, child);
      const list = tasks();
      const shown = JSON.stringify(list);
      if (shown === listed) return { events: [] };
      listed = shown;
      return { events: [{ type: "backgroundTasks", tasks: list }] };
    },
    known: (sessionId) => children.has(sessionId),
    inheritsFolders: (sessionId) => {
      for (let at: string | undefined = sessionId; at !== undefined && at !== root;) {
        const child = children.get(at);
        if (child === undefined || child.ownCwd || child.ownDirectories) return false;
        at = child.parent;
      }
      return true;
    },
    label: (sessionId) => {
      const child = children.get(sessionId);
      return `Subagent “${child?.title ?? child?.description ?? "unnamed"}”`;
    },
  };
};
