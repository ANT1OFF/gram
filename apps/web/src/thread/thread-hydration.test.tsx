// @vitest-environment happy-dom
import {
  DEFAULT_SETTINGS,
  NotImplemented,
  StashId,
  TurnId,
  type DraftStash,
  type RecapView,
  type ThreadHydrateResult,
  type ThreadId,
  type ThreadSummary,
} from "@gram/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { composerRpc } from "@/api/composer/rpc";
import { ApiProvider } from "@/api/context";
import type { Api } from "@/api/types";
import { usePromptHistory } from "@/composer/history";
import { StashMenu } from "@/composer/stash-menu";
import { useServerSettings } from "@/settings-sync/store";
import { useSuggestionsStore } from "@/stores/suggestions";
import { useThreadsStore } from "@/stores/threads";

import { BrowserChip } from "./browser-chip";
import { RecapCard } from "./recap-card";
import { ThreadHydrationProvider } from "./thread-hydration";

const T1 = "t-hydrate-1" as ThreadId;
const T2 = "t-hydrate-2" as ThreadId;

const summaryOf = (id: ThreadId): ThreadSummary =>
  ({
    thread: {
      id,
      projectId: "p-1",
      title: id,
      userNamed: false,
      model: { agent: "claude", model: "opus" },
      mode: "default",
      checkout: { kind: "main", path: "/work/repo" },
      labels: [],
      pinned: false,
      parked: false,
      unread: false,
      createdAt: 1,
      lastActivityAt: 100,
    },
    status: "idle",
    pendingRequests: [],
    queue: [],
  }) as unknown as ThreadSummary;

afterEach(() => {
  cleanup();
  useThreadsStore.setState({ byId: {} });
  useServerSettings.setState({ settings: undefined });
  useSuggestionsStore.getState().reset();
});

function ThreadConsumers({ threadId }: { threadId: ThreadId }) {
  usePromptHistory(threadId);
  return (
    <>
      <BrowserChip threadId={threadId} />
      <RecapCard threadId={threadId} focused />
      <StashMenu threadId={threadId} onRestore={vi.fn()} onError={vi.fn()} />
    </>
  );
}

describe("ThreadHydrationProvider", () => {
  it("consolidates per-thread metadata into one threadHydrate call and reuses it on switch-back", async () => {
    useServerSettings.setState({ settings: { ...DEFAULT_SETTINGS } });
    useThreadsStore.setState({ byId: { [T1]: summaryOf(T1), [T2]: summaryOf(T2) } });

    const stash: DraftStash = {
      id: StashId.make("stash-0001"),
      threadId: T1,
      text: "stashed thought",
      attachments: [],
      createdAt: 10,
    };
    const recap: RecapView = {
      threadId: T1,
      recap: { recap: "Wrapped up tests.", next: null, replies: ["Push it"] },
      lastActiveAt: 100,
      turnId: TurnId.make("turn-1"),
    };
    const payloads: Record<string, ThreadHydrateResult> = {
      [T1]: {
        browserStatus: { state: "on" },
        stashes: [stash],
        promptHistory: ["older prompt"],
        recap,
        suggestions: null,
      },
      [T2]: {
        browserStatus: { state: "off" },
        stashes: [],
        promptHistory: [],
        recap: null,
        suggestions: null,
      },
    };

    const threadHydrate = vi.fn(async (id: ThreadId) => payloads[id]!);
    const threadBrowserStatus = vi.fn(async () => ({ state: "off" as const }));
    const listStashes = vi.fn(async () => []);
    const promptHistory = vi.fn(async () => []);
    const threadRecap = vi.fn(async () => null);
    const listWorkspaces = vi.fn(async () => []);
    const recordHelperEvent = vi.fn(async () => {});

    const api = {
      threadHydrate,
      threadBrowserStatus,
      listStashes,
      promptHistory,
      threadRecap,
      listWorkspaces,
      recordHelperEvent,
      threadFeed: async function* () {},
    } as unknown as Api;

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderThread = (id: ThreadId) => (
      <QueryClientProvider client={queryClient}>
        <ApiProvider api={api}>
          <ThreadHydrationProvider threadId={id} focused conversationOnly={false}>
            <ThreadConsumers threadId={id} />
          </ThreadHydrationProvider>
        </ApiProvider>
      </QueryClientProvider>
    );

    const view = render(renderThread(T1));

    await waitFor(() => expect(screen.getByTestId("pane-browser")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("stash-trigger").textContent).toBe("1"));
    await waitFor(() =>
      expect(screen.getByTestId("recap-text").textContent).toBe("Wrapped up tests."),
    );

    expect(threadHydrate).toHaveBeenCalledTimes(1);
    expect(threadHydrate).toHaveBeenCalledWith(T1, expect.objectContaining({ includeRecap: true }));
    expect(threadBrowserStatus).not.toHaveBeenCalled();
    expect(listStashes).not.toHaveBeenCalled();
    expect(promptHistory).not.toHaveBeenCalled();
    expect(threadRecap).not.toHaveBeenCalled();

    // Switch to T2, then back to T1: T1 is served from cache with zero additional RPCs.
    view.rerender(renderThread(T2));
    await waitFor(() => expect(threadHydrate).toHaveBeenCalledTimes(2));

    view.rerender(renderThread(T1));
    await waitFor(() => expect(screen.getByTestId("stash-trigger").textContent).toBe("1"));
    expect(threadHydrate).toHaveBeenCalledTimes(2);
    expect(threadBrowserStatus).not.toHaveBeenCalled();
    expect(listStashes).not.toHaveBeenCalled();
    expect(promptHistory).not.toHaveBeenCalled();
    expect(threadRecap).not.toHaveBeenCalled();
    // Workspace list stays cached across every thread switch.
    expect(listWorkspaces).toHaveBeenCalledTimes(1);

    // After TTL expiry, switching back to a previously visited thread refetches only via
    // `threadHydrate`, never fanning out into individual per-thread RPCs alongside it.
    await queryClient.invalidateQueries({ queryKey: ["threadHydrate"], refetchType: "none" });
    await queryClient.invalidateQueries({ queryKey: ["threadBrowser"], refetchType: "none" });
    await queryClient.invalidateQueries({ queryKey: ["stashes"], refetchType: "none" });
    view.rerender(renderThread(T2));
    await waitFor(() => expect(threadHydrate).toHaveBeenCalledTimes(3));
    expect(threadBrowserStatus).not.toHaveBeenCalled();
    expect(listStashes).not.toHaveBeenCalled();
    expect(promptHistory).not.toHaveBeenCalled();
    expect(threadRecap).not.toHaveBeenCalled();
  });

  it("falls back to individual RPCs when an older server lacks thread.hydrate", async () => {
    const client = {
      "thread.hydrate": () => Effect.fail(new NotImplemented({ rpc: "thread.hydrate" })),
      "thread.browserStatus": () => Effect.succeed({ state: "off" as const }),
      "thread.stash.list": () => Effect.succeed({ stashes: [] }),
      "thread.promptHistory": () => Effect.succeed({ prompts: ["legacy prompt"] }),
      "thread.recap": () => Effect.succeed(null),
      "thread.suggestions": () => Effect.succeed(null),
    };
    const rpc = composerRpc({ client: client as never, connection: {} as never });
    const result = await rpc.threadHydrate(T1, { includeRecap: true, includeSuggestions: true });
    expect(result).toEqual({
      browserStatus: { state: "off" },
      stashes: [],
      promptHistory: ["legacy prompt"],
      recap: null,
      suggestions: null,
    });
  });
});
