import { hasJobActivity, workerHasOngoingWork, type WorkspaceId } from "@gram/contracts";
import { useMemo } from "react";
import { useThreadsStore } from "@/stores/threads";
import { useSame } from "@/stores/use-same";
import { useAnsweredWorkers } from "./needs-you-store";
import { useWorkspaceAsks } from "./ask-stack";
import { askKeysByThread } from "./ask-model";
import type { RailFacts } from "./rail-model";
import { useFeatureCards } from "./use-feature-cards";
import { useOrchestratorLedger } from "./use-orchestration";
import { useWorkerWaitings } from "./use-waiting-on";
import { workingWorkerThreads } from "./tree-model";
import { ledgerWorkersOver, workerActivities, workerTones } from "./workers-model";

/** Who has an open ask in the workspace's stack, and each thread's live status. */
export function useRailFacts(workspaceId: WorkspaceId | undefined): RailFacts {
  const all = useWorkspaceAsks();
  const cards = useFeatureCards(workspaceId);
  const workers = useMemo(
    () => cards.flatMap((card) => card.workers.map((worker) => worker.threadId)),
    [cards],
  );
  const jobs = useThreadsStore(
    useSame((s) => new Set(workers.filter((id) => hasJobActivity(s.byId[id]?.thread)))),
  );
  const statuses = useThreadsStore(
    useSame((s) =>
      Object.fromEntries(workers.map((threadId) => [threadId, s.byId[threadId]?.status])),
    ),
  );
  const ledger = useOrchestratorLedger(workspaceId).data;
  const activity = useThreadsStore(
    useSame((s) => workerActivities(ledger, s.byId, s.statusDetail)),
  );
  const over = useThreadsStore(
    useSame((s) => (ledger === undefined ? undefined : ledgerWorkersOver(ledger, s.byId))),
  );
  const running = useThreadsStore(
    useSame(
      (s) =>
        new Set(
          workspaceId === undefined
            ? []
            : workingWorkerThreads(s.byId, s.statusDetail, workspaceId).map((t) => t.thread.id),
        ),
    ),
  );
  const ongoing = useMemo(
    () =>
      new Set(
        (ledger?.features ?? []).flatMap((feature) =>
          feature.workers.flatMap((worker) =>
            workerHasOngoingWork(worker) ? [worker.threadId] : [],
          ),
        ),
      ),
    [ledger],
  );
  const asking = useMemo(
    () =>
      new Set(
        askKeysByThread(all.find((each) => each.workspaceId === workspaceId)?.asks ?? []).keys(),
      ),
    [all, workspaceId],
  );
  const answered = useAnsweredWorkers();
  const tones = useThreadsStore(
    useSame(
      (s) =>
        workerTones(
          ledger,
          workspaceId === undefined
            ? []
            : workingWorkerThreads(s.byId, s.statusDetail, workspaceId).map((t) => t.thread.id),
          { byId: s.byId, statusDetail: s.statusDetail, asking, answered },
        ).tones,
    ),
  );
  const waiting = useWorkerWaitings(ledger, asking);
  return useMemo(
    () => ({
      asking,
      answered,
      jobs,
      ongoing,
      activity,
      tones,
      over,
      running,
      waiting,
      status: (threadId) =>
        Object.hasOwn(statuses, threadId)
          ? statuses[threadId]
          : useThreadsStore.getState().byId[threadId]?.status,
    }),
    [asking, answered, jobs, ongoing, activity, tones, over, running, waiting, statuses],
  );
}
