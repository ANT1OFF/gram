import {
  MAX_ARMED_BY_DEFAULT,
  mergesWhenReadyByDefault,
  samePr,
  type GitState,
  type MergeHoldAtSpawn,
  type PrStatus,
  type Thread,
} from "@gram/contracts";
import { repoFromPrUrl } from "@gram/git";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { bindingOf, type PrRef } from "./extra-prs.ts";
import { GitStatePublisher } from "./publisher.ts";

/**
 * `spawn_worker`'s `holdMerge` as the worker keeps it, waiting on a person until its orchestrator
 * says otherwise with `merge_when_ready`; nothing for a blank one.
 */
export const mergeHoldOf = (
  reason: string | undefined,
): { readonly mergeHold?: MergeHoldAtSpawn } =>
  reason === undefined || reason.trim() === "" ? {} : { mergeHold: { reason: reason.trim() } };

/** `thread` remembering that the merge default armed `pr`, the oldest forgotten past the cap. */
export const withArmedByDefault = (thread: Thread, pr: PrRef): Thread => ({
  ...thread,
  armedByDefault: [
    ...(thread.armedByDefault ?? []).filter((each) => !samePr(each, pr)),
    { repo: pr.repo, number: pr.number },
  ].slice(-MAX_ARMED_BY_DEFAULT),
});

/**
 * The PRs of a worker's state the merge default would arm: open, not drafts, with no merge intent
 * on the thread's binding of them, and never armed by the default before.
 */
export const defaultArmCandidates = (
  thread: Thread,
  state: Pick<GitState, "pr" | "extraPrs">,
): ReadonlyArray<{ readonly pr: PrRef; readonly badge: PrStatus }> => {
  if (thread.parked || thread.spawnedBy === undefined || thread.workspaceId === undefined)
    return [];
  const badges = [...(state.pr === undefined ? [] : [state.pr]), ...(state.extraPrs ?? [])];
  return badges.flatMap((badge) => {
    const repo = repoFromPrUrl(badge.url);
    if (repo === undefined || badge.state !== "OPEN" || badge.isDraft) return [];
    const pr = { repo, number: badge.number };
    if (bindingOf(thread, pr)?.mergeWhenReady !== undefined) return [];
    if ((thread.armedByDefault ?? []).some((each) => samePr(each, pr))) return [];
    return [{ pr, badge }];
  });
};

const REFUSED_RETRY_AFTER_MS = 10 * 60_000;

/**
 * In a workspace that merges when ready (`mergesWhenReadyByDefault`), arms `merge_when_ready` on each
 * of a worker's open, non-draft pull requests as its orchestrator, once per PR. It goes through the
 * tool itself, bound so that anything that would ask the user refuses instead
 * (`AppToolRegistry.unasked`): ownership, delegation, holds, the merge review policy, checks,
 * dependencies and freezes are all the tool's and the merge engine's, as when an agent calls it. A
 * hold its orchestrator gave at spawn is on the intent from the start.
 */
export const MergeDefaultLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const publisher = yield* GitStatePublisher;
    const store = yield* ThreadStore;
    const registry = yield* AppToolRegistry;
    const runtimes = yield* ThreadRuntimes;
    const tried = new Map<string, { readonly head: string; readonly at: number }>();
    const arming = yield* FiberMap.make<string>();

    const arm = (thread: Thread, state: GitState) =>
      Effect.gen(function* () {
        const candidates = defaultArmCandidates(thread, state);
        if (candidates.length === 0) return;
        const workspace = yield* store.getWorkspace(thread.workspaceId!);
        const orchestrator = workspace.workspace.orchestratorThreadId;
        if (!mergesWhenReadyByDefault(workspace.charter) || orchestrator === undefined) return;
        const tool = registry
          .unasked(orchestrator, "orchestrator")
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
          yield* runtimes.updateThread(thread.id, (current) => withArmedByDefault(current, pr));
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
