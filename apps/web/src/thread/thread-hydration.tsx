import { autonomyOf, helperOn, type ThreadId, type ThreadSummary } from "@gram/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, type ReactNode } from "react";

import { useApi } from "@/api/context";
import { seedPromptHistory } from "@/composer/history";
import { useWindowAttended } from "@/desktop/use-window-attended";
import { useWorkspaces } from "@/orchestration/use-orchestration";
import { useServerSettings } from "@/settings-sync/store";
import { useDraftStore } from "@/stores/drafts";
import { useSuggestionsStore } from "@/stores/suggestions";
import { useThreadsStore } from "@/stores/threads";

import {
  stashesQueryKey,
  THREAD_HYDRATE_FRESH_MS,
  threadBrowserQueryKey,
  ThreadHydrationContext,
  type ThreadHydrationValue,
} from "./hydration-context";

const BUSY: ReadonlySet<ThreadSummary["status"]> = new Set([
  "starting",
  "running",
  "needsApproval",
  "needsInput",
]);

/**
 * Fetches per-thread metadata (`browserStatus`, `stashes`, `promptHistory`, and optionally `recap`
 * and `suggestions`) in one `thread.hydrate` RPC when navigating to a thread, seeding the child
 * queries so mounting `BrowserChip`, `StashMenu`, `RecapCard`, `usePromptHistory` and `Composer`
 * doesn't fan out into five separate RPCs.
 */
export function ThreadHydrationProvider({
  threadId,
  focused,
  conversationOnly,
  children,
}: {
  threadId: ThreadId;
  focused: boolean;
  conversationOnly: boolean;
  children: ReactNode;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const attended = useWindowAttended();
  const summary = useThreadsStore((s) => s.byId[threadId]);
  const thread = summary?.thread;
  const settings = useServerSettings((s) => s.settings);
  const workspaces = useWorkspaces();
  const charter = workspaces.find((w) => w.workspace.id === thread?.workspaceId)?.charter;
  const looking = focused && attended;
  const wantsRecap = looking && thread?.spawnedBy === undefined && !conversationOnly;
  const busy = summary !== undefined && BUSY.has(summary.status);
  const suggestOn = settings !== undefined && helperOn(settings, "suggest");
  const currentSuggestions = useSuggestionsStore((s) => s.byThread[threadId]);
  const heldSuggestions = currentSuggestions !== undefined && !currentSuggestions.stale;
  const hasDraft = useDraftStore((s) => (s.text[threadId] ?? "") !== "");
  const wantsSuggestions = looking && suggestOn && !busy && !heldSuggestions && !hasDraft;

  const browserKey = threadBrowserQueryKey(
    threadId,
    thread,
    charter === undefined ? undefined : autonomyOf(charter),
    settings,
  );
  const requestOpts = useRef({
    browserKey,
    includeRecap: wantsRecap,
    includeSuggestions: wantsSuggestions,
  });
  requestOpts.current = {
    browserKey,
    includeRecap: wantsRecap,
    includeSuggestions: wantsSuggestions,
  };

  const query = useQuery({
    queryKey: ["threadHydrate", threadId, thread?.lastActivityAt ?? 0],
    queryFn: async () => {
      const { browserKey: key, includeRecap, includeSuggestions } = requestOpts.current;
      const result = await api.threadHydrate(threadId, {
        ...(includeRecap ? { includeRecap: true } : {}),
        ...(includeSuggestions ? { includeSuggestions: true } : {}),
      });
      queryClient.setQueryData(key, result.browserStatus);
      queryClient.setQueryData(stashesQueryKey(threadId), result.stashes);
      seedPromptHistory(api, threadId, result.promptHistory);
      return result;
    },
    enabled: thread !== undefined,
    staleTime: THREAD_HYDRATE_FRESH_MS,
    retry: false,
  });

  const value = useMemo<ThreadHydrationValue>(
    () => ({
      threadId,
      pending: query.isPending,
      fetching: query.isFetching,
      includesRecap: wantsRecap,
      includesSuggestions: wantsSuggestions,
      data: query.data,
      fetchedAt: query.dataUpdatedAt,
    }),
    [
      threadId,
      query.isPending,
      query.isFetching,
      query.data,
      query.dataUpdatedAt,
      wantsRecap,
      wantsSuggestions,
    ],
  );

  return (
    <ThreadHydrationContext.Provider value={value}>{children}</ThreadHydrationContext.Provider>
  );
}
