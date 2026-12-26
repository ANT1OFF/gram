// A due run whose orchestrator's machine is stopped has it started and waits for it, then starts
// its worker once. One whose machine doesn't come is recorded with what stopped it.
import { describe, expect, it } from "@effect/vitest";
import type { RoutineEvent } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { hasGit } from "../git/test-repo.ts";
import { Orchestration } from "../orchestration/service.ts";
import {
  makeWorld,
  openOrchestrator,
  openOrchestratorAcross,
  waitReal,
  withServer,
  type World,
} from "../orchestration/test-harness.ts";
import { preWakesOf, setMachinesAway } from "../orchestration/test-pre-wake.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import {
  machineAfter,
  machineAskedAt,
  ROUTINE_MACHINE_AWAY,
  ROUTINE_MACHINE_LOOK,
  ROUTINE_MACHINE_WAIT,
} from "./machine-wait.ts";
import {
  addRoutine,
  editRoutine,
  ranAfter,
  routineNow,
  runNow,
  workerRoutine,
} from "./test-kit.ts";

const SLOW = { timeout: 90_000 } as const;
const WAIT = Duration.toMillis(ROUTINE_MACHINE_WAIT);

const workersOf = (id: string) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return (yield* store.listThreads).filter((thread) => thread.spawnedBy?.routine?.id === id);
  });

const askedFor = (world: World) =>
  waitReal(
    "the machine asked for",
    Effect.sync(() => preWakesOf(world).find((ask) => ask.why === "routine")),
  );

const event = (n: number): RoutineEvent => ({ key: `o/r#${n}`, at: 0, ref: `o/r#${n}` });

const HOUR = 60 * 60_000;
const failed = (at: number) => ({ at, outcome: "failed" }) as const;

describe("a run's wait for its machine", () => {
  it("keeps its start, gives up in time, and begins afresh after one that was cut short", () => {
    expect(machineAskedAt(undefined, 5)).toBe(5);
    expect(machineAskedAt({ askedAt: 5 }, 5 + WAIT - 1)).toBe(5);
    expect(machineAskedAt({ askedAt: 5 }, 5 + WAIT)).toBeUndefined();
    expect(machineAskedAt({ askedAt: 5 }, 5 + 2 * WAIT)).toBe(5 + 2 * WAIT);
  });

  it("leaves the machine alone for longer after each run in a row that failed", () => {
    const once = machineAfter({ askedAt: 0 }, failed(WAIT));
    expect(once).toEqual({ misses: 1, failedAt: WAIT });
    expect(machineAskedAt(once, WAIT + HOUR - 1)).toBeUndefined();
    expect(machineAskedAt(once, WAIT + HOUR)).toBe(WAIT + HOUR);
    expect(machineAfter(once, failed(2 * WAIT))).toEqual(once);
    const often = { misses: 9, failedAt: 0 };
    expect(machineAskedAt(often, 12 * HOUR - 1)).toBeUndefined();
    expect(machineAskedAt(often, 12 * HOUR)).toBe(12 * HOUR);
    expect(machineAfter(often, { at: 1, outcome: "started" })).toBeUndefined();
  });
});

describe.skipIf(!hasGit)("a routine whose machine is stopped", () => {
  it.effect(
    "waits for it on a schedule, and starts one worker once it is there",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { project, workspaceId, thread } = yield* openOrchestrator(world);
            const { id } = yield* workerRoutine(workspaceId, project.id);
            yield* setMachinesAway(world, true);
            yield* TestClock.adjust("1 hour");
            expect((yield* askedFor(world)).threadId).toBe(thread.id);
            expect((yield* routineNow(id)).lastRun).toBeUndefined();
            expect(yield* workersOf(id)).toHaveLength(0);

            yield* setMachinesAway(world, false);
            const back = yield* Clock.currentTimeMillis;
            yield* TestClock.adjust(ROUTINE_MACHINE_LOOK);
            expect((yield* ranAfter(id, back)).lastRun?.outcome).toBe("started");
            yield* TestClock.adjust("5 minutes");
            expect(yield* workersOf(id)).toHaveLength(1);
          }),
        );
      }),
    SLOW,
  );

  it.effect(
    "keeps an event while it waits, and runs once for it",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { project, workspaceId } = yield* openOrchestrator(world);
            world.routineEvents.set("prReady", { items: [event(1)], target: "o/r" });
            const { id } = yield* addRoutine(workspaceId, {
              name: "Review",
              brief: "Review the pull request.",
              project: project.id,
              on: { event: "prReady" },
            });
            yield* waitReal(
              "the first look",
              routineNow(id).pipe(Effect.map((each) => each.trigger?.seeded)),
            );
            yield* setMachinesAway(world, true);
            world.routineEvents.set("prReady", { items: [event(1), event(2)], target: "o/r" });
            yield* TestClock.adjust("10 minutes");
            yield* askedFor(world);
            const waiting = yield* routineNow(id);
            expect(waiting.trigger?.pending).toHaveLength(1);
            expect(waiting.lastRun).toBeUndefined();

            const other = yield* workerRoutine(workspaceId, project.id);
            yield* editRoutine(other.id, (routine) => ({ ...routine, off: true }));
            yield* waitReal(
              "the other routine turned off",
              routineNow(other.id).pipe(
                Effect.map((each) => (each.nextRunAt === undefined ? true : undefined)),
              ),
            );
            yield* setMachinesAway(world, false);
            const back = yield* Clock.currentTimeMillis;
            yield* TestClock.adjust(ROUTINE_MACHINE_LOOK);
            const ran = yield* ranAfter(id, back);
            expect(ran.lastRun).toMatchObject({ outcome: "started", events: 1 });
            expect(ran.trigger?.pending ?? []).toHaveLength(0);
            expect(yield* workersOf(id)).toHaveLength(1);
          }),
        );
      }),
    SLOW,
  );

  it.effect(
    "has Run now start the machine and say so, and records no run",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { project, workspaceId } = yield* openOrchestrator(world);
            const { id } = yield* workerRoutine(workspaceId, project.id);
            yield* setMachinesAway(world, true);
            expect((yield* Effect.flip(runNow(id))).message).toBe(ROUTINE_MACHINE_AWAY);
            yield* askedFor(world);
            expect((yield* routineNow(id)).lastRun).toBeUndefined();
            yield* setMachinesAway(world, false);
            expect((yield* runNow(id)).lastRun?.outcome).toBe("started");
          }),
        );
      }),
    SLOW,
  );

  it.effect(
    "leaves a due run its own wait after a Run now that found the machine away",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { project, workspaceId } = yield* openOrchestrator(world);
            const { id } = yield* workerRoutine(workspaceId, project.id);
            yield* TestClock.adjust("49 minutes");
            yield* setMachinesAway(world, true);
            yield* Effect.flip(runNow(id));
            yield* TestClock.adjust("11 minutes");
            yield* waitReal(
              "the due run waiting",
              routineNow(id).pipe(Effect.map((each) => each.machine?.askedAt)),
            );
            expect((yield* routineNow(id)).lastRun).toBeUndefined();
          }),
        );
      }),
    SLOW,
  );

  it.effect(
    "starts no machine for a run whose project left the workspace",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { project, other, workspaceId } = yield* openOrchestratorAcross(world);
            const { id } = yield* workerRoutine(workspaceId, other.id);
            yield* (yield* Orchestration).saveWorkspace({
              id: workspaceId,
              name: "platform",
              projectIds: [project.id],
              homeProjectId: project.id,
            });
            yield* setMachinesAway(world, true);
            expect((yield* runNow(id)).lastRun?.outcome).toBe("failed");
            expect(preWakesOf(world).filter((ask) => ask.why === "routine")).toEqual([]);
          }),
        );
      }),
    SLOW,
  );

  it.effect(
    "starts no machine for a run that its last worker holds back",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { project, workspaceId } = yield* openOrchestrator(world);
            const { id } = yield* workerRoutine(workspaceId, project.id);
            expect((yield* runNow(id)).lastRun?.outcome).toBe("started");
            yield* setMachinesAway(world, true);
            yield* TestClock.adjust("1 hour");
            yield* waitReal(
              "the run skipped",
              routineNow(id).pipe(
                Effect.map((each) => (each.lastRun?.outcome === "skipped" ? true : undefined)),
              ),
            );
            expect(preWakesOf(world).filter((ask) => ask.why === "routine")).toEqual([]);
          }),
        );
      }),
    SLOW,
  );
});
