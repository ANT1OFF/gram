import type { OrchestratorLedger, ThreadId, ThreadSummary, WorkspaceId } from "@gram/contracts";
import { useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { createStatusHold } from "@/sidebar/hysteresis";
import { useThreadsStore } from "@/stores/threads";
import { useSame } from "@/stores/use-same";

import {
  workingCount,
  workingWorkerThreads,
  workspaceStatus,
  workspaceTrees,
  type WorkspaceStatus,
} from "./tree-model";
import { useAnsweredWorkers } from "./needs-you-store";
import { askedQuestions, useWorkspaceAsks } from "./ask-stack";
import {
  selectQuietLedger,
  useOrchestratorLedgersSelect,
  useWorkspaces,
} from "./use-orchestration";
import { workerTones } from "./workers-model";

/**
 * A workspace's live workers and how many of them work now, by their tones (`workerTones`): what
 * the sidebar's orchestrator line and the compact rail's tile both count, folded or open.
 */
export function useWorkerTally(
  workspaceId: WorkspaceId,
  ledger: OrchestratorLedger | undefined,
  asking: ReadonlySet<ThreadId>,
): { readonly live: number; readonly working: number } {
  const answered = useAnsweredWorkers();
  const [live, working] = useThreadsStore(
    useShallow((s) => {
      const running = workingWorkerThreads(s.byId, s.statusDetail, workspaceId).map(
        (each) => each.thread.id,
      );
      const tally = workerTones(ledger, running, {
        byId: s.byId,
        statusDetail: s.statusDetail,
        asking,
        answered,
      });
      return [tally.live, tally.working] as const;
    }),
  );
  return { live, working };
}

const WORKSPACE_STATUS_HOLD_MS = 5_000;

const holdsNot = (from: WorkspaceStatus, to: WorkspaceStatus): boolean =>
  to === "needsYou" || to === "parked" || from === "parked";

/**
 * Each workspace's status as the sidebar shows it, which is its lane. Moves into Needs you, in and out
 * of Parked, and a workspace's first status apply at once; any other move waits
 * `WORKSPACE_STATUS_HOLD_MS`, so a tree doesn't change lane on every quick turn of a worker.
 */
export function useWorkspaceStatuses(): {
  readonly statuses: ReadonlyMap<WorkspaceId, WorkspaceStatus>;
  readonly ledgers: ReadonlyMap<WorkspaceId, OrchestratorLedger>;
} {
  const workspaces = useWorkspaces();
  const ids = useMemo(() => workspaces.map((state) => state.workspace.id), [workspaces]);
  const ledgers = useOrchestratorLedgersSelect(ids, selectQuietLedger);
  const asks = useWorkspaceAsks();
  const questions = useMemo(
    () =>
      new Map(
        asks.map((w) => {
          const asked = askedQuestions(w.asks);
          return [w.workspaceId, asked.questions.length + asked.workerQuestions.length] as const;
        }),
      ),
    [asks],
  );
  const target = useThreadsStore(
    useSame((s) => {
      const own: ThreadSummary[] = [];
      for (const summary of Object.values(s.byId)) {
        if (summary?.thread.workspaceId !== undefined) own.push(summary);
      }
      const trees = workspaceTrees(workspaces, own, ledgers);
      return new Map(
        trees.map((tree) => [
          tree.workspace.id,
          workspaceStatus(tree, {
            questions: questions.get(tree.workspace.id) ?? 0,
            working: workingCount(tree, s.statusDetail),
          }),
        ]),
      );
    }),
  );

  const [hold] = useState(() =>
    createStatusHold<WorkspaceId, WorkspaceStatus>(WORKSPACE_STATUS_HOLD_MS, holdsNot),
  );
  useEffect(() => hold.update(target), [hold, target]);
  useEffect(() => () => hold.dispose(), [hold]);
  const held = useStore(hold.store, (s) => s.shown);
  const shown = useMemo(
    () => new Map([...target].map(([id, status]) => [id, held.get(id) ?? status])),
    [target, held],
  );

  return { statuses: shown, ledgers };
}
