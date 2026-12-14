import type { Autonomy, Settings, Thread, ThreadHydrateResult, ThreadId } from "@gram/contracts";
import { createContext, useContext } from "react";

/** How long a hydrated thread's metadata stays fresh on switching back while its activity hasn't moved. */
export const THREAD_HYDRATE_FRESH_MS = 30_000;

/** Shared query key for `thread.browserStatus`, also seeded by `ThreadHydrationProvider`. */
export const threadBrowserQueryKey = (
  threadId: ThreadId | undefined,
  thread: Thread | undefined,
  autonomy: Autonomy | undefined,
  settings: Settings | undefined,
) =>
  [
    "threadBrowser",
    threadId,
    thread?.browser === true,
    thread?.role,
    thread?.model,
    thread?.codexHome,
    thread?.agentSessionId,
    thread?.workspaceId,
    thread?.spawnedBy?.threadId,
    autonomy,
    settings?.agents.claudeInChrome === true,
    settings?.agents.codexComputerUse === true,
    settings?.workspaces?.orchestratorBrowser === true,
    settings?.workspaces?.workerBrowser === true,
  ] as const;

/** Shared query key for `thread.stash.list`, also seeded by `ThreadHydrationProvider`. */
export const stashesQueryKey = (threadId: ThreadId) => ["stashes", threadId] as const;

export interface ThreadHydrationValue {
  readonly threadId: ThreadId;
  readonly pending: boolean;
  readonly fetching: boolean;
  readonly includesRecap: boolean;
  readonly includesSuggestions: boolean;
  readonly data: ThreadHydrateResult | undefined;
  readonly fetchedAt: number;
}

export const ThreadHydrationContext = createContext<ThreadHydrationValue | undefined>(undefined);

/**
 * The active thread's consolidated hydration state when rendered inside `ThreadView`, or
 * `undefined` when a child component is mounted standalone (e.g. unit tests or isolated views).
 */
export function useThreadHydration(
  threadId: ThreadId | undefined,
): ThreadHydrationValue | undefined {
  const value = useContext(ThreadHydrationContext);
  return threadId !== undefined && value?.threadId === threadId ? value : undefined;
}
