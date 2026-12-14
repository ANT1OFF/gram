import type {
  AgentKind,
  GitState,
  Thread,
  ThreadId,
  ThreadStatus,
  ThreadSummary,
  UsageSummary,
  WorkspaceId,
} from "@gram/contracts";

import { useThreadsStore } from "./threads";
import type { ThreadMeta, ThreadRuntime } from "./thread-slices";

export type { ThreadMeta, ThreadRuntime } from "./thread-slices";

/** Stable thread identity/title/workspace slice; skips status, activity and git updates. */
export const useThreadMeta = (threadId: ThreadId | undefined): ThreadMeta | undefined =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.meta[threadId]));

/** Typed field-level selector over a thread's stable metadata slice. */
export const useThreadMetaField = <T>(
  threadId: ThreadId | undefined,
  select: (meta: ThreadMeta) => T,
): T | undefined =>
  useThreadsStore((s) => {
    if (threadId === undefined) return undefined;
    const meta = s.meta[threadId];
    return meta === undefined ? undefined : select(meta);
  });

/** A thread's title from the stable slice. */
export const useThreadTitle = (threadId: ThreadId | undefined): string | undefined =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.meta[threadId]?.title));

/** A thread's workspace id from the stable slice. */
export const useThreadWorkspaceId = (threadId: ThreadId | undefined): WorkspaceId | undefined =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.meta[threadId]?.workspaceId));

/** A thread's model ref from the stable slice. */
export const useThreadModel = (threadId: ThreadId | undefined): Thread["model"] | undefined =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.meta[threadId]?.model));

/** A thread's agent kind from the stable slice. */
export const useThreadAgent = (threadId: ThreadId | undefined): AgentKind | undefined =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.meta[threadId]?.model?.agent));

/** A worker thread's spawner metadata from the stable slice. */
export const useThreadSpawnedBy = (threadId: ThreadId | undefined): Thread["spawnedBy"] =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.meta[threadId]?.spawnedBy));

/** Whether a thread is marked unread, from the stable slice. */
export const useThreadUnread = (threadId: ThreadId | undefined): boolean =>
  useThreadsStore((s) => (threadId === undefined ? false : s.meta[threadId]?.unread === true));

/** A thread's creation timestamp from the stable slice. */
export const useThreadCreatedAt = (threadId: ThreadId | undefined): number | undefined =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.meta[threadId]?.createdAt));

/** Whether `threadId` currently exists in the store (reads the stable slice). */
export const useThreadExists = (threadId: ThreadId | undefined): boolean =>
  useThreadsStore((s) => threadId !== undefined && s.meta[threadId] !== undefined);

/** Total number of threads currently loaded (reads the stable slice). */
export const useThreadCount = (): number => useThreadsStore((s) => Object.keys(s.meta).length);

/** Whether at least one thread is currently loaded (reads the stable slice). */
export const useHasThreads = (): boolean => useThreadsStore((s) => Object.keys(s.meta).length > 0);

/** Volatile per-thread runtime slice (status, lastActivityAt, queue, requests, plan, background). */
export const useThreadRuntime = (threadId: ThreadId | undefined): ThreadRuntime | undefined =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.runtime[threadId]));

/** Typed field-level selector over a thread's volatile runtime slice. */
export const useThreadRuntimeField = <T>(
  threadId: ThreadId | undefined,
  select: (runtime: ThreadRuntime) => T,
): T | undefined =>
  useThreadsStore((s) => {
    if (threadId === undefined) return undefined;
    const runtime = s.runtime[threadId];
    return runtime === undefined ? undefined : select(runtime);
  });

/** A thread's current execution status from the volatile runtime slice. */
export const useThreadStatus = (threadId: ThreadId | undefined): ThreadStatus | undefined =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.runtime[threadId]?.status));

/** A thread's live activity detail line from the `statusDetail` slice. */
export const useThreadStatusDetail = (threadId: ThreadId | undefined): string | undefined =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.statusDetail[threadId]));

/** A thread's `lastActivityAt` timestamp from the volatile runtime slice. */
export const useThreadLastActivityAt = (threadId: ThreadId | undefined): number | undefined =>
  useThreadsStore((s) =>
    threadId === undefined ? undefined : s.runtime[threadId]?.lastActivityAt,
  );

/** A thread's git & PR state from the dedicated `git` slice. */
export const useThreadGit = (threadId: ThreadId | undefined): GitState | undefined =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.git[threadId]));

/** A thread's PR badge state from the dedicated `git` slice. */
export const useThreadPr = (threadId: ThreadId | undefined): GitState["pr"] | undefined =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.git[threadId]?.pr));

/** A thread's pending approval/input requests from the volatile runtime slice. */
export const useThreadPendingRequests = (
  threadId: ThreadId | undefined,
): ThreadSummary["pendingRequests"] | undefined =>
  useThreadsStore((s) =>
    threadId === undefined ? undefined : s.runtime[threadId]?.pendingRequests,
  );

/** A thread's queued inputs from the volatile runtime slice. */
export const useThreadQueue = (
  threadId: ThreadId | undefined,
): ThreadSummary["queue"] | undefined =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.runtime[threadId]?.queue));

/** When a thread's plan was last updated, from the volatile runtime slice. */
export const useThreadPlanUpdatedAt = (threadId: ThreadId | undefined): number | undefined =>
  useThreadsStore((s) =>
    threadId === undefined ? undefined : s.runtime[threadId]?.plan?.updatedAt,
  );

/** A thread's latest usage report from the dedicated `usage` slice. */
export const useThreadUsage = (threadId: ThreadId | undefined): UsageSummary | undefined =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.usage[threadId]));
