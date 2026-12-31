// The threads a forced stop cuts off mid-turn: named by the stop when all their work is saved off
// the machine, and carried on by its resume once their folders are back on another disk.
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import type { HostStopKept } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import { WIP_LEASE_REFUSED } from "@gram/git";
import { makeStopMarks } from "./stop-marks.ts";
import { prepareStop, resumeHost, type StopResumeDeps } from "./stop-resume.ts";
import { COMMIT, MACHINE, machine, THREADS } from "./stop-resume-test-fixtures.ts";

const WORKING: ReadonlyArray<string> = ["t-worker", "t-here"];

/** The threads named after the machine was readied once for each of `keeps`, then replaced. */
const stoppedAfter = (
  keeps: ReadonlyArray<ReadonlyArray<HostStopKept>>,
  before: ReadonlyArray<string> = [],
) =>
  Effect.gen(function* () {
    const stops = makeStopMarks();
    stops.arrive(MACHINE, { diskId: "disk-aaaaaaaa" });
    for (const { id, checkout } of THREADS)
      if (before.includes(id))
        stops.keep(MACHINE, id, checkout.path, { commit: COMMIT, caughtUp: false });
    const asked = [...keeps];
    const deps = {
      hosts: {
        connection: () =>
          Effect.succeed({
            hello: { capabilities: [], features: [] },
            stop: {
              cancel: Effect.void,
              prepare: () =>
                Effect.sync(() => ({
                  idle: false,
                  busy: { turns: 2, terminals: 0, clones: 0, checks: 0 },
                  kept: asked.shift() ?? [],
                })),
            },
          }),
        stops,
      },
      store: { listThreads: Effect.succeed(THREADS) },
      runtimes: {
        restSession: (id: ThreadId) => Effect.succeed(WORKING.includes(id) ? "working" : "rested"),
      },
    } as unknown as StopResumeDeps;
    for (const _ of keeps) yield* prepareStop(deps, MACHINE, { force: true });
    stops.away(MACHINE);
    stops.arrive(MACHINE, { diskId: "disk-bbbbbbbb" });
    return stops.cutOf(MACHINE);
  });

const stopped = (kept: ReadonlyArray<HostStopKept>, before?: ReadonlyArray<string>) =>
  stoppedAfter([kept], before);

const keptAs = (id: string, said: Partial<HostStopKept>): HostStopKept => {
  const thread = THREADS.find((each) => each.id === id)!;
  return { threadId: thread.id, cwd: thread.checkout.path, pushed: false, ...said };
};

describe("a turn cut off by its machine's stop", () => {
  it.effect("is named when its folder is safe off the machine, and only then", () =>
    Effect.gen(function* () {
      const safe = { commit: COMMIT, caughtUp: true, pushed: true };
      expect(
        yield* stopped([
          keptAs("t-worker", safe),
          keptAs("t-here", { note: "git push failed" }),
          keptAs("t-folder", safe),
        ]),
      ).toEqual(["t-worker"]);
      expect(yield* stopped([])).toEqual([]);
    }),
  );

  it.effect("is named when an earlier keep had saved the very same commit", () =>
    Effect.gen(function* () {
      const same = { commit: COMMIT, caughtUp: true };
      expect(
        yield* stopped(
          [keptAs("t-worker", same), keptAs("t-here", { ...same, note: WIP_LEASE_REFUSED })],
          WORKING,
        ),
      ).toEqual(["t-worker"]);
    }),
  );

  it.effect("is not named when it worked on past its save and the next one failed", () =>
    Effect.gen(function* () {
      const first = keptAs("t-worker", { commit: COMMIT, caughtUp: true, pushed: true });
      const newer = keptAs("t-worker", { commit: "b".repeat(40), caughtUp: true });
      expect(yield* stoppedAfter([[first], [newer]])).toEqual([]);
      expect(yield* stoppedAfter([[first], []])).toEqual([]);
      expect(yield* stoppedAfter([[first], [first]])).toEqual(["t-worker"]);
    }),
  );

  it.effect("is carried on once its folder is back on another disk, and once only", () =>
    Effect.gen(function* () {
      const { deps } = machine([], true);
      const stops = deps.hosts.stops;
      const carried: Array<ReadonlyArray<ThreadId>> = [];
      const carrying: StopResumeDeps = {
        ...deps,
        carryOn: (threadIds, { hostId, generation }) =>
          Effect.sync(() => {
            carried.push(threadIds);
            for (const id of threadIds) stops.continued(hostId, id, generation);
          }),
      };
      stops.arrive(MACHINE, { diskId: "disk-aaaaaaaa" });
      stops.stopped(MACHINE, [], ["t-worker" as ThreadId, "t-refused" as ThreadId]);
      stops.away(MACHINE);
      stops.arrive(MACHINE, { diskId: "disk-bbbbbbbb" });
      yield* resumeHost(carrying, MACHINE);
      // The other's folder couldn't be put back: it waits for its person.
      expect(carried).toEqual([["t-worker"]]);
      yield* resumeHost(carrying, MACHINE);
      expect(carried).toHaveLength(1);
    }),
  );
});
