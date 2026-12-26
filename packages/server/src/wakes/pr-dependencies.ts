import {
  AppToolError,
  MAX_PR_DEPENDENCIES,
  prRefText,
  samePr,
  type BoundPr,
  type PrDependency,
  type PrRef,
  type PrStatus,
  type PrWatchSeen,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { EventHub } from "../events/event-hub.ts";
import { besidesActivity, upsertsChanging } from "../events/upsert-changes.ts";
import { isBadgeOf } from "../git/extra-prs.ts";
import { MergeWhenReady } from "../git/merge-when-ready.ts";
import { GitStatePublisher, type PrWatch } from "../git/publisher.ts";
import { Orchestration } from "../orchestration/service.ts";
import {
  DEPENDENCY_EVENTS,
  dependencyWakeText,
  nextPrWatchSeen,
  prWakeEventOf,
  prWatchSeenOf,
} from "../orchestration/rules.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";

const TOOL = "depends_on";

const DEPENDENCY_RETRY = Duration.minutes(1);

interface DependsOnInput {
  readonly pr: PrRef;
  readonly threadId?: ThreadId | undefined;
  readonly remove?: boolean | undefined;
  readonly mergeAfter?: boolean | undefined;
}

export interface PrDependenciesShape {
  /**
   * `depends_on`: declares, changes or drops one dependency of a thread's bound PR, the caller's own
   * or, for an orchestrator, its worker's. What an orchestrator declared its worker can't drop or
   * stop merging after. Answers the PR's dependencies as they stand after.
   */
  readonly declare: (
    callerId: ThreadId,
    input: DependsOnInput,
  ) => Effect.Effect<
    { readonly pr: string; readonly dependsOn: ReadonlyArray<string>; readonly note?: string },
    AppToolError
  >;
}

export class PrDependencies extends Context.Service<PrDependencies, PrDependenciesShape>()(
  "@gram/server/PrDependencies",
) {}

const refused = (message: string) => new AppToolError({ tool: TOOL, message });

const dependencyName = (dependency: PrDependency): string =>
  `${prRefText(dependency)}${dependency.mergeAfter === false ? " (needn't merge first)" : ""}${
    dependency.seen?.state === "merged" || dependency.seen?.state === "closed"
      ? ` (${dependency.seen.state})`
      : ""
  }`;

const open = (dependency: PrDependency): boolean =>
  dependency.seen?.state !== "merged" && dependency.seen?.state !== "closed";

const keptSeen = (seen: PrWatchSeen): PrWatchSeen => ({
  ...(seen.state === undefined ? {} : { state: seen.state }),
  ...(seen.head === undefined ? {} : { head: seen.head }),
});

const withDependencies = (bound: BoundPr, dependsOn: ReadonlyArray<PrDependency>): BoundPr => {
  const { dependsOn: _, ...rest } = bound;
  return dependsOn.length === 0 ? rest : { ...rest, dependsOn };
};

const dependencyWatches = (threads: ReadonlyArray<Thread>): ReadonlyArray<PrWatch> =>
  threads.flatMap((thread) =>
    thread.parked
      ? []
      : (thread.boundPr?.dependsOn ?? []).filter(open).map((dependency) => ({
          threadId: thread.id,
          repo: dependency.repo,
          number: dependency.number,
          reviews: true,
        })),
  );

export const PrDependenciesLive = Layer.effect(
  PrDependencies,
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const publisher = yield* GitStatePublisher;
    const hub = yield* EventHub;
    const orchestration = Option.getOrUndefined(yield* Effect.serviceOption(Orchestration));
    const mergeWhenReady = Option.getOrUndefined(yield* Effect.serviceOption(MergeWhenReady));
    const looking = yield* Semaphore.make(1);
    const retries = yield* FiberMap.make<string>();

    const syncWatches = store.listThreads.pipe(
      Effect.flatMap((threads) => publisher.watchPrs("dependencies", dependencyWatches(threads))),
    );

    const held = (thread: Thread) =>
      Effect.gen(function* () {
        if (thread.workspaceId === undefined) return false;
        const state = yield* store
          .getWorkspace(thread.workspaceId)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (state === undefined) return false;
        if (state.paused !== undefined) return true;
        const feature = thread.spawnedBy?.feature;
        return (
          feature !== undefined &&
          thread.spawnedBy?.threadId === state.workspace.orchestratorThreadId &&
          state.pausedFeatures?.includes(feature) === true
        );
      });

    const onBadge = (badge: PrStatus): Effect.Effect<void> =>
      Effect.gen(function* () {
        for (const thread of yield* store.listThreads) {
          const bound = thread.boundPr;
          if (thread.parked || bound === undefined) continue;
          if (!(bound.dependsOn ?? []).some((each) => open(each) && isBadgeOf(badge, each)))
            continue;
          if (yield* held(thread)) continue;
          for (const dependency of bound.dependsOn ?? []) {
            if (!open(dependency) || !isBadgeOf(badge, dependency)) continue;
            const fired = prWakeEventOf(dependency.seen, badge, DEPENDENCY_EVENTS);
            const seen = keptSeen(nextPrWatchSeen(dependency.seen, badge));
            if (fired !== undefined) {
              const delivered = yield* runtimes
                .sendNotice(thread.id, `dependency:${prRefText(dependency)}`, {
                  text: dependencyWakeText(bound, dependency, fired),
                  wordsFrom: [],
                })
                .pipe(
                  Effect.as(true),
                  Effect.catch((e) =>
                    Effect.logWarning("dependency notice not delivered").pipe(
                      Effect.annotateLogs({ threadId: thread.id, error: e.message }),
                      Effect.as(e._tag !== "InvalidState"),
                    ),
                  ),
                );
              if (!delivered) {
                yield* FiberMap.run(
                  retries,
                  `${thread.id} ${prRefText(dependency).toLowerCase()}`,
                  Effect.sleep(DEPENDENCY_RETRY).pipe(
                    Effect.andThen(Effect.suspend(() => catchUp)),
                  ),
                );
                continue;
              }
            }
            if (JSON.stringify(seen) !== JSON.stringify(dependency.seen)) {
              yield* runtimes
                .updateThread(thread.id, (current) =>
                  current.boundPr === undefined || !samePr(current.boundPr, bound)
                    ? current
                    : {
                        ...current,
                        boundPr: withDependencies(
                          current.boundPr,
                          (current.boundPr.dependsOn ?? []).map((each) =>
                            samePr(each, dependency) ? { ...each, seen } : each,
                          ),
                        ),
                      },
                )
                .pipe(Effect.ignore);
            }
            if (fired === undefined) continue;
            if (fired.event === "merged" && mergeWhenReady !== undefined) {
              yield* mergeWhenReady.check(thread.id, thread.boundPr);
            }
          }
        }
      });

    const catchUp: Effect.Effect<void> = Effect.gen(function* () {
      yield* syncWatches;
      const seen = new Map<string, PrStatus>();
      for (const thread of yield* store.listThreads) {
        if (thread.parked) continue;
        for (const dependency of (thread.boundPr?.dependsOn ?? []).filter(open)) {
          const key = prRefText(dependency).toLowerCase();
          if (seen.has(key)) continue;
          const badge = yield* publisher.watchedBadge(dependency);
          if (badge === undefined) continue;
          seen.set(key, badge);
        }
      }
      for (const badge of seen.values()) yield* looking.withPermits(1)(onBadge(badge));
      if (seen.size > 0) yield* syncWatches;
    });

    yield* publisher.observe({
      onState: () => Effect.void,
      onRound: () => Effect.void,
      onWatchedPr: (badge) =>
        looking.withPermits(1)(onBadge(badge)).pipe(Effect.andThen(syncWatches)),
    });
    yield* catchUp;
    const threadChanges = upsertsChanging(besidesActivity);
    yield* hub.serverEvents(Effect.succeed({ type: "threads.snapshot", threads: [] })).pipe(
      Stream.filter(
        (event) =>
          ((event.type === "thread.upsert" || event.type === "thread.removed") &&
            threadChanges(event)) ||
          event.type === "workspaces.changed",
      ),
      Stream.runForEach(() => catchUp),
      Effect.forkScoped,
    );

    const declare: PrDependenciesShape["declare"] = (callerId, input) =>
      Effect.gen(function* () {
        const targetId = input.threadId ?? callerId;
        const byOrchestrator = targetId !== callerId;
        if (
          byOrchestrator &&
          (orchestration === undefined || !(yield* orchestration.isDelegated(callerId, targetId)))
        ) {
          return yield* refused(`Thread ${targetId} isn't one of your workers.`);
        }
        const thread = yield* store
          .getThread(targetId)
          .pipe(Effect.mapError(() => refused(`No thread ${targetId}.`)));
        const bound = thread.boundPr;
        if (bound === undefined) {
          return yield* refused(
            `No pull request is bound to ${byOrchestrator ? "that worker" : "this thread"}; a dependency is declared on a PR, so open and bind it first (pr_bind).`,
          );
        }
        if (samePr(bound, input.pr))
          return yield* refused("A pull request can't depend on itself.");
        const existing = (bound.dependsOn ?? []).find((each) => samePr(each, input.pr));
        if (input.remove === true && existing === undefined) {
          return yield* refused(
            `${prRefText(bound)} wasn't declared to depend on ${prRefText(input.pr)}.`,
          );
        }
        let seen: PrWatchSeen | undefined;
        if (input.remove !== true && existing === undefined) {
          if ((bound.dependsOn ?? []).length >= MAX_PR_DEPENDENCIES) {
            return yield* refused(
              `A pull request depends on ${MAX_PR_DEPENDENCIES} others at most; drop one first.`,
            );
          }
          const looked = yield* publisher.lookupPr(thread, { ...input.pr, reviews: true });
          if (Option.isSome(looked)) {
            const badge = looked.value;
            if (badge === undefined) {
              return yield* refused(`GitHub has no pull request ${prRefText(input.pr)}.`);
            }
            if (badge.state !== "OPEN") {
              return yield* refused(
                `${prRefText(input.pr)} is ${badge.state.toLowerCase()} already; there is nothing to wait for.`,
              );
            }
            seen = keptSeen(prWatchSeenOf(badge));
          }
        }
        const guardedMessage = `Your orchestrator declared that ${prRefText(bound)} depends on ${prRefText(input.pr)}; only it can change that.`;
        const now = yield* Clock.currentTimeMillis;
        let blocked: string | undefined;
        const write = runtimes.updateThread(targetId, (current) => {
          blocked = undefined;
          const binding = current.boundPr;
          if (binding === undefined || !samePr(binding, bound)) {
            blocked = `${prRefText(bound)} is no longer bound there; declare it again on the PR now bound.`;
            return current;
          }
          const list = binding.dependsOn ?? [];
          const guarded =
            !byOrchestrator &&
            list.some((each) => samePr(each, input.pr) && each.setBy === "orchestrator");
          if (guarded && (input.remove === true || input.mergeAfter === false)) {
            blocked = guardedMessage;
            return current;
          }
          if (input.remove === true) {
            return {
              ...current,
              boundPr: withDependencies(
                binding,
                list.filter((each) => !samePr(each, input.pr)),
              ),
            };
          }
          const declared: PrDependency = {
            repo: input.pr.repo,
            number: input.pr.number,
            setBy: byOrchestrator || guarded ? "orchestrator" : "thread",
            setAt: now,
            ...(input.mergeAfter === false ? { mergeAfter: false as const } : {}),
          };
          const before = list.find((each) => samePr(each, input.pr));
          if (before === undefined && list.length >= MAX_PR_DEPENDENCIES) {
            blocked = `A pull request depends on ${MAX_PR_DEPENDENCIES} others at most; drop one first.`;
            return current;
          }
          const next =
            before === undefined
              ? [...list, { ...declared, ...(seen === undefined ? {} : { seen }) }]
              : list.map((each) =>
                  samePr(each, input.pr)
                    ? {
                        ...declared,
                        setAt: each.setAt,
                        ...(each.seen === undefined ? {} : { seen: each.seen }),
                      }
                    : each,
                );
          return {
            ...current,
            boundPr: withDependencies(binding, next),
          };
        });
        const updated = yield* (
          mergeWhenReady === undefined ? write : mergeWhenReady.mutate(targetId, write, bound)
        ).pipe(Effect.mapError((e) => refused(e.message)));
        if (blocked !== undefined) return yield* refused(blocked);
        yield* syncWatches;
        const gates = input.remove !== true && input.mergeAfter !== false;
        if (
          gates &&
          (mergeWhenReady === undefined ||
            !(yield* mergeWhenReady.mayChangeAutoMerge(callerId, targetId)))
        )
          return {
            pr: prRefText(bound),
            dependsOn: (updated.boundPr?.dependsOn ?? []).map(dependencyName),
            note: `GitHub's own auto-merge of ${prRefText(bound)} was left as it is: Gram turns it off without asking only on the workspace's own PR at autonomy full. merge_when_ready and set_auto_merge wait for the dependency.`,
          };
        if (gates && mergeWhenReady !== undefined) {
          const stuck = yield* mergeWhenReady.stopGitHubAutoMerge(targetId, bound);
          if (stuck !== undefined)
            return yield* refused(
              `${prRefText(bound)} now depends on ${prRefText(input.pr)}, but GitHub's own auto-merge may still be armed on it and could merge it first: ${stuck}. Call depends_on again, or ask the user to turn auto-merge off on GitHub.`,
            );
        }
        return {
          pr: prRefText(bound),
          dependsOn: (updated.boundPr?.dependsOn ?? []).map(dependencyName),
        };
      });

    return PrDependencies.of({ declare });
  }),
);
