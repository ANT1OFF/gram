// Event routines on a server an outside scheduler starts for its waits: a routine whose events are
// watched for there stops looking by itself, looks when it is told of one, runs once for it, and
// takes up what waited once its worker is done or its workspace resumes.
import { describe, expect, it } from "@effect/vitest";
import type { RoutineEvent, RoutineTriggerState } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import {
  type KeptRoutines,
  RoutineRegistry,
  type RoutineRegistryShape,
  type RoutineWatch,
  type ToldRoutine,
} from "../embedding/routine-registry.ts";
import { hasGit, removeDirStrict, run, tempDir } from "../git/test-repo.ts";
import { Orchestration } from "../orchestration/service.ts";
import {
  makeWorld,
  openOrchestrator,
  settle,
  waitReal,
  withServer,
  type World,
} from "../orchestration/test-harness.ts";
import { preWakesOf, setMachinesAway } from "../orchestration/test-pre-wake.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { releaseLookOf } from "./events.ts";
import { lookedElsewhere, outsideLookAt, routineWatchOf } from "./outside-looks.ts";
import { Routines } from "./routines.ts";
import {
  addRoutine,
  editRoutine,
  ranAfter,
  routineNow,
  runNow,
  workerRoutine,
} from "./test-kit.ts";

const SLOW = { timeout: 90_000 } as const;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ev = (n: number): RoutineEvent => ({ key: `o/r#${n}`, at: 0, ref: `o/r#${n}` });

const sees = (world: World, ...items: ReadonlyArray<RoutineEvent>) =>
  Effect.sync(() => world.routineEvents.set("prReady", { items, target: "o/r" }));

/** A scheduler that watches for every event it is told of. */
const makeRegistry = () => {
  let serving: KeptRoutines | undefined;
  let told: ReadonlyArray<ToldRoutine> = [];
  let watching = true;
  const since = new Map<string, { readonly watch: string; readonly at: number }>();
  const learn = Effect.gen(function* () {
    if (serving === undefined) return;
    told = yield* serving.routines;
    const now = yield* Clock.currentTimeMillis;
    for (const { key, watch } of told) {
      const named = JSON.stringify(watch);
      if (watch === undefined || !watching) since.delete(key);
      else if (since.get(key)?.watch !== named) since.set(key, { watch: named, at: now });
    }
  });
  const shape: RoutineRegistryShape = {
    outside: Effect.succeed(true),
    mayRun: () => Effect.succeed(true),
    watchedSince: (key: string, watch: RoutineWatch) => {
      const found = since.get(key);
      return found?.watch === JSON.stringify(watch) ? found.at : undefined;
    },
    changed: Effect.suspend(() => learn),
    serve: (kept) =>
      Effect.suspend(() => {
        serving = kept;
        return learn;
      }),
  };
  return {
    shape,
    told: () => told,
    stop: () => {
      watching = false;
      since.clear();
    },
    turnOff: (key: string) => Effect.suspend(() => serving!.turnOff(new Set([key]))),
    event: (key: string) => Effect.suspend(() => serving!.look(key)),
  };
};

const workersOf = (id: string) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return (yield* store.listThreads)
      .filter((thread) => thread.spawnedBy?.routine?.id === id)
      .toSorted((a, b) => a.createdAt - b.createdAt);
  });

const workersAt = (id: string, n: number) =>
  waitReal(
    `${n} workers of routine ${id}`,
    workersOf(id).pipe(Effect.map((workers) => (workers.length >= n ? workers : undefined))),
  );

const release = (version: string, publishedAt: number, prerelease = false) => ({
  version,
  publishedAt,
  prerelease,
  url: "https://www.npmjs.com/package/pkg",
});

/** A routine whose events are watched for, once it has gone quiet. */
const quietRoutine = (world: World) =>
  Effect.gen(function* () {
    const { project, workspaceId } = yield* openOrchestrator(world);
    yield* sees(world, ev(1));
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
    // One look more, for what came between the first and the scheduler's watch.
    yield* TestClock.adjust("10 minutes");
    yield* waitReal(
      "the routine gone quiet",
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const { nextRunAt } = yield* routineNow(id);
        return nextRunAt! - now > 23 * HOUR ? true : undefined;
      }),
    );
    return { id, workspaceId, project, key: `routine:${workspaceId}:${id}` };
  });

describe.skipIf(!hasGit)("event routines watched for outside", () => {
  it.effect(
    "stop looking by themselves, and run once for an event they are told of",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const registry = makeRegistry();
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { id, key } = yield* quietRoutine(world);
            expect(registry.told()).toMatchObject([
              { key, state: "on", watch: { event: "prReady", repo: "o/r" } },
            ]);
            const looks = world.eventLooks.length;
            yield* TestClock.adjust("12 hours");
            yield* settle;
            expect(world.eventLooks.length).toBe(looks);

            yield* sees(world, ev(1), ev(2));
            yield* registry.event(key);
            yield* registry.event(key);
            const [worker] = yield* workersAt(id, 1);
            // Told again of the same pull request, and looking again by itself: no second run.
            yield* registry.event(key);
            yield* TestClock.adjust("1 hour");
            yield* settle;
            expect(yield* workersOf(id)).toHaveLength(1);

            // One that comes while its worker is live waits for it, and no longer.
            yield* sees(world, ev(1), ev(2), ev(3));
            yield* registry.event(key);
            yield* waitReal(
              "the event waiting",
              routineNow(id).pipe(Effect.map((each) => each.trigger?.blocked)),
            );
            const runtimes = yield* ThreadRuntimes;
            yield* runtimes.updateThread(worker!.id, (t) => ({ ...t, parked: true }));
            yield* workersAt(id, 2);
          }),
        ).pipe(Effect.provideService(RoutineRegistry, registry.shape));
      }),
    SLOW,
  );

  it.effect(
    "aren't watched for while paused, and look as their workspace resumes",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const registry = makeRegistry();
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { id, workspaceId } = yield* quietRoutine(world);
            const orchestration = yield* Orchestration;
            yield* orchestration.setPaused(workspaceId, true);
            yield* waitReal(
              "the scheduler told of the pause",
              Effect.sync(() =>
                registry.told()[0]?.state === "paused" && registry.told()[0]?.watch === undefined
                  ? true
                  : undefined,
              ),
            );
            const { nextRunAt } = yield* routineNow(id);
            yield* TestClock.adjust(nextRunAt! - (yield* Clock.currentTimeMillis));
            yield* settle;
            const looks = world.eventLooks.length;
            yield* TestClock.adjust("2 hours");
            yield* settle;
            expect(world.eventLooks.length).toBe(looks);
            yield* sees(world, ev(1), ev(2));
            yield* orchestration.setPaused(workspaceId, false);
            yield* workersAt(id, 1);
          }),
        ).pipe(Effect.provideService(RoutineRegistry, registry.shape));
      }),
    SLOW,
  );
});

describe.skipIf(!hasGit)("what the scheduler watches for", () => {
  it.effect(
    "follows a routine moved to a project of another repository at once",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const registry = makeRegistry();
        run(world.repo, "remote", "add", "origin", "https://github.com/o/r.git");
        const other = tempDir();
        run(other, "init", "-q");
        run(other, "remote", "add", "origin", "https://github.com/o/other.git");
        yield* Effect.addFinalizer(() => Effect.sync(() => removeDirStrict(other)));
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { id, workspaceId, project } = yield* quietRoutine(world);
            const store = yield* ThreadStore;
            const orchestration = yield* Orchestration;
            const moved = yield* store.ensureProject({ root: other, name: "other" });
            yield* orchestration.saveWorkspace({
              id: workspaceId,
              name: "shop",
              projectIds: [project.id, moved.id],
              homeProjectId: project.id,
            });
            world.routineEvents.set("prReady", { items: [], target: "o/other" });
            yield* editRoutine(id, (routine) => ({ ...routine, project: moved.id }));
            yield* waitReal(
              "the scheduler told of the other repository",
              Effect.sync(() => (registry.told()[0]?.watch?.repo === "o/other" ? true : undefined)),
            );
          }),
        ).pipe(Effect.provideService(RoutineRegistry, registry.shape));
      }).pipe(Effect.scoped),
    SLOW,
  );

  it.effect(
    "is looked for as before once the scheduler stops watching",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const registry = makeRegistry();
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { id, key } = yield* quietRoutine(world);
            registry.stop();
            yield* registry.event(key);
            yield* waitReal(
              "its own looks again",
              Effect.gen(function* () {
                const now = yield* Clock.currentTimeMillis;
                return (yield* routineNow(id)).nextRunAt! - now <= 10 * MINUTE ? true : undefined;
              }),
            );
            yield* sees(world, ev(1), ev(2));
            yield* TestClock.adjust("10 minutes");
            yield* workersAt(id, 1);
          }),
        ).pipe(Effect.provideService(RoutineRegistry, registry.shape));
      }),
    SLOW,
  );
});

describe.skipIf(!hasGit)("a release's look across a restart", () => {
  it.effect(
    "stays when the release is first old enough",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const start = yield* Clock.currentTimeMillis;
        const dueAt = start + 3 * HOUR;
        world.routineEvents.set("releasePublished", { items: [], baseline: "1.0.0", dueAt });
        const id = yield* withServer(
          world,
          Effect.gen(function* () {
            const { project, workspaceId } = yield* openOrchestrator(world);
            const routine = yield* addRoutine(workspaceId, {
              name: "Upgrade",
              brief: "Upgrade pkg.",
              project: project.id,
              on: { event: "releasePublished", source: "npm", name: "pkg" },
            });
            yield* waitReal(
              "the look armed",
              routineNow(routine.id).pipe(
                Effect.map((each) => (each.nextRunAt === dueAt ? true : undefined)),
              ),
            );
            return routine.id;
          }),
        ).pipe(Effect.provideService(RoutineRegistry, makeRegistry().shape));
        const looks = world.eventLooks.length;
        yield* withServer(
          world,
          Effect.gen(function* () {
            yield* (yield* Routines).start;
            yield* TestClock.adjust("2 minutes");
            yield* settle;
            expect(world.eventLooks.length).toBe(looks);
            expect((yield* routineNow(id)).nextRunAt).toBe(dueAt);
          }),
        ).pipe(Effect.provideService(RoutineRegistry, makeRegistry().shape));
      }),
    SLOW,
  );
});

describe.skipIf(!hasGit)("a routine whose person is gone", () => {
  it.effect(
    "skips manual wakes, asks once during a machine wait and rechecks at dispatch",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        let checks = 0;
        const shape = {
          ...makeRegistry().shape,
          mayRun: () =>
            Effect.sync(() => {
              checks++;
              return true;
            }),
        };
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { workspaceId, project } = yield* openOrchestrator(world);
            world.owners = new Map([["local", "ada"]]);
            const { id } = yield* workerRoutine(workspaceId, project.id);
            yield* setMachinesAway(world, true);
            yield* Effect.flip(runNow(id));
            expect(checks).toBe(0);
            yield* TestClock.adjust("1 hour");
            yield* waitReal(
              "the machine wait",
              routineNow(id).pipe(Effect.map((each) => each.machine?.askedAt)),
            );
            yield* TestClock.adjust("20 seconds");
            expect(checks).toBe(1);
            yield* setMachinesAway(world, false);
            yield* TestClock.adjust("5 seconds");
            yield* workersAt(id, 1);
            expect(checks).toBe(2);
          }),
        ).pipe(Effect.provideService(RoutineRegistry, shape));
      }),
    SLOW,
  );

  it.effect(
    "keeps an unanswered run due without blocking Run now or another check",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const waiting = yield* Deferred.make<void>();
        let checks = 0;
        const shape = {
          ...makeRegistry().shape,
          mayRun: () =>
            Effect.gen(function* () {
              checks++;
              if (checks === 1) {
                yield* Deferred.await(waiting);
                return undefined;
              }
              return true;
            }),
        };
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { workspaceId, project } = yield* openOrchestrator(world);
            world.owners = new Map([["local", "ada"]]);
            const nightly = yield* workerRoutine(workspaceId, project.id);
            const manual = yield* workerRoutine(
              workspaceId,
              project.id,
              { every: "hours", hours: 2 },
              "Manual",
            );
            yield* TestClock.adjust("1 hour");
            yield* waitReal(
              "the host asked",
              Effect.sync(() => (checks === 1 ? true : undefined)),
            );
            const sent = yield* runNow(manual.id);
            expect(sent.lastRun?.outcome).toBe("started");
            expect(checks).toBe(1);
            yield* Deferred.succeed(waiting, undefined);
            yield* settle;
            expect((yield* routineNow(nightly.id)).lastRun).toBeUndefined();
            expect(yield* workersOf(nightly.id)).toEqual([]);
            yield* TestClock.adjust("1 minute");
            expect((yield* ranAfter(nightly.id, nightly.nextRunAt!)).lastRun?.outcome).toBe(
              "started",
            );
            expect(checks).toBe(2);
          }),
        ).pipe(Effect.provideService(RoutineRegistry, shape));
      }),
    SLOW,
  );

  it.effect(
    "gives up after ten minutes without an answer and leaves the next slot armed",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        let checks = 0;
        const shape = {
          ...makeRegistry().shape,
          mayRun: () =>
            Effect.sync(() => {
              checks++;
              return undefined;
            }),
        };
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { workspaceId, project } = yield* openOrchestrator(world);
            world.owners = new Map([["local", "ada"]]);
            const nightly = yield* workerRoutine(workspaceId, project.id);
            yield* TestClock.adjust("69 minutes");
            yield* settle;
            expect((yield* routineNow(nightly.id)).lastRun).toBeUndefined();
            yield* TestClock.adjust("1 minute");
            const missed = yield* ranAfter(nightly.id, nightly.nextRunAt!);
            expect(missed.lastRun?.outcome).toBe("failed");
            expect(missed.lastRun?.detail).toContain("host didn't answer");
            expect(missed.nextRunAt).toBeGreaterThan(missed.lastRun!.at);
            expect(yield* workersOf(nightly.id)).toEqual([]);
            expect(checks).toBe(10);
          }),
        ).pipe(Effect.provideService(RoutineRegistry, shape));
      }),
    SLOW,
  );

  it.effect(
    "records a failed run before the outside list has turned it off, then checks again next time",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const registry = makeRegistry();
        let allowed = false;
        const checked: Array<string | undefined> = [];
        const shape = {
          ...registry.shape,
          mayRun: (_threadId: string, person: string | undefined) =>
            Effect.sync(() => {
              checked.push(person);
              return allowed;
            }),
        };
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { workspaceId, project } = yield* openOrchestrator(world);
            world.owners = new Map([["local", "run/digest"]]);
            world.machinePeople = new Map([["local", "person-1"]]);
            const nightly = yield* workerRoutine(workspaceId, project.id);
            yield* TestClock.adjust("1 hour");
            const missed = yield* ranAfter(nightly.id, nightly.nextRunAt!);
            expect(missed.lastRun?.outcome).toBe("failed");
            expect(missed.lastRun?.detail).toContain("no longer has access");
            expect(yield* workersOf(nightly.id)).toEqual([]);
            yield* setMachinesAway(world, true);
            yield* TestClock.adjust("1 hour");
            const blocked = yield* ranAfter(nightly.id, missed.nextRunAt!);
            expect(blocked.lastRun?.outcome).toBe("failed");
            expect(preWakesOf(world).filter((ask) => ask.why === "routine")).toEqual([]);
            yield* setMachinesAway(world, false);
            allowed = true;
            yield* TestClock.adjust("1 hour");
            yield* workersAt(nightly.id, 1);
            expect(checked).toEqual(["person-1", "person-1", "person-1"]);
          }),
        ).pipe(Effect.provideService(RoutineRegistry, shape));
      }),
    SLOW,
  );

  it.effect(
    "is told of with its person, and once turned off runs for neither its time nor its event",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const registry = makeRegistry();
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { id, workspaceId, project, key } = yield* quietRoutine(world);
            const nightly = yield* addRoutine(workspaceId, {
              name: "Nightly",
              brief: "Audit.",
              project: project.id,
              schedule: { every: "hours", hours: 1 },
            });
            world.owners = new Map([["local", "person-1"]]);
            yield* registry.shape.changed;
            expect(registry.told().map(({ person }) => person)).toEqual(["person-1", "person-1"]);

            yield* registry.turnOff(key);
            yield* registry.turnOff(`routine:${workspaceId}:${nightly.id}`);
            yield* waitReal(
              "both off",
              Effect.sync(() =>
                registry.told().every(({ state }) => state === "off") ? true : undefined,
              ),
            );
            yield* sees(world, ev(1), ev(2));
            yield* registry.event(key);
            yield* TestClock.adjust("3 hours");
            yield* settle;
            expect(yield* workersOf(id)).toEqual([]);
            expect(yield* workersOf(nightly.id)).toEqual([]);
          }),
        ).pipe(Effect.provideService(RoutineRegistry, registry.shape));
      }),
    SLOW,
  );
});

describe("lookedElsewhere", () => {
  const on = { event: "prReady" } as const;
  const trigger = { seeded: true, target: "o/r" } as const;

  it("is so for another repository only, while looks get through", () => {
    expect(lookedElsewhere({ on, trigger }, "O/R")).toBe(false);
    expect(lookedElsewhere({ on, trigger }, "o/other")).toBe(true);
    expect(lookedElsewhere({ on, trigger }, undefined)).toBe(false);
    expect(lookedElsewhere({ on, trigger: { ...trigger, misses: 1 } }, "o/other")).toBe(false);
    expect(lookedElsewhere({ on, trigger: { ...trigger, problem: "No." } }, "o/other")).toBe(false);
  });
});

describe("outsideLookAt", () => {
  const now = 100 * DAY;
  const pr = { event: "prReady" } as const;
  const at = (
    on: Parameters<typeof outsideLookAt>[0]["on"],
    trigger: RoutineTriggerState,
    known: Partial<Parameters<typeof outsideLookAt>[2]> = {},
  ) =>
    outsideLookAt({ on, trigger }, now, {
      paused: false,
      since: undefined,
      toldAt: undefined,
      dueAt: undefined,
      ...known,
    }) - now;

  it("looks as often as anywhere until a look has followed the watch and the last event", () => {
    expect(at(pr, { lookedAt: now })).toBe(10 * MINUTE);
    expect(at(pr, { lookedAt: now }, { since: now + 1 })).toBe(10 * MINUTE);
    expect(at(pr, { lookedAt: now }, { since: now })).toBe(DAY);
    // GitHub's answer may trail its event: one look more.
    expect(at(pr, { lookedAt: now }, { since: 0, toldAt: now - 1000 })).toBe(10 * MINUTE);
    expect(at(pr, { lookedAt: now }, { since: 0, toldAt: now - 10 * MINUTE })).toBe(DAY);
  });

  it("backs off from a source that doesn't answer, up to a day", () => {
    const known = { since: 0 };
    expect(at(pr, { misses: 1 }, known)).toBe(10 * MINUTE);
    expect(at(pr, { misses: 3 }, known)).toBe(40 * MINUTE);
    expect(at(pr, { misses: 500 }, known)).toBe(DAY);
    expect(at(pr, { seeded: true, problem: "No such repository." }, known)).toBe(6 * HOUR);
    expect(at(pr, { problem: "No such repository." }, known)).toBe(HOUR);
  });

  it("looks for a release when it can first be old enough", () => {
    const on = { event: "releasePublished", source: "npm", name: "pkg" } as const;
    const look = releaseLookOf(
      on,
      [release("1.0.0", 0), release("1.1.0", now - 7 * DAY + HOUR), release("2.0.0-rc.1", 0, true)],
      "1.0.0",
      now,
    );
    expect(look.items).toEqual([]);
    expect(at(on, { lookedAt: now }, { dueAt: look.dueAt })).toBe(HOUR);
    expect(at(on, { lookedAt: now })).toBe(DAY);
    expect(at({ ...on, minAgeDays: 0 }, { lookedAt: now })).toBe(6 * HOUR);
  });
});

describe("routineWatchOf", () => {
  it("names what the looks settled on, and nothing before the first or for other events", () => {
    const ci = { event: "ciFailed" } as const;
    expect(routineWatchOf({ on: ci, trigger: { target: "o/r@main" } })).toBeUndefined();
    expect(routineWatchOf({ on: ci, trigger: { seeded: true, target: "o/r@feat/a@b" } })).toEqual({
      event: "ciFailed",
      repo: "o/r",
      branch: "feat/a@b",
    });
    expect(
      routineWatchOf({ on: { event: "reviewRequested" }, trigger: { seeded: true } }),
    ).toBeUndefined();
  });
});
