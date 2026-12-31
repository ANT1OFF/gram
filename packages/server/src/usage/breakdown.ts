import {
  USAGE_BREAKDOWN_THREADS,
  type UsageBreakdown,
  type UsageModelShare,
  type UsageHistoryProvider,
  type UsageProvider,
  type UsageThreadRole,
  type UsageTotals,
} from "@gram/contracts";
import { addTotals, emptyTotals, type UsageRecord } from "./aggregate.ts";

const BREAKDOWN_MODELS = 16;

interface Tally {
  totals: UsageTotals;
  readonly models: Map<string, UsageModelShare>;
}
const tally = (): Tally => ({ totals: emptyTotals(), models: new Map() });
const countInto = (
  into: Tally,
  provider: UsageProvider,
  model: string | null,
  totals: UsageTotals,
) => {
  into.totals = addTotals(into.totals, totals);
  const key = JSON.stringify([provider, model]);
  const previous = into.models.get(key)?.totalTokens ?? 0;
  into.models.set(key, { provider, model, totalTokens: previous + totals.totalTokens });
};
const mergeInto = (into: Tally, from: Tally) => {
  into.totals = addTotals(into.totals, from.totals);
  for (const [key, share] of from.models) {
    const previous = into.models.get(key)?.totalTokens ?? 0;
    into.models.set(key, { ...share, totalTokens: previous + share.totalTokens });
  }
};
const shown = (from: Tally) => ({
  totals: from.totals,
  models: [...from.models.values()]
    .toSorted((a, b) => b.totalTokens - a.totalTokens)
    .slice(0, BREAKDOWN_MODELS),
});
const largestFirst = <T extends { readonly totals: UsageTotals }>(rows: T[]): T[] =>
  rows.toSorted((a, b) => b.totals.totalTokens - a.totals.totalTokens);

/**
 * The provider of a CLI session Gram never ran: history-merge gives one the thread id
 * `["cli", provider, session]`. Undefined for any Gram thread.
 */
export function outsideProvider(threadId: string): UsageHistoryProvider | undefined {
  if (!threadId.startsWith('["cli",')) return undefined;
  try {
    const parsed: unknown = JSON.parse(threadId);
    if (!Array.isArray(parsed) || parsed[0] !== "cli") return undefined;
    const provider: unknown = parsed[1];
    return provider === "claude" || provider === "codex" ? provider : undefined;
  } catch {
    return undefined;
  }
}

/** A thread as it is stored now, open or closed; absent once it is gone. */
export interface BreakdownThread {
  readonly title: string | null;
  readonly workspaceId: string | null;
  readonly role: string | null;
}

/** The stored threads and workspace names a breakdown needs, by id, open and closed alike. */
export interface BreakdownNames {
  readonly threads: ReadonlyMap<string, BreakdownThread>;
  readonly workspaces: ReadonlyMap<string, string | null>;
}

const roleOf = (thread: BreakdownThread | undefined): UsageThreadRole =>
  thread?.role === "orchestrator"
    ? "orchestrator"
    : thread?.role === "dream"
      ? "dream"
      : thread?.workspaceId != null
        ? "worker"
        : "solo";

/**
 * Collects what `aggregateUsage` counts, by thread and by CLI session, so the breakdown sums to the
 * overview's totals: every counted record lands in exactly one workspace, Solo, or Outside Gram.
 */
export function breakdownCollector() {
  const threads = new Map<string, Tally>();
  const beside = { tally: tally(), answers: 0 };
  const outside = new Map<UsageHistoryProvider, { tally: Tally; sessions: Set<string> }>();
  return {
    onCounted: (record: UsageRecord, provider: UsageProvider, totals: UsageTotals) => {
      const cli = outsideProvider(record.thread_id);
      if (cli !== undefined) {
        const entry = outside.get(cli) ?? { tally: tally(), sessions: new Set<string>() };
        countInto(entry.tally, provider, record.model, totals);
        entry.sessions.add(record.thread_id);
        outside.set(cli, entry);
        return;
      }
      const entry = threads.get(record.thread_id) ?? tally();
      countInto(entry, provider, record.model, totals);
      threads.set(record.thread_id, entry);
      if (record.side !== true) return;
      countInto(beside.tally, provider, record.model, totals);
      beside.answers++;
    },
    threadIds: (): string[] => [...threads.keys()],
    build: (
      stored: ReadonlyMap<string, BreakdownThread>,
      workspaceNames: ReadonlyMap<string, string | null>,
    ): UsageBreakdown => {
      const workspaces = new Map<string, { tally: Tally; threads: number }>();
      const solo = { tally: tally(), threads: 0 };
      const named: UsageBreakdown["threads"][number][] = [];
      for (const [threadId, counted] of threads) {
        const thread = stored.get(threadId);
        const workspaceId = thread?.workspaceId ?? null;
        const group =
          workspaceId === null
            ? solo
            : (workspaces.get(workspaceId) ?? { tally: tally(), threads: 0 });
        mergeInto(group.tally, counted);
        group.threads++;
        if (workspaceId !== null) workspaces.set(workspaceId, group);
        named.push({
          threadId,
          title: thread?.title ?? null,
          workspaceId,
          role: roleOf(thread),
          ...shown(counted),
        });
      }
      return {
        workspaces: largestFirst(
          [...workspaces].map(([workspaceId, group]) => ({
            workspaceId,
            name: workspaceNames.get(workspaceId) ?? null,
            threads: group.threads,
            ...shown(group.tally),
          })),
        ),
        solo: { threads: solo.threads, ...shown(solo.tally) },
        threads: largestFirst(named).slice(0, USAGE_BREAKDOWN_THREADS),
        outside: largestFirst(
          [...outside].map(([provider, entry]) => ({
            provider,
            sessions: entry.sessions.size,
            ...shown(entry.tally),
          })),
        ),
        ...(beside.answers === 0
          ? {}
          : { sideChats: { answers: beside.answers, ...shown(beside.tally) } }),
      };
    },
  };
}
