// Event routines on a server an outside scheduler starts for its waits: a routine whose events are
// watched for there stops looking by itself, looks when it is told of one, runs once for it, and
// takes up what waited once its worker is done or its workspace resumes.
import { describe, expect, it } from "@effect/vitest";
import type { RoutineEvent, RoutineTriggerState } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import {
  RoutineRegistry,
  type RoutineRegistryShape,
  type RoutineWatch,
  type ToldRoutine,
} from "../embedding/routine-registry.ts";
import { hasGit } from "../git/test-repo.ts";
import { Orchestration } from "../orchestration/service.ts";
import {
  makeWorld,
  openOrchestrator,
  settle,
  waitReal,
  withServer,
  type World,
} from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { releaseLookOf } from "./events.ts";
import { outsideLookAt, routineWatchOf } from "./outside-looks.ts";
import { addRoutine, routineNow } from "./test-kit.ts";

const SLOW = { timeout: 90_000 } as const;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ev = (n: number): RoutineEvent => ({ key: `o/r#${n}`, at: 0, ref: `o/r#${n}` });

const sees = (world: World, ...items: ReadonlyArray<RoutineEvent>) =>
  Effect.sync(() => world.routineEvents.set("prReady", { items, target: "o/r" }));

/** A scheduler that watches for every event it is told of. */
const makeRegistry = () => {
  let serving:
    | {
        readonly routines: Effect.Effect<ReadonlyArray<ToldRoutine>>;
        readonly look: (key: string) => Effect.Effect<void>;
      }
    | undefined;
  let told: ReadonlyArray<ToldRoutine> = [];
  const since = new Map<string, { readonly watch: string; readonly at: number }>();
  const learn = Effect.gen(function* () {
    if (serving === undefined) return;
    told = yield* serving.routines;
    const now = yield* Clock.currentTimeMillis;
    for (const { key, watch } of told) {
      const named = JSON.stringify(watch);
      if (watch === undefined) since.delete(key);
      else if (since.get(key)?.watch !== named) since.set(key, { watch: named, at: now });
    }
  });
  const shape: RoutineRegistryShape = {
    outside: Effect.succeed(true),
    watchedSince: (key: string, watch: RoutineWatch) => {
      const found = since.get(key);
      return found?.watch === JSON.stringify(watch) ? found.at : undefined;
    },
    changed: Effect.suspend(() => learn),
    serve: (routines, look) =>
      Effect.suspend(() => {
        serving = { routines, look };
        return learn;
      }),
  };
  return {
    shape,
    told: () => told,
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
    return { id, workspaceId, key: `routine:${workspaceId}:${id}` };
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
            yield* sees(world, ev(1), ev(2));
            yield* orchestration.setPaused(workspaceId, false);
            yield* workersAt(id, 1);
          }),
        ).pipe(Effect.provideService(RoutineRegistry, registry.shape));
      }),
    SLOW,
  );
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
    expect(at(pr, { problem: "No such repository." }, known)).toBe(6 * HOUR);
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
