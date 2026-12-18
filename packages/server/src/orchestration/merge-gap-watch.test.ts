// Orchestration service: a worker's PR that sits green and mergeable, neither armed nor held, wakes
// the orchestrator once it crosses the threshold, with nothing else moving, and once per gap.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { hasGit } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { inServer, sessionsOf } from "./service-kit.ts";
import { prBadge } from "./test-badges.ts";
import {
  completeTurn,
  openOrchestrator,
  publishGit,
  settle,
  spawn,
  waitReal,
} from "./test-harness.ts";

const GAP = "acme/shop#12 has been green and mergeable";

describe.skipIf(!hasGit)("merge gap wakes", () => {
  it.effect("wake the orchestrator once a green PR sits unarmed, and again after it reopens", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const { session } = yield* openOrchestrator(world);
        const orchestrator = session.options.threadId;
        const worker = yield* spawn(session, { feature: "gaps", title: "Gaps" });
        yield* runtimes.updateThread(worker.thread.id, (t) => ({
          ...t,
          boundPr: { repo: "acme/shop", number: 12, monitor: false },
        }));
        const publish = (checks: "passing" | "failing") =>
          Effect.gen(function* () {
            yield* publishGit(world, yield* store.getThread(worker.thread.id), {
              pr: prBadge({ checks, mergeState: "CLEAN" }),
            });
            yield* settle;
          });
        const told = sessionsOf(orchestrator).pipe(
          Effect.map((sessions) =>
            sessions.flatMap((each) =>
              each.sent
                .filter((input) => input.text.includes(GAP))
                .map((input) => ({
                  session: each,
                  text: input.text,
                })),
            ),
          ),
        );
        const wait = (count: number) =>
          waitReal(
            `${count} merge gap wakes`,
            told.pipe(Effect.map((list) => (list.length >= count ? list : undefined))),
          );

        yield* publish("passing");
        yield* TestClock.adjust("30 seconds");
        yield* settle;
        yield* TestClock.adjust("14 minutes");
        yield* settle;
        expect(yield* told).toEqual([]);

        yield* TestClock.adjust("1 minute");
        yield* settle;
        yield* TestClock.adjust("60 seconds");
        const [first] = yield* wait(1);
        expect(first?.text).toContain(`${GAP} 15 min, neither armed nor held`);
        yield* completeTurn(first!.session);

        // Still open, it is not told again.
        yield* TestClock.adjust("30 minutes");
        yield* settle;
        expect(yield* told).toHaveLength(1);

        // Its checks fail and pass again: the gap is a new one, heard of at its own threshold.
        yield* publish("failing");
        yield* TestClock.adjust("30 seconds");
        yield* settle;
        yield* publish("passing");
        yield* TestClock.adjust("30 seconds");
        yield* settle;
        yield* TestClock.adjust("16 minutes");
        yield* settle;
        yield* TestClock.adjust("60 seconds");
        const again = yield* wait(2);
        expect(again[1]?.text).toContain(`${GAP} 15 min, neither armed nor held`);
      }),
    ),
  );
});
