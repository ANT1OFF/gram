import type { HostId, ThreadId, ThreadSummary, WorkspaceId } from "@gram/contracts";
import { useParams } from "@tanstack/react-router";
import { createElement, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { cn } from "@/lib/utils";
import { useMachines, type ShownMachine } from "@/stores/machines";
import { useThreadsStore } from "@/stores/threads";
import { threadHost } from "@/thread/machine-mark";
import { useViewWorkspace } from "@/views/view-workspace";

import { useEmbedShell } from "./store";

type ThreadsById = Readonly<Record<string, ThreadSummary | undefined>>;

/** The ids of `workspaceId`'s threads, in one order whatever changed last. */
export const threadsOf = (byId: ThreadsById, workspaceId: WorkspaceId): string[] =>
  Object.values(byId)
    .flatMap((s) => (s?.thread.workspaceId === workspaceId ? [s.thread.id] : []))
    .toSorted();

/** The machines that run `workspaceId`'s threads and no thread outside it. */
export const hostsOf = (byId: ThreadsById, workspaceId: WorkspaceId): HostId[] => {
  const own = new Set<HostId>();
  const others = new Set<HostId>();
  for (const summary of Object.values(byId)) {
    const host = threadHost(summary?.thread);
    if (host !== undefined) (summary?.thread.workspaceId === workspaceId ? own : others).add(host);
  }
  return [...own].filter((host) => !others.has(host)).toSorted();
};

/** Each host's name as it registered, never the friendly one shown for it. */
export const registeredNames = (
  hosts: readonly HostId[],
  machines: readonly ShownMachine[] | undefined,
): string[] =>
  hosts.flatMap((host) => {
    const machine = machines?.find(({ id }) => id === host);
    return machine === undefined ? [] : [machine.machineId ?? machine.name];
  });

/**
 * The embedding app's control for a workspace, on that workspace's own pages alone. On any other
 * page the window still has a workspace for its lists (`useViewWorkspace`), but is not on it.
 */
export function EmbedWorkspaceAction({ placement }: { placement: "titlebar" | "phone" }) {
  const action = useEmbedShell((s) => s.workspaceAction);
  const params: { threadId?: ThreadId; workspaceId?: WorkspaceId } = useParams({ strict: false });
  const at = useThreadsStore((s) =>
    params.threadId === undefined
      ? params.workspaceId
      : s.byId[params.threadId]?.thread.workspaceId,
  );
  const workspace = useViewWorkspace()?.workspace;
  if (action === undefined || workspace === undefined || workspace.id !== at) return null;
  return (
    <Action
      key={workspace.id}
      action={action}
      id={workspace.id}
      name={workspace.name}
      placement={placement}
    />
  );
}

function Action({
  action,
  id,
  name,
  placement,
}: {
  action: NonNullable<ReturnType<typeof useEmbedShell.getState>["workspaceAction"]>;
  id: WorkspaceId;
  name: string;
  placement: "titlebar" | "phone";
}) {
  const threads = useThreadsStore(useShallow((s) => threadsOf(s.byId, id)));
  const hosts = useThreadsStore(useShallow((s) => hostsOf(s.byId, id)));
  const known = useMachines((s) => s.machines);
  const machines = useMemo(() => registeredNames(hosts, known), [hosts, known]);
  const workspace = useMemo(() => ({ id, name }), [id, name]);
  return (
    <div
      data-testid="embed-workspace-action"
      className={cn(
        "flex shrink-0 items-center [-webkit-app-region:no-drag]",
        placement === "phone" && "[&_button]:size-11",
      )}
    >
      {createElement(action, { placement, workspace, threads, machines })}
    </div>
  );
}
