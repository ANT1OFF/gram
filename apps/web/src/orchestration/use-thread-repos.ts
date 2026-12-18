import {
  ledgerPrsOf,
  type OrchestratorLedger,
  type ThreadId,
  type WorkerPr,
} from "@gram/contracts";
import { useCallback, useMemo } from "react";

import { useThreadsStore } from "@/stores/threads";

import { workerHeadRepos, type WorkerHeadRepos } from "./board-model";
import { useOrchestratorLedgerSelect } from "./use-orchestration";

/** The repositories a thread works in, as its other surfaces name them, and its worker's PR rows. */
export interface ThreadRepos {
  /** Its own repository first; `others` empty for a thread in one. */
  readonly names: WorkerHeadRepos | undefined;
  /** What its worker's ledger row knows of each PR (its local check), for a worker; else none. */
  readonly ledgerPrs: readonly WorkerPr[];
}

const NONE: readonly WorkerPr[] = [];

/**
 * The thread's repositories by the names its worker's ledger row gives them, else by their folders,
 * and the ledger's PR rows. `names` is undefined until the thread is known.
 */
export function useThreadRepos(threadId: ThreadId): ThreadRepos {
  const thread = useThreadsStore((s) => s.byId[threadId]?.thread);
  const selectEntry = useCallback(
    (ledger: OrchestratorLedger) =>
      ledger.features
        .flatMap((feature) => feature.workers)
        .find((worker) => worker.threadId === threadId),
    [threadId],
  );
  const { data: entry } = useOrchestratorLedgerSelect(
    thread?.spawnedBy === undefined ? undefined : thread.workspaceId,
    selectEntry,
  );
  return useMemo(
    () => ({
      names: thread === undefined ? undefined : workerHeadRepos(thread, entry),
      ledgerPrs: entry === undefined ? NONE : ledgerPrsOf(entry),
    }),
    [thread, entry],
  );
}
