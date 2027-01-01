import { expect, it } from "vitest";
import { type Thread, ThreadId, ThreadNotFound, TurnId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import { makeMovedContinuation } from "../thread-profiles/continue-moved.ts";
import { makeStopMarks, type MachineMarksByHost } from "./stop-marks.ts";
import { resumeOwedMachines } from "./resume-owed.ts";
import { resumeHost } from "./stop-resume.ts";
import { MACHINE, THREADS, machine } from "./stop-resume-test-fixtures.ts";

it("retains the cut across a restart during the acknowledgement of a closed lost turn", async () => {
  let saved: MachineMarksByHost = {};
  const load = () =>
    makeStopMarks(undefined, undefined, undefined, undefined, {
      initial: saved,
      save: (all) => {
        saved = structuredClone(all);
      },
    });
  const worker = ThreadId.make("t-worker");
  const stopped = load();
  stopped.arrive(MACHINE, { diskId: "disk-aaaaaaaa" });
  const turn = TurnId.make("turn-1");
  stopped.stopped(MACHINE, [], [worker], [], { [worker]: turn });
  stopped.away(MACHINE);
  stopped.arrive(MACHINE, { diskId: "disk-bbbbbbbb" });
  expect(load().cutOf(MACHINE)).toEqual([worker]);
  const sent: ThreadId[] = [];
  const resume = (restart: boolean) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { deps } = machine([], true);
        const checking = yield* Deferred.make<void>();
        const carryOn = yield* makeMovedContinuation({
          store: {
            getThread: () =>
              Effect.succeed({
                ...THREADS[0]!,
                id: worker,
                machineIncident: { state: "lost", at: 2, machine: "Sandbox" },
              } as unknown as Thread),
            lastTurn: () => Effect.succeed({ id: turn, endedAt: 2 }),
          } as unknown as Parameters<typeof makeMovedContinuation>[0]["store"],
          lostTurn: {
            owed: () =>
              restart
                ? Deferred.succeed(checking, undefined).pipe(Effect.andThen(Effect.never))
                : Effect.succeed(true),
            send: (id) =>
              Effect.sync(() => {
                sent.push(id);
              }),
          },
        });
        yield* resumeHost(
          {
            ...deps,
            store: {
              ...deps.store,
              listThreads: Effect.succeed(THREADS.filter((t) => t.id === worker)),
            },
            hosts: { ...deps.hosts, stops: load() },
            carryOn,
          },
          MACHINE,
        );
        if (restart) yield* Deferred.await(checking);
        else yield* Effect.yieldNow;
      }),
    );
  await Effect.runPromise(resume(true));
  expect(sent).toEqual([]);
  const interrupted = load();
  await Effect.runPromise(resume(false));
  expect(sent).toEqual([worker]);
  expect(interrupted.continuing(MACHINE)).toEqual([worker]);
  expect(interrupted.cutTurn(MACHINE, worker)).toBe(turn);
  expect(load().continuing(MACHINE)).toEqual([]);
  await Effect.runPromise(resume(false));
  expect(sent).toEqual([worker]);
});

it("retries only delivery when the folders were already restored before the restart", async () => {
  const { deps, asked } = machine([], true);
  const stops = makeStopMarks();
  const worker = ThreadId.make("t-worker");
  stops.arrive(MACHINE, { diskId: "disk-aaaaaaaa" });
  stops.arrive(MACHINE, { diskId: "disk-bbbbbbbb" });
  stops.back(MACHINE);
  const generation = stops.resumeStarted(MACHINE);
  stops.settle(MACHINE, generation, [worker]);
  stops.resumed(MACHINE, generation);
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const delivered = yield* Deferred.make<ReadonlyArray<ThreadId>>();
        yield* resumeOwedMachines({
          ...deps,
          hosts: {
            ...deps.hosts,
            stops,
            machines: { list: () => [{ id: MACHINE, confirmedAt: 1 }] } as never,
            watch: () => () => {},
          },
          settings: { getSettings: Effect.succeed({ hosting: { enabled: true } } as never) },
          carryOn: (ids) => Deferred.succeed(delivered, ids).pipe(Effect.asVoid),
        });
        expect(yield* Deferred.await(delivered)).toEqual([worker]);
        expect(asked).toEqual([]);
      }),
    ),
  );
});

it("retires a delivery if its thread was deleted while the server was down", async () => {
  const stops = makeStopMarks();
  const worker = ThreadId.make("t-worker");
  stops.expect(MACHINE);
  stops.back(MACHINE);
  const generation = stops.resumeStarted(MACHINE);
  stops.settle(MACHINE, generation, [worker]);
  stops.resumed(MACHINE, generation);
  expect(stops.continuing(MACHINE)).toEqual([worker]);
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const carryOn = yield* makeMovedContinuation({
          store: {
            getThread: (threadId) => Effect.fail(new ThreadNotFound({ threadId })),
            lastTurn: () => Effect.succeed(undefined),
          },
          lostTurn: { owed: () => Effect.die("gone"), send: () => Effect.die("gone") },
        });
        yield* carryOn([worker], { stops, hostId: MACHINE, generation });
        yield* Effect.yieldNow;
      }),
    ),
  );
  expect(stops.continuing(MACHINE)).toEqual([]);
});
