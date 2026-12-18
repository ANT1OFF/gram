import { WorkspaceId, type OrchestratorLedger, type WorkspaceState } from "@gram/contracts";
import {
  queryOptions,
  replaceEqualDeep,
  skipToken,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import * as Schema from "effect/Schema";
import { useCallback, useMemo, useRef } from "react";

import { useApi } from "@/api/context";
import type { Api } from "@/api/types";
import { useSubscription } from "@/lib/effects";
import { useAttentionStore } from "@/sidebar/attention";

import { createLedgerWatch, type LedgerWatch } from "./ledger-watch";
import { createStageHolds } from "./stage-model";

const NO_WORKSPACES: readonly WorkspaceState[] = [];

/**
 * Every workspace. `settled` is false until the list is in, so a page can tell "no such workspace"
 * from "not yet".
 */
export function useWorkspacesQuery(): {
  readonly workspaces: readonly WorkspaceState[];
  readonly settled: boolean;
  readonly error: unknown;
} {
  const api = useApi();
  const { data, isPending, error } = useQuery({
    queryKey: ["workspaces"],
    queryFn: () => api.listWorkspaces(),
    staleTime: Infinity,
    retry: false,
  });
  return { workspaces: data ?? NO_WORKSPACES, settled: !isPending, error };
}

export const useWorkspaces = (): readonly WorkspaceState[] => useWorkspacesQuery().workspaces;

/**
 * Every ledger goes through this on its way into the cache, so one the server built before a stage
 * was set here can't put the old stage back.
 */
export const stageHolds = createStageHolds();

const ledgerBuiltAt = new Map<WorkspaceId, number>();

/** Freshness timestamp (`builtAt`) of the latest received ledger for `workspaceId` (non-reactive). */
export const ledgerFreshnessAt = (workspaceId: WorkspaceId): number | undefined =>
  ledgerBuiltAt.get(workspaceId);

/**
 * Strips per-snapshot volatile timestamps (`builtAt`, `pendingRequests[].askedAt`) out of reactive
 * ledger data so TanStack Query's structural sharing preserves references when nothing shown changed.
 */
export const normalizeReactiveLedger = (ledger: OrchestratorLedger): OrchestratorLedger => ({
  ...ledger,
  builtAt: 0,
  features: (ledger.features ?? []).map((feature) => ({
    ...feature,
    workers: (feature.workers ?? []).map((worker) =>
      worker.pendingRequests === undefined || worker.pendingRequests.length === 0
        ? worker
        : {
            ...worker,
            pendingRequests: worker.pendingRequests.map(({ askedAt: _askedAt, ...rest }) => rest),
          },
    ),
  })),
});

const normalizeIncomingLedger = (raw: OrchestratorLedger): OrchestratorLedger => {
  ledgerBuiltAt.set(raw.workspaceId, raw.builtAt);
  return normalizeReactiveLedger(stageHolds.settle(raw));
};

const ledgerQuery = (api: Api, workspaceId: WorkspaceId | undefined) =>
  queryOptions({
    queryKey: ["orchestratorLedger", workspaceId ?? ""] as const,
    queryFn:
      workspaceId === undefined
        ? skipToken
        : async () => {
            const normalized = normalizeIncomingLedger(await api.orchestratorLedger(workspaceId));
            const previous = useAttentionStore.getState().ledgers[workspaceId];
            useAttentionStore
              .getState()
              .setLedger(
                previous === undefined ? normalized : replaceEqualDeep(previous, normalized),
              );
            return normalized;
          },
    retry: false,
  });

const watches = new WeakMap<Api, LedgerWatch>();

const watchFor = (api: Api, queryClient: QueryClient): LedgerWatch => {
  let watch = watches.get(api);
  if (watch === undefined) {
    watch = createLedgerWatch({
      open: (workspaceId, signal) => api.watchLedger(workspaceId, signal),
      publish: (ledger) => {
        const normalized = normalizeIncomingLedger(ledger);
        const stored =
          queryClient.setQueryData<OrchestratorLedger>(
            ["orchestratorLedger", ledger.workspaceId],
            normalized,
          ) ?? normalized;
        useAttentionStore.getState().setLedger(stored);
      },
    });
    watches.set(api, watch);
  }
  return watch;
};

/** Whether `api`'s connection streams the workspace's ledger now, so a refetch would read it twice. */
export const ledgerStreamLive = (api: Api, workspaceId: WorkspaceId): boolean =>
  watches.get(api)?.isLive(workspaceId) === true;

const isWorkspaceId = Schema.is(WorkspaceId);

function useLedgerWatch(workspaceIds: readonly WorkspaceId[]) {
  const api = useApi();
  const queryClient = useQueryClient();
  const key = workspaceIds.join(" ");
  useSubscription(() => {
    const watch = watchFor(api, queryClient);
    const releases = key
      .split(" ")
      .filter(isWorkspaceId)
      .map((id) => watch.retain(id));
    return () => releases.forEach((release) => release());
  }, [api, queryClient, key]);
}

const sameLedgerMap = <T>(
  previous: ReadonlyMap<WorkspaceId, T>,
  next: ReadonlyMap<WorkspaceId, T>,
): boolean => {
  if (previous.size !== next.size) return false;
  for (const [id, value] of next) {
    if (!previous.has(id) || !Object.is(previous.get(id), value)) return false;
  }
  return true;
};

/** One workspace's ledger, kept live for as long as something shows it. */
export function useOrchestratorLedger(workspaceId: WorkspaceId | undefined) {
  const api = useApi();
  useLedgerWatch(useMemo(() => (workspaceId === undefined ? [] : [workspaceId]), [workspaceId]));
  return useQuery({
    ...ledgerQuery(api, workspaceId),
    enabled: workspaceId !== undefined,
  });
}

/**
 * One slice of a workspace's ledger, structurally shared by TanStack Query so callers sit out
 * updates to unrelated workers or volatile fields.
 */
export function useOrchestratorLedgerSelect<T>(
  workspaceId: WorkspaceId | undefined,
  select: (ledger: OrchestratorLedger) => T,
) {
  const api = useApi();
  useLedgerWatch(useMemo(() => (workspaceId === undefined ? [] : [workspaceId]), [workspaceId]));
  return useQuery({
    ...ledgerQuery(api, workspaceId),
    enabled: workspaceId !== undefined,
    select,
  });
}

/** The ledgers of several workspaces by id, for the sidebar's feature states; missing until fetched. */
export function useOrchestratorLedgers(
  workspaceIds: readonly WorkspaceId[],
): ReadonlyMap<WorkspaceId, OrchestratorLedger> {
  return useOrchestratorLedgersSelect(workspaceIds, identityLedger);
}

const identityLedger = (ledger: OrchestratorLedger): OrchestratorLedger => ledger;

/**
 * Projects a ledger without volatile per-snapshot timestamps (`builtAt`, `pendingRequests[].askedAt`)
 * so TanStack Query's structural sharing keeps the reference stable when nothing shown changed.
 */
export const selectQuietLedger = normalizeReactiveLedger;

/**
 * Each workspace's ledger projected by `select`, reusing the previous `Map` while every selected
 * ledger keeps its reference.
 */
export function useOrchestratorLedgersSelect(
  workspaceIds: readonly WorkspaceId[],
  select: (ledger: OrchestratorLedger) => OrchestratorLedger,
): ReadonlyMap<WorkspaceId, OrchestratorLedger> {
  const api = useApi();
  useLedgerWatch(workspaceIds);
  const previous = useRef<ReadonlyMap<WorkspaceId, OrchestratorLedger>>(new Map());
  const combine = useCallback(
    (results: readonly { readonly data?: OrchestratorLedger | undefined }[]) => {
      const next = new Map<WorkspaceId, OrchestratorLedger>();
      for (const [index, id] of workspaceIds.entries()) {
        const value = results[index]?.data;
        if (value !== undefined) next.set(id, value);
      }
      if (sameLedgerMap(previous.current, next)) return previous.current;
      previous.current = next;
      return next;
    },
    [workspaceIds],
  );
  return useQueries({
    queries: workspaceIds.map((id) => ({ ...ledgerQuery(api, id), select })),
    combine,
  });
}
