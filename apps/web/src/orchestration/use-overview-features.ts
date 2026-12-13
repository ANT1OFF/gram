import { ThreadId, type WorkspaceId } from "@gram/contracts";
import { useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";

import { useLayoutSync } from "@/lib/effects";
import { useThreadsStore } from "@/stores/threads";
import { useSame } from "@/stores/use-same";

import { askKeysByThread } from "./ask-model";
import { useWorkspaceAsks } from "./ask-stack";
import { useAnsweredWorkers } from "./needs-you-store";
import {
  overviewFeatures,
  reuseOverviewFeatures,
  type OverviewFeature,
  type ReportNext,
  type RunningWorker,
} from "./overview-model";
import { workingWorkerThreads } from "./tree-model";
import { useFeatureCards } from "./use-feature-cards";
import { selectQuietLedger, useOrchestratorLedgerSelect } from "./use-orchestration";
import { useWorkerWaitings } from "./use-waiting-on";
import { ledgerWorkersOver, workerActivities, workerTones } from "./workers-model";

/**
 * The live workers of `workspaceId` by feature, from its cards, and the ask each one waits on. Only
 * the workspace the window is on reads its cards.
 */
export function useOverviewFeatures(workspaceId: WorkspaceId): readonly OverviewFeature[] {
  const cards = useFeatureCards(workspaceId);
  const all = useWorkspaceAsks();
  const asks = all.find((each) => each.workspaceId === workspaceId)?.asks;
  const ledger = useOrchestratorLedgerSelect(workspaceId, selectQuietLedger).data;
  const over = useThreadsStore(
    useSame((s) => (ledger === undefined ? undefined : ledgerWorkersOver(ledger, s.byId))),
  );
  const activities = useThreadsStore(
    useSame((s) => workerActivities(ledger, s.byId, s.statusDetail)),
  );
  const flat = useThreadsStore(
    useShallow((s) =>
      workingWorkerThreads(s.byId, s.statusDetail, workspaceId).flatMap((each) => [
        each.thread.id,
        each.thread.title,
        each.thread.spawnedBy?.feature ?? "",
      ]),
    ),
  );
  const asking = useMemo(() => new Set(askKeysByThread(asks ?? []).keys()), [asks]);
  const answered = useAnsweredWorkers();
  const tones = useThreadsStore(
    useSame(
      (s) =>
        workerTones(
          ledger,
          workingWorkerThreads(s.byId, s.statusDetail, workspaceId).map((t) => t.thread.id),
          { byId: s.byId, statusDetail: s.statusDetail, asking, answered },
        ).tones,
    ),
  );
  const waits = useWorkerWaitings(ledger, asking);
  const previousRef = useRef<readonly OverviewFeature[]>([]);
  const features = useMemo(() => {
    const running: RunningWorker[] = [];
    for (let i = 0; i + 2 < flat.length; i += 3) {
      running.push({
        threadId: ThreadId.make(flat[i]!),
        title: flat[i + 1]!,
        feature: flat[i + 2]!,
      });
    }
    const keys = askKeysByThread(asks ?? []);
    const held = new Set(
      ledger?.features.flatMap((feature) =>
        feature.workers.filter((worker) => worker.userIntervened).map((worker) => worker.threadId),
      ),
    );
    const reports = new Map<ThreadId, ReportNext>();
    for (const worker of ledger?.features.flatMap((feature) => feature.workers) ?? []) {
      const report = worker.lastReport;
      if (report !== undefined) {
        reports.set(worker.threadId, {
          at: report.at,
          nextStep: report.evidence?.nextStep,
        });
      }
    }
    const built = overviewFeatures(
      cards,
      keys,
      over,
      running,
      held,
      activities,
      reports,
      tones,
      waits,
    );
    return reuseOverviewFeatures(previousRef.current, built);
  }, [cards, asks, ledger, over, flat, activities, tones, waits]);
  useLayoutSync(() => {
    previousRef.current = features;
  }, [features]);
  return features;
}
