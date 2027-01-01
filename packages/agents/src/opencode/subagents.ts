import type { AgentEvent } from "@gram/contracts";
import type { OpenCodeClient } from "./client.ts";
import { field, type OpenCodeEvent, type OpenCodePermissionRule } from "./protocol.ts";

const EXECUTION_ENDED = /^session\.execution\.(succeeded|failed|interrupted)$/;

/** The session whose turn `event` ends. */
export const turnEnded = ({ type, data }: OpenCodeEvent): string | undefined =>
  EXECUTION_ENDED.test(type) ? field.string(data, "sessionID") : undefined;

/** The subagents a session has running, told as background tasks. */
export const makeSubagentRuns = (sessionId: string, emit: (event: AgentEvent) => void) => {
  const titles = new Map<string, string>();
  const running = new Map<string, number>();
  const report = () =>
    emit({
      type: "backgroundTasks",
      tasks: [...running].map(([taskId, startedAt]) => ({
        taskId,
        kind: "subagent",
        description: titles.get(taskId) ?? "Helper agent",
        startedAt,
      })),
    });
  return {
    running: () => [...running.keys()],
    saw: ({ type, data }: OpenCodeEvent): void => {
      const id = field.string(data, "sessionID");
      if (id === undefined || id === sessionId) return;
      if (type === "session.created") {
        const parent = field.string(data, "parentID");
        if (parent !== sessionId && !titles.has(parent ?? "")) return;
        titles.set(id, field.string(data, "title") || "Helper agent");
      } else if (!titles.has(id)) return;
      if (type === "session.created" || type === "session.execution.started") {
        if (running.has(id)) return;
        running.set(id, Date.now());
        report();
      } else if (EXECUTION_ENDED.test(type)) {
        if (running.delete(id)) report();
      }
    },
  };
};

/**
 * Gives a session and its subagents `rules`, each its own before its children are listed, so a
 * subagent started meanwhile has them from its parent.
 */
export const setRulesThroughout = async (
  client: OpenCodeClient,
  sessionId: string,
  rules: ReadonlyArray<OpenCodePermissionRule>,
): Promise<void> => {
  await client.setPermissions(sessionId, rules);
  const children = await client.children(sessionId);
  await Promise.all(children.map(({ id }) => setRulesThroughout(client, id, rules)));
};
