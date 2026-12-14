// @vitest-environment happy-dom
import type {
  GitState,
  OrchestratorLedger,
  ProjectId,
  RequestId,
  ThreadId,
  ThreadSummary,
  WorkspaceId,
} from "@gram/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Profiler, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { ApiProvider } from "@/api/context";
import type { Api } from "@/api/types";
import {
  ledgerFreshnessAt,
  useOrchestratorLedger,
  useOrchestratorLedgerSelect,
} from "@/orchestration/use-orchestration";
import { useAttentionStore } from "@/sidebar/attention";

import {
  useHasThreads,
  useThreadCount,
  useThreadGit,
  useThreadMeta,
  useThreadStatus,
  useThreadTitle,
} from "./thread-selectors";
import { useThreadsStore } from "./threads";

const T1 = "t-slice-1" as ThreadId;
const T2 = "t-slice-2" as ThreadId;
const W1 = "w-slice-1" as WorkspaceId;
const P1 = "p-slice-1" as ProjectId;

const summaryOf = (
  id: ThreadId,
  title: string,
  overrides?: Partial<ThreadSummary>,
): ThreadSummary => ({
  thread: {
    id,
    projectId: P1,
    title,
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
  ...overrides,
});

const gitOf = (branch: string, changedFiles = 0): GitState =>
  ({
    repo: true,
    branch,
    ahead: 0,
    behind: 0,
    changedFiles,
    stagedFiles: 0,
    untrackedFiles: 0,
  }) as unknown as GitState;

afterEach(() => {
  cleanup();
  useThreadsStore.setState({ byId: {}, statusDetail: {}, usage: {}, plans: {} });
  useAttentionStore.setState({ ledgers: {} });
});

function CountProbe() {
  const has = useHasThreads();
  const total = useThreadCount();
  return <span data-testid="count">{has ? total : 0}</span>;
}

describe("thread store slices and field-level selector hooks", () => {
  it("isolates stable identity subscribers from volatile status, activity, git, and usage ticks", () => {
    const counts = { title: 0, meta: 0, count: 0, git: 0, status: 0 };
    const counted = (key: keyof typeof counts, children: ReactNode) => (
      <Profiler
        id={key}
        onRender={() => {
          counts[key]++;
        }}
      >
        {children}
      </Profiler>
    );

    function TitleProbe() {
      const title = useThreadTitle(T1);
      return <span data-testid="title">{title}</span>;
    }
    function MetaProbe() {
      const meta = useThreadMeta(T1);
      return <span data-testid="meta">{meta?.title}</span>;
    }
    function GitProbe() {
      const git = useThreadGit(T1);
      return <span data-testid="git">{git?.branch ?? "none"}</span>;
    }
    function StatusProbe() {
      const status = useThreadStatus(T1);
      return <span data-testid="status">{status}</span>;
    }

    const { applyEvent } = useThreadsStore.getState();
    applyEvent({
      type: "threads.snapshot",
      threads: [
        summaryOf(T1, "Alpha", { git: gitOf("feat/a") }),
        summaryOf(T2, "Beta", { git: gitOf("feat/b") }),
      ],
    });

    const view = render(
      <>
        {counted("title", <TitleProbe />)}
        {counted("meta", <MetaProbe />)}
        {counted("count", <CountProbe />)}
        {counted("git", <GitProbe />)}
        {counted("status", <StatusProbe />)}
      </>,
    );

    const baseline = { ...counts };

    // Streaming bursts on T1 and T2: statusDetail ticks, lastActivityAt upserts, git & usage updates.
    act(() => {
      applyEvent({ type: "thread.status", threadId: T1, status: "idle", detail: "Reading a.ts" });
      applyEvent({ type: "thread.status", threadId: T1, status: "idle", detail: "Reading b.ts" });
      applyEvent({
        type: "thread.upsert",
        thread: {
          ...useThreadsStore.getState().byId[T1]!.thread,
          lastActivityAt: 200,
          revision: 2,
        },
      });
      applyEvent({
        type: "thread.upsert",
        thread: {
          ...useThreadsStore.getState().byId[T2]!.thread,
          lastActivityAt: 300,
          revision: 3,
        },
      });
      applyEvent({ type: "git.state", threadId: T2, state: gitOf("feat/b", 3) });
      applyEvent({
        type: "thread.usage",
        threadId: T1,
        usage: {
          tokens: { inputTokens: 100, outputTokens: 50 },
          contextWindow: 1000,
          costUsd: 0.01,
        },
      });
    });

    expect(counts.title).toBe(baseline.title);
    expect(counts.meta).toBe(baseline.meta);
    expect(counts.count).toBe(baseline.count);
    expect(counts.git).toBe(baseline.git);
    expect(counts.status).toBe(baseline.status);

    // Git update on T1 only re-renders GitProbe.
    act(() => {
      applyEvent({ type: "git.state", threadId: T1, state: gitOf("feat/a-next", 1) });
    });
    expect(view.getByTestId("git").textContent).toBe("feat/a-next");
    expect(counts.git).toBe(baseline.git + 1);
    expect(counts.title).toBe(baseline.title);
    expect(counts.meta).toBe(baseline.meta);
    expect(counts.status).toBe(baseline.status);

    // Status transition on T1 only re-renders StatusProbe.
    act(() => {
      applyEvent({ type: "thread.status", threadId: T1, status: "running", detail: "Testing" });
    });
    expect(view.getByTestId("status").textContent).toBe("running");
    expect(counts.status).toBe(baseline.status + 1);
    expect(counts.title).toBe(baseline.title);
    expect(counts.meta).toBe(baseline.meta);
    expect(counts.git).toBe(baseline.git + 1);

    // Renaming T1 updates TitleProbe & MetaProbe, leaving GitProbe & StatusProbe still.
    act(() => {
      applyEvent({
        type: "thread.upsert",
        thread: {
          ...useThreadsStore.getState().byId[T1]!.thread,
          title: "Alpha renamed",
          revision: 4,
        },
      });
    });
    expect(view.getByTestId("title").textContent).toBe("Alpha renamed");
    expect(view.getByTestId("meta").textContent).toBe("Alpha renamed");
    expect(counts.title).toBe(baseline.title + 1);
    expect(counts.meta).toBe(baseline.meta + 1);
    expect(counts.git).toBe(baseline.git + 1);
    expect(counts.status).toBe(baseline.status + 1);
  });

  it("preserves unchanged slice references across reconnect snapshots and direct setState", () => {
    const { applyEvent } = useThreadsStore.getState();
    const s1 = summaryOf(T1, "One", { git: gitOf("main") });
    const s2 = summaryOf(T2, "Two", { git: gitOf("dev") });

    applyEvent({ type: "threads.snapshot", threads: [s1, s2] });
    const beforeMeta = useThreadsStore.getState().meta;
    const beforeMeta1 = beforeMeta[T1];
    const beforeGit1 = useThreadsStore.getState().git[T1];

    // Identical reconnect snapshot keeps the exact slice and entry references.
    applyEvent({
      type: "threads.snapshot",
      threads: [
        summaryOf(T1, "One", { git: gitOf("main") }),
        summaryOf(T2, "Two", { git: gitOf("dev") }),
      ],
    });
    expect(useThreadsStore.getState().meta).toBe(beforeMeta);
    expect(useThreadsStore.getState().meta[T1]).toBe(beforeMeta1);
    expect(useThreadsStore.getState().git[T1]).toBe(beforeGit1);

    // Direct setState({ byId }) reconciles meta/runtime/git automatically for compatibility.
    useThreadsStore.setState({
      byId: { [T1]: summaryOf(T1, "Updated via setState", { status: "running" }) },
    });
    expect(useThreadsStore.getState().meta[T1]?.title).toBe("Updated via setState");
    expect(useThreadsStore.getState().meta[T2]).toBeUndefined();
    expect(useThreadsStore.getState().runtime[T1]?.status).toBe("running");
  });
});

describe("reactive orchestrator ledger timestamp stripping", () => {
  it("drops volatile builtAt and pendingRequests[].askedAt before caching so unchanged snapshots cause zero re-renders", async () => {
    const ledgerAt = (
      builtAt: number,
      askedAt: number,
      state: "working" | "idle" = "working",
    ): OrchestratorLedger =>
      ({
        workspaceId: W1,
        builtAt,
        features: [
          {
            feature: "f1",
            workers: [
              {
                threadId: T1,
                title: "Worker 1",
                feature: "f1",
                project: "repo",
                state,
                status: "running",
                userIntervened: false,
                pendingRequests: [
                  {
                    kind: "approval",
                    requestId: "req-1" as RequestId,
                    ageMin: 1,
                    askedAt,
                  },
                ],
                waits: [],
              },
            ],
          },
        ],
        questions: [],
      }) as unknown as OrchestratorLedger;

    let pushLedger: ((ledger: OrchestratorLedger) => void) | undefined;
    const api = {
      orchestratorLedger: async () => ledgerAt(1_000, 900),
      watchLedger: async function* (_workspaceId: WorkspaceId, signal: AbortSignal) {
        while (!signal.aborted) {
          const next = await new Promise<OrchestratorLedger | undefined>((resolve) => {
            pushLedger = resolve;
            signal.addEventListener("abort", () => resolve(undefined), { once: true });
          });
          if (next === undefined) return;
          yield next;
        }
      },
    } as unknown as Api;

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let wholeCommits = 0;
    let selectCommits = 0;

    function WholeLedgerProbe() {
      const { data } = useOrchestratorLedger(W1);
      return <span data-testid="whole">{data?.features[0]?.workers[0]?.state ?? "loading"}</span>;
    }
    function SelectLedgerProbe() {
      const { data } = useOrchestratorLedgerSelect(W1, (l) => l.features[0]?.workers[0]?.state);
      return <span data-testid="selected">{data ?? "loading"}</span>;
    }

    const view = render(
      <QueryClientProvider client={queryClient}>
        <ApiProvider api={api}>
          <Profiler
            id="whole"
            onRender={() => {
              wholeCommits++;
            }}
          >
            <WholeLedgerProbe />
          </Profiler>
          <Profiler
            id="selected"
            onRender={() => {
              selectCommits++;
            }}
          >
            <SelectLedgerProbe />
          </Profiler>
        </ApiProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(view.getByTestId("whole").textContent).toBe("working"));
    await waitFor(() => expect(pushLedger).toBeDefined());
    expect(ledgerFreshnessAt(W1)).toBe(1_000);

    const wholeBefore = wholeCommits;
    const selectBefore = selectCommits;
    const attentionBefore = useAttentionStore.getState().ledgers[W1];

    // Push snapshots where only volatile builtAt and pendingRequests[].askedAt advance.
    for (let i = 1; i <= 3; i++) {
      await act(async () => {
        pushLedger?.(ledgerAt(1_000 + i * 500, 900 + i * 500));
        await Promise.resolve();
      });
    }

    expect(ledgerFreshnessAt(W1)).toBe(2_500);
    expect(wholeCommits).toBe(wholeBefore);
    expect(selectCommits).toBe(selectBefore);
    expect(useAttentionStore.getState().ledgers[W1]).toBe(attentionBefore);

    // Real state change propagates cleanly.
    await act(async () => {
      pushLedger?.(ledgerAt(3_000, 2_900, "idle"));
      await Promise.resolve();
    });
    await waitFor(() => expect(view.getByTestId("selected").textContent).toBe("idle"));
    expect(view.getByTestId("whole").textContent).toBe("idle");
    expect(ledgerFreshnessAt(W1)).toBe(3_000);
  });
});
