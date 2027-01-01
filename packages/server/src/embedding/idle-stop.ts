import { hasRunningJob, type Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Orchestration } from "../orchestration/service.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { cardsNobodyFollows } from "../thread-profiles/unanswered.ts";
import { answer, EmbedInbound } from "./inbound.ts";

const waitsOnWork = (thread: Thread) =>
  hasRunningJob(thread) || (thread.runWatches?.length ?? 0) > 0;

/**
 * Serves `idle-stop`; provides nothing. While something still runs for a thread after its turn, or a
 * card nobody follows stands open, which this server has yet to decline (`UnansweredCardsLive`),
 * nothing is compacted for the stop.
 */
export const IdleStopInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const orchestration = yield* Orchestration;
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    yield* inbound.route("POST", "idle-stop", () =>
      Effect.gen(function* () {
        const working = new Set(yield* runtimes.workingAfterTurn);
        for (const thread of yield* store.listThreads)
          if (waitsOnWork(thread)) working.add(thread.id);
        for (const { thread } of yield* cardsNobodyFollows(store)) working.add(thread.id);
        if (working.size > 0) return answer({ compacting: 0, working: working.size });
        return answer({ ...(yield* orchestration.compactIdleBeforeStop), working: 0 });
      }),
    );
  }),
);
