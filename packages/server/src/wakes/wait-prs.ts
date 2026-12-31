import {
  prRefText,
  type PrRef,
  type PrStatus,
  type Thread,
  type ThreadId,
  type WaitItem,
  waitPrOf,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { EventHub } from "../events/event-hub.ts";
import { upsertsChanging } from "../events/upsert-changes.ts";
import { isBadgeOf } from "../git/extra-prs.ts";
import { GitStatePublisher, type PrWatch } from "../git/publisher.ts";
import { repoOutOfReach } from "../git/repo-reach.ts";
import { Orchestration } from "../orchestration/service.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadWaits } from "../waits/service.ts";

interface WaitingOn {
  readonly thread: Thread;
  readonly item: WaitItem;
  readonly pr: PrRef;
}

const noteToOrchestrator = (item: WaitItem, pr: PrRef, merged: boolean): string => {
  const title = JSON.stringify(item.title).replace(/</gu, "\\u003c").replace(/>/gu, "\\u003e");
  return merged
    ? `${prRefText(pr)} was merged, so Gram took ${title} (${item.id}) off the user's list. Go on with what waited for it.`
    : `${prRefText(pr)} was closed without merging, so Gram took ${title} (${item.id}) off the user's list. If another pull request replaces it, add that one with its link.`;
};

/**
 * Keeps Waiting on you true to GitHub: an item that asks the user to review or merge a pull request
 * (`waitPrOf`) is done once that is merged, and withdrawn once it is closed. Only one seen open
 * while the item waited ends it, so an item about a pull request merged long ago stays. What was
 * seen is stored, so a merge while the server slept counts when it is back. A plain thread is told
 * at once, an orchestrator by a note in its next digest, and a worker with its next message, as its
 * orchestrator hears of the merge anyway. An archived worker's items are watched for by its
 * orchestrator, since an archived thread looks nothing up.
 */
export const WaitPrsLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const waits = yield* ThreadWaits;
    const publisher = yield* GitStatePublisher;
    const hub = yield* EventHub;
    const orchestration = Option.getOrUndefined(yield* Effect.serviceOption(Orchestration));
    const looking = yield* Semaphore.make(1);

    const waiting = Effect.gen(function* () {
      const found: Array<WaitingOn> = [];
      for (const threadId of yield* store.threadsWithWaits) {
        const thread = yield* store.getThread(threadId).pipe(Effect.option);
        if (Option.isNone(thread)) continue;
        for (const item of yield* store.listWaits(threadId)) {
          const pr = item.prSeen === "ended" ? undefined : waitPrOf(item);
          if (pr !== undefined) found.push({ thread: thread.value, item, pr });
        }
      }
      return found;
    });

    const watcherOf = (thread: Thread): Effect.Effect<ThreadId | undefined> =>
      !thread.parked
        ? Effect.succeed(thread.id)
        : thread.workspaceId === undefined
          ? Effect.succeed(undefined)
          : store.getWorkspace(thread.workspaceId).pipe(
              Effect.map(({ workspace }) => workspace.orchestratorThreadId),
              Effect.orElseSucceed(() => undefined),
            );

    const end = ({ item, pr, thread }: WaitingOn, merged: boolean) =>
      Effect.gen(function* () {
        const leads = thread.role === "orchestrator" && thread.workspaceId !== undefined;
        const { changed, item: ended } = yield* waits.resolve(thread.id, item.id, {
          by: "gram",
          at: yield* Clock.currentTimeMillis,
          ending: merged ? "done" : "withdrawn",
          note: `${prRefText(pr)} was ${merged ? "merged" : "closed without merging"}`,
          wakes: !leads && thread.spawnedBy === undefined,
        });
        if (!changed || !leads || orchestration === undefined) return;
        yield* orchestration.addNote(
          thread.workspaceId,
          noteToOrchestrator(item, pr, merged),
          `${prRefText(pr)} was ${merged ? "merged" : "closed"}`,
          `wait-pr:${item.id}`,
        );
        yield* waits.heard(thread.id, [ended]);
      });

    const settle = (each: WaitingOn, badge: PrStatus) =>
      Effect.gen(function* () {
        if (badge.state === "OPEN")
          return yield* waits.notePr(each.thread.id, each.item.id, "open");
        if (each.item.prSeen !== "open")
          return yield* waits.notePr(each.thread.id, each.item.id, "ended");
        yield* end(each, badge.state === "MERGED");
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("an item couldn't be ended with its pull request", cause).pipe(
            Effect.annotateLogs({ threadId: each.thread.id, waitId: each.item.id }),
          ),
        ),
      );

    const watch = Effect.gen(function* () {
      const watches: Array<PrWatch> = [];
      for (const { pr, thread } of yield* waiting) {
        const threadId = yield* watcherOf(thread);
        if (threadId === undefined) continue;
        if ((yield* repoOutOfReach(store, thread, pr.repo)) !== undefined) continue;
        watches.push({ threadId, repo: pr.repo, number: pr.number });
      }
      yield* publisher.watchPrs("waits", watches);
    });

    const onBadge = (badge: PrStatus) =>
      Effect.gen(function* () {
        if (badge.stale !== undefined) return;
        const about = (yield* waiting).filter(({ pr }) => isBadgeOf(badge, pr));
        if (about.length === 0) return;
        for (const each of about) yield* settle(each, badge);
        yield* watch;
      });

    const catchUp = looking.withPermits(1)(
      Effect.gen(function* () {
        yield* watch;
        let any = false;
        for (const each of yield* waiting) {
          const badge = yield* publisher.watchedBadge(each.pr);
          if (badge === undefined || badge.stale !== undefined) continue;
          if (badge.state === "OPEN" && each.item.prSeen === "open") continue;
          any = true;
          yield* settle(each, badge);
        }
        if (any) yield* watch;
      }),
    );

    yield* publisher.observe({
      onState: () => Effect.void,
      onRound: () => Effect.void,
      onWatchedPr: (badge) => looking.withPermits(1)(onBadge(badge)),
    });
    yield* catchUp;
    const threadChanges = upsertsChanging(({ parked, role, workspaceId }) =>
      JSON.stringify([parked, role, workspaceId]),
    );
    yield* hub
      .internalEvents(
        (event) =>
          event.type === "thread.waits" ||
          event.type === "workspaces.changed" ||
          ((event.type === "thread.upsert" || event.type === "thread.removed") &&
            threadChanges(event)),
        "wait pull requests",
      )
      .pipe(
        Stream.runForEach(() => catchUp),
        Effect.forkScoped,
      );
  }),
);
