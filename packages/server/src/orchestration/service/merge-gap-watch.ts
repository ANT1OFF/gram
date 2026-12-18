import { ThreadId, type WorkspaceId } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import { mergeGapKey, mergeGapsOf, nextMergeGapDue } from "../merge-gaps.ts";
import type { Digests } from "./digests.ts";
import type { OrchestrationKit } from "./kit.ts";
import type { LedgerWatch } from "./ledger-watch.ts";

/** How soon after a worker's git state moves its workspace's merge gaps are looked at again. */
export const MERGE_GAP_POKE = Duration.seconds(30);

/**
 * Wakes the orchestrator once when a worker's PR crosses a merge-gap threshold (`mergeGapsOf`),
 * and again only after the gap closed and opened anew. A worker's git state moving looks soon; the
 * next threshold due (`nextMergeGapDue`) looks then, so a gap is heard of with nothing else moving.
 */
export const makeMergeGapWatch = (
  kit: OrchestrationKit,
  deps: { readonly survey: LedgerWatch["survey"]; readonly wakeFor: Digests["wakeFor"] },
) => {
  const { findWorkspace, signals, readySince, mergeGapsTold, mergeGapTimers, workerWorkspaces } =
    kit;

  const later = (
    workspaceId: WorkspaceId,
    timer: string,
    after: Duration.Duration,
    keep: boolean,
  ) =>
    FiberMap.run(
      mergeGapTimers,
      `${workspaceId} ${timer}`,
      Effect.sleep(after).pipe(
        Effect.andThen(signals.offer({ type: "mergeGapCheck", workspaceId })),
      ),
      { onlyIfMissing: keep },
    );

  const poke = (threadId: ThreadId) => {
    const workspaceId = workerWorkspaces.get(threadId);
    return workspaceId === undefined
      ? Effect.void
      : later(workspaceId, "poke", MERGE_GAP_POKE, true);
  };

  const check = (workspaceId: WorkspaceId) =>
    Effect.gen(function* () {
      const state = yield* findWorkspace(workspaceId);
      if (state === undefined) return;
      const found = yield* deps.survey(state, false);
      const gaps = mergeGapsOf(found.features).map((gap) => ({
        gap,
        key: `${gap.kind} ${mergeGapKey(gap.threadId, gap.pr)}`,
      }));
      const open = new Set(gaps.map(({ key }) => key));
      for (const key of mergeGapsTold) {
        const owner = workerWorkspaces.get(ThreadId.make(key.split(" ")[1] ?? ""));
        if (!open.has(key) && (owner === undefined || owner === workspaceId))
          mergeGapsTold.delete(key);
      }
      for (const { gap, key } of gaps) {
        if (mergeGapsTold.has(key)) continue;
        mergeGapsTold.add(key);
        yield* deps.wakeFor(
          workspaceId,
          {
            type: "mergeGap",
            worker: gap.worker,
            pr: `${gap.pr.repo}#${gap.pr.number}`,
            kind: gap.kind,
            minutes: gap.minutes,
          },
          found.workers.find((worker) => worker.id === gap.threadId),
        );
      }
      const due = nextMergeGapDue(found.workers, readySince, found.now);
      yield* due === undefined
        ? FiberMap.remove(mergeGapTimers, `${workspaceId} due`)
        : later(workspaceId, "due", Duration.millis(due - found.now), false);
    });

  return { poke, check };
};
