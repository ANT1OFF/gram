import {
  waitAskId,
  type HostId,
  ThreadId,
  type ThreadSummary,
  type WaitId,
  type WaitItem,
  type WorkspaceId,
} from "@gram/contracts";
import { useParams } from "@tanstack/react-router";
import { createElement, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { useApi } from "@/api/context";
import type { Api } from "@/api/types";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { readMessage } from "@/stores/feeds";
import { useMachines, type ShownMachine } from "@/stores/machines";
import { useThreadsStore } from "@/stores/threads";
import { threadHost } from "@/thread/machine-mark";
import { copyTextOf, keptWaits } from "@/thread/waiting-model";
import { ResolvedLine } from "@/thread/waiting-resolved";

import type { ShellWaitingItem } from "./contract";
import { useEmbedShell } from "./store";
import { useWorkspaceAt } from "./workspace-at";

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

/** A thread's open items, as `ShellWaiting.items` has them. */
export const waitingItems = (
  api: Api,
  threadId: ThreadId,
  waits: readonly WaitItem[],
): ShellWaitingItem[] =>
  keptWaits({ waits }).map((item) => {
    const { id, kind, title, body, copy, link, person, createdAt, messageId, revision } = item;
    const { reopened = 0 } = item;
    return {
      askId: waitAskId(threadId, item),
      endedAskIds: Array.from({ length: reopened }, (_, times) =>
        waitAskId(threadId, times === 0 ? { id } : { id, reopened: times }),
      ),
      threadId,
      shown: `r${revision ?? 0}`,
      kind,
      title,
      ...(body === undefined ? {} : { body }),
      ...(copy === undefined ? {} : { copy }),
      ...(link === undefined ? {} : { link }),
      ...(person === undefined ? {} : { person }),
      createdAt,
      copyText: async () =>
        copyTextOf(
          item,
          copy === undefined && messageId !== undefined
            ? await readMessage(api, threadId, messageId)
            : undefined,
        ),
      dismiss: async (note) => void (await api.dismissWait(threadId, id, note)),
    };
  });

const NO_WAITS: readonly WaitItem[] = [];

function ResolvedHere() {
  const api = useApi();
  const params: { threadId?: ThreadId } = useParams({ strict: false });
  const orchestrator = useWorkspaceAt()?.orchestratorThreadId;
  const threadId = params.threadId ?? orchestrator;
  const openKey = useThreadsStore((s) =>
    (threadId === undefined ? [] : (s.byId[threadId]?.waits ?? []))
      .map((item) => `${item.id}:${item.revision ?? 0}`)
      .join(","),
  );
  const now = useNow(true, undefined, 60_000);
  if (threadId === undefined) return null;
  return (
    <ul>
      <ResolvedLine
        threadId={threadId}
        openKey={openKey}
        hidden={NONE_HIDDEN}
        now={now}
        onReopen={(item) =>
          void api
            .resolveWait(threadId, item.id, true)
            .catch((error: unknown) => console.error("waiting on you: reopen", error))
        }
      />
    </ul>
  );
}
const NONE_HIDDEN: ReadonlySet<WaitId> = new Set();

/** The embedding app's control for a workspace, on that workspace's own pages alone. */
export function EmbedWorkspaceAction({ placement }: { placement: "titlebar" | "phone" }) {
  const action = useEmbedShell((s) => s.workspaceAction);
  const workspace = useWorkspaceAt();
  if (action === undefined || workspace === undefined) return null;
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
  const api = useApi();
  const waits = useThreadsStore(
    useShallow((s) => threads.map((each) => s.byId[each]?.waits ?? NO_WAITS)),
  );
  const waiting = useMemo(
    () => ({
      items: threads.flatMap((each, at) =>
        waitingItems(api, ThreadId.make(each), waits[at] ?? NO_WAITS),
      ),
      Resolved: ResolvedHere,
    }),
    [api, threads, waits],
  );
  return (
    <div
      data-testid="embed-workspace-action"
      className={cn(
        "flex shrink-0 items-center [-webkit-app-region:no-drag]",
        placement === "phone" && "[&_button]:size-11",
      )}
    >
      {createElement(action, { placement, workspace, threads, machines, waiting })}
    </div>
  );
}
