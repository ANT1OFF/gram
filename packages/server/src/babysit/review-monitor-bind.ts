import {
  effectiveCheckout,
  InvalidState,
  ORCHESTRATOR_HAS_NO_PR,
  type BoundPr,
  type ThreadId,
  type ThreadNotFound,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import {
  applyPrEdit,
  armedElsewhereRefusal,
  bindingOf,
  bindMainPr,
  editPr,
  isMainPr,
  mainOrFollowed,
  notBoundRefusal,
  unmarked,
  type PrRef,
} from "../git/extra-prs.ts";
import { GitRefresh } from "../git/platform.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import type { PrTarget } from "./targets.ts";

/** Refuses a PR binding or watch on an orchestrator, which follows no PR of its own. */
export const refuseOrchestratorPrOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const thread = yield* (yield* ThreadStore).getThread(threadId);
    if (thread.role === "orchestrator")
      return yield* new InvalidState({ message: ORCHESTRATOR_HAS_NO_PR, threadId });
  });

/**
 * Refuses making `found`'s PR the thread's main one while another thread follows it with a merge
 * armed (`armedElsewhereRefusal`); a PR already its main passes.
 */
export const refuseArmedElsewhere = (found: PrTarget) =>
  Effect.gen(function* () {
    if (isMainPr(found.thread, found.bound)) return;
    const store = yield* ThreadStore;
    const refused = armedElsewhereRefusal(
      (yield* store.listThreadsForClaims).threads,
      found.thread.id,
      found.bound,
    );
    if (refused !== undefined)
      return yield* new InvalidState({ message: refused, threadId: found.thread.id });
  });

/**
 * Makes the thread's main PR, else its binding of `ref` as the write reads it, its main PR changed
 * by `change`, failing when the store's write kept it from sticking.
 */
export const bindAsMainOf = (threadId: ThreadId, ref: PrRef, change: (bound: BoundPr) => BoundPr) =>
  Effect.gen(function* () {
    let target: PrRef = ref;
    const updated = yield* (yield* ThreadRuntimes).updateThread(threadId, (thread) => {
      const bound = mainOrFollowed(thread, ref);
      target = bound;
      return bindMainPr(thread, change(bound));
    });
    if (!isMainPr(updated, target))
      return yield* new InvalidState({ message: notBoundRefusal(target), threadId });
    return updated;
  });

/** `Babysit.setReviewMonitor`, over the review monitor's way of finding a thread's PR. */
export const makeSetReviewMonitor = (deps: {
  readonly target: (threadId: ThreadId) => Effect.Effect<PrTarget | undefined, ThreadNotFound>;
  readonly onMachine: (threadId: ThreadId) => Effect.Effect<PrTarget | undefined, ThreadNotFound>;
}) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const refreshes = yield* GitRefresh;
    return (
      threadId: ThreadId,
      enabled: boolean,
      named?: PrRef,
    ): Effect.Effect<BoundPr | undefined, ThreadNotFound | InvalidState> =>
      Effect.gen(function* () {
        if (enabled)
          yield* refuseOrchestratorPrOf(threadId).pipe(Effect.provideService(ThreadStore, store));
        if (named !== undefined) {
          const { thread, refused } = yield* applyPrEdit(
            runtimes.updateThread,
            threadId,
            editPr(named, (bound) => ({
              ...(bound.reviewMonitor === true && enabled ? bound : unmarked(bound)),
              reviewMonitor: enabled,
            })),
          );
          if (refused !== undefined) return yield* new InvalidState({ message: refused, threadId });
          if (enabled) yield* refreshes.request(effectiveCheckout(thread).path, true);
          return bindingOf(thread, named);
        }
        const found =
          (yield* deps.target(threadId)) ?? (enabled ? yield* deps.onMachine(threadId) : undefined);
        if (found === undefined) {
          if (!enabled) return undefined;
          return yield* new InvalidState({
            message: "No pull request found for this thread's branch; bind one with pr_bind.",
            threadId,
          });
        }
        if (enabled)
          yield* refuseArmedElsewhere(found).pipe(Effect.provideService(ThreadStore, store));
        const updated = yield* bindAsMainOf(threadId, found.bound, (bound) => ({
          ...(bound.reviewMonitor === true && enabled ? bound : unmarked(bound)),
          reviewMonitor: enabled,
        })).pipe(Effect.provideService(ThreadRuntimes, runtimes));
        if (enabled) yield* refreshes.request(found.cwd, true);
        return updated.boundPr;
      });
  });
