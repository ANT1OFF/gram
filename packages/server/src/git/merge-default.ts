import {
  mergesWhenReadyByDefault,
  type GitState,
  type MergeHoldAtSpawn,
  type Thread,
} from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { defaultArmCandidates } from "./merge-default-rules.ts";
import { GitStatePublisher } from "./publisher.ts";

/**
 * `spawn_worker`'s `holdMerge` as the worker keeps it, waiting on a person until its orchestrator
 * says otherwise with `merge_when_ready`; nothing for a blank one.
 */
export const mergeHoldOf = (
  reason: string | undefined,
): { readonly mergeHold?: MergeHoldAtSpawn } =>
  reason === undefined || reason.trim() === "" ? {} : { mergeHold: { reason: reason.trim() } };

const REFUSED_RETRY_AFTER_MS = 10 * 60_000;

/**
 * In a workspace that merges when ready (`mergesWhenReadyByDefault`), arms `merge_when_ready` on a
 * worker's own main pull request as it opens (`defaultArmCandidates`), as its orchestrator. It goes
 * through the tool itself, bound so that anything that would ask anyone refuses instead
 * (`AppToolRegistry.unasked`): ownership, delegation, holds, the merge review policy, checks,
 * dependencies and freezes are all the tool's and the merge engine's, as when an agent calls it.
 * The tool reads the PR live from GitHub and checks again inside its write. Wherever that is unsure
 * it arms nothing, which is safe: a green PR nobody armed or held is flagged to the orchestrator.
 * A hold its orchestrator gave at spawn is on the intent from the start.
 */
export const MergeDefaultLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const publisher = yield* GitStatePublisher;
    const store = yield* ThreadStore;
    const registry = yield* AppToolRegistry;
    const tried = new Map<string, { readonly head: string; readonly at: number }>();
    const arming = yield* FiberMap.make<string>();

    const arm = (thread: Thread, state: GitState) =>
      Effect.gen(function* () {
        const candidates = defaultArmCandidates(thread, state, yield* store.listThreads);
        if (candidates.length === 0) return;
        const workspace = yield* store.getWorkspace(thread.workspaceId!);
        const orchestrator = workspace.workspace.orchestratorThreadId;
        if (!mergesWhenReadyByDefault(workspace.charter) || orchestrator === undefined) return;
        const tool = registry
          .unasked(orchestrator, "orchestrator", "mergeDefault")
          .find((each) => each.descriptor.name === "merge_when_ready");
        if (tool === undefined) return;
        const now = yield* Clock.currentTimeMillis;
        for (const { pr, badge } of candidates) {
          const key = `${thread.id} ${pr.repo.toLowerCase()}#${pr.number}`;
          const head = badge.headRefOid ?? "";
          const last = tried.get(key);
          if (last !== undefined && last.head === head && now - last.at < REFUSED_RETRY_AFTER_MS)
            continue;
          tried.set(key, { head, at: now });
          const armed = yield* tool
            .run({ threadId: thread.id, pr: `${pr.repo}#${pr.number}` })
            .pipe(Effect.result);
          if (armed._tag === "Failure") {
            yield* Effect.logDebug("the merge default didn't arm a worker's pull request").pipe(
              Effect.annotateLogs({ pr: key, why: armed.failure.message }),
            );
            continue;
          }
          tried.delete(key);
        }
      });

    yield* publisher.observe(
      {
        onState: (thread, state) =>
          defaultArmCandidates(thread, state).length === 0
            ? Effect.void
            : FiberMap.run(
                arming,
                thread.id,
                arm(thread, state).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("the merge default failed").pipe(
                      Effect.annotateLogs({ cause: Cause.pretty(cause) }),
                    ),
                  ),
                ),
                { onlyIfMissing: true },
              ).pipe(Effect.asVoid),
        onRound: () => Effect.void,
      },
      { replay: true },
    );
  }),
);
