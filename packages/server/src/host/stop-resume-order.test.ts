// Which folder a machine's resume puts back next, which it doesn't ask the remote for again, and
// how long its log says they took.

import { describe, expect, it } from "@effect/vitest";
import { HostId, ThreadId } from "@gram/contracts";
import { HostFailed, type HostStopRestored } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import * as TestClock from "effect/testing/TestClock";
import { cloneIdentityOf } from "./repos.ts";
import { FOUND_NOTHING_FOR_MS } from "./found-nothing.ts";
import { type MachineMarksByHost, makeStopMarks } from "./stop-marks.ts";
import { COMMIT, MACHINE, thread, URL } from "./stop-resume-test-fixtures.ts";
import { resumeHost, type StopResumeDeps } from "./stop-resume.ts";
import { NOTHING_KEPT, type RestoreRequest } from "./stop.ts";

const RESTORED: HostStopRestored = { restored: true, commit: COMMIT, source: "ref" };
const NOTHING: HostStopRestored = { restored: false, note: NOTHING_KEPT };
const CLONE = "/clones/widgets";
const id = (name: string) => ThreadId.make(name);
const cwdOf = (name: string) => `/clones/widgets-trees/${name}`;
const made = (name: string, path = cwdOf(name)) =>
  thread(name, {
    path,
    branch: `gram/${name}`,
    repoRoot: CLONE,
    cloneIdentity: cloneIdentityOf(URL)!,
  });

type Answer = HostStopRestored | HostFailed;

/** A machine whose every start is on an empty disk, its marks kept across restarts of this Gram. */
const machineOf = (threads: ReadonlyArray<ReturnType<typeof thread>>) => {
  let saved: MachineMarksByHost = {};
  let at = 0;
  let disks = 0;
  const open = () =>
    makeStopMarks(() => at, undefined, undefined, undefined, {
      initial: saved,
      save: (all) => {
        saved = structuredClone(all);
      },
    });
  const world = {
    stops: open(),
    threads,
    present: new Set<string>([CLONE]),
    asked: [] as Array<string>,
    gone: false,
    answer: (_request: RestoreRequest): Answer => RESTORED,
    during: (_request: RestoreRequest): Effect.Effect<void> => Effect.void,
    restart: () => {
      world.stops = open();
    },
    later: (ms: number) => {
      at += ms;
    },
    /** Resumes it on another disk, and says which threads the remote was asked for. */
    resume: (options: Parameters<typeof resumeHost>[2] = {}) =>
      Effect.gen(function* () {
        disks += 1;
        world.stops.arrive(MACHINE, { diskId: `disk-${String(disks).padStart(8, "0")}` });
        world.asked = [];
        const deps = {
          hosts: {
            connection: () =>
              Effect.succeed({
                gone: () => world.gone,
                git: { present: (cwd: string) => Effect.sync(() => world.present.has(cwd)) },
                stop: {
                  restore: (request: RestoreRequest) =>
                    Effect.gen(function* () {
                      world.asked.push(request.threadId);
                      yield* world.during(request);
                      const answer = world.answer(request);
                      return answer instanceof HostFailed ? yield* answer : answer;
                    }),
                },
              }),
            stops: world.stops,
          },
          store: { listThreads: Effect.sync(() => world.threads) },
          runtimes: { startSession: () => Effect.void },
        } as unknown as StopResumeDeps;
        const resumed = yield* resumeHost(deps, MACHINE, options);
        return { resumed, asked: world.asked };
      }),
  };
  return world;
};

const MANY = Array.from({ length: 30 }, (_, at) => `t-${at}`);

describe("the order folders are put back in", () => {
  it.effect("puts a thread opened midway next, after the folder under way, and all the rest", () =>
    Effect.gen(function* () {
      const world = machineOf(MANY.map((name) => made(name)));
      world.during = ({ threadId }) =>
        Effect.sync(() => {
          if (threadId === "t-3") world.stops.awaiting(MACHINE, id("t-25"));
        });
      const { resumed, asked } = yield* world.resume();
      expect(asked.slice(0, 6)).toEqual(["t-0", "t-1", "t-2", "t-3", "t-25", "t-4"]);
      expect(asked.toSorted()).toEqual(MANY.toSorted());
      expect(resumed.restored).toHaveLength(MANY.length);
      expect(world.stops.owes(MACHINE)).toBe(false);
    }),
  );

  it.effect("puts the thread opened last before those already waited for, which come after", () =>
    Effect.gen(function* () {
      const world = machineOf(MANY.map((name) => made(name)));
      for (const name of ["t-10", "t-11", "t-12"]) world.stops.awaiting(MACHINE, id(name));
      world.during = ({ threadId }) =>
        Effect.sync(() => {
          if (threadId === "t-12") world.stops.awaiting(MACHINE, id("t-29"));
        });
      const { asked } = yield* world.resume();
      expect(asked.slice(0, 5)).toEqual(["t-12", "t-29", "t-11", "t-10", "t-0"]);
      expect(asked.toSorted()).toEqual(MANY.toSorted());
    }),
  );

  it.effect("takes a shared folder next for any thread in it, and once for all of them", () =>
    Effect.gen(function* () {
      const shared = cwdOf("shared");
      const world = machineOf([
        made("t-a"),
        made("t-b"),
        made("t-c"),
        { ...made("t-old", shared), lastActivityAt: 1 },
        { ...made("t-new", shared), lastActivityAt: 2 },
      ]);
      world.during = ({ threadId }) =>
        Effect.sync(() => {
          if (threadId === "t-a") world.stops.awaiting(MACHINE, id("t-old"));
        });
      const { asked } = yield* world.resume();
      expect(asked).toEqual(["t-a", "t-new", "t-b", "t-c"]);
      expect(world.stops.blocks(MACHINE)).toEqual({});
    }),
  );
});

const foundNow = (world: ReturnType<typeof machineOf>) => {
  world.answer = () => RESTORED;
  return Effect.map(world.resume(), ({ asked }) => {
    expect(asked).toContain("t-empty");
    expect(world.stops.blocked(MACHINE, id("t-empty"))).toBeUndefined();
  });
};

describe("a folder the remote had nothing of", () => {
  /** One thread with nothing kept, found out by a first resume, beside one that comes back. */
  const known = Effect.gen(function* () {
    const world = machineOf([made("t-empty"), made("t-fine")]);
    world.answer = ({ threadId }) => (threadId === "t-empty" ? NOTHING : RESTORED);
    const first = yield* world.resume();
    expect(first.asked).toEqual(["t-empty", "t-fine"]);
    return { world, first };
  });

  it.effect("isn't asked for on the next disk, nor after a restart, and is said as before", () =>
    Effect.gen(function* () {
      const { world, first } = yield* known;
      const why = world.stops.blocked(MACHINE, id("t-empty"));
      expect(why).toContain(NOTHING_KEPT);
      for (const restart of [false, true]) {
        if (restart) world.restart();
        const again = yield* world.resume();
        expect(again.asked).toEqual(["t-fine"]);
        expect(again.resumed.missing).toEqual(first.resumed.missing);
        expect(world.stops.blocked(MACHINE, id("t-empty"))).toBe(why);
      }
    }),
  );

  it.effect("is asked for again at once when the look failed", () =>
    Effect.gen(function* () {
      const world = machineOf([made("t-empty")]);
      for (const message of ["git ls-remote failed", "Authentication failed"]) {
        world.answer = () => new HostFailed({ message });
        expect((yield* world.resume()).asked).toEqual(["t-empty"]);
      }
      yield* foundNow(world);
    }),
  );

  it.effect("is asked for again when the machine never answered", () =>
    Effect.gen(function* () {
      const world = machineOf([made("t-empty")]);
      world.answer = () => NOTHING;
      world.during = () => Effect.never;
      const resuming = yield* Effect.forkScoped(world.resume());
      yield* TestClock.adjust("30 minutes");
      expect((yield* Fiber.join(resuming)).resumed.refused).toHaveLength(1);
      world.during = () => Effect.void;
      yield* foundNow(world);
    }),
  );

  it.effect("is asked for again when the connection went during the look", () =>
    Effect.gen(function* () {
      const world = machineOf([made("t-empty")]);
      world.answer = () => NOTHING;
      world.during = () =>
        Effect.sync(() => {
          world.gone = true;
        });
      yield* Effect.flip(world.resume());
      world.gone = false;
      world.during = () => Effect.void;
      yield* foundNow(world);
    }),
  );

  it.effect("is asked for at every resume while a stop is known to have kept work of it", () =>
    Effect.gen(function* () {
      const world = machineOf([made("t-empty")]);
      world.stops.keep(MACHINE, id("t-empty"), cwdOf("t-empty"), {
        commit: COMMIT,
        caughtUp: true,
      });
      world.answer = () => NOTHING;
      yield* world.resume();
      yield* foundNow(world);
    }),
  );

  it.effect("is found once work of it is kept, here or on another machine", () =>
    Effect.gen(function* () {
      const moved = (yield* known).world;
      moved.stops.keep(HostId.make("m-2"), id("t-empty"), "/elsewhere", {
        commit: COMMIT,
        caughtUp: false,
      });
      yield* foundNow(moved);
      const { world } = yield* known;
      world.stops.keep(MACHINE, id("t-empty"), cwdOf("t-empty"), {
        commit: COMMIT,
        caughtUp: false,
      });
      yield* foundNow(world);
    }),
  );

  it.effect("is found when put back by hand, and asked for once it is gone again", () =>
    Effect.gen(function* () {
      const { world } = yield* known;
      world.present.add(cwdOf("t-empty"));
      world.answer = () => ({ restored: false, there: true });
      yield* world.resume();
      expect(world.asked).toContain("t-empty");
      world.present.delete(cwdOf("t-empty"));
      yield* foundNow(world);
    }),
  );

  it.effect("is found when a person writes to its thread, or asks the resume to look again", () =>
    Effect.gen(function* () {
      const written = (yield* known).world;
      written.stops.lookAgain(id("t-fine"));
      expect((yield* written.resume()).asked).toEqual(["t-fine"]);
      written.stops.lookAgain(id("t-empty"));
      yield* foundNow(written);
      const { world } = yield* known;
      world.answer = () => new HostFailed({ message: "git ls-remote failed" });
      expect((yield* world.resume({ lookAgain: true })).asked).toContain("t-empty");
      yield* foundNow(world);
    }),
  );

  it.effect("is asked for when its thread is on another branch now", () =>
    Effect.gen(function* () {
      const { world } = yield* known;
      world.threads = world.threads.map((each) =>
        each.id === "t-empty"
          ? { ...each, checkout: { ...each.checkout, branch: "gram/renamed" } }
          : each,
      );
      yield* foundNow(world);
    }),
  );

  it.effect("is asked for where the disk has no clone yet, and the clock went back", () =>
    Effect.gen(function* () {
      const { world } = yield* known;
      world.present.delete(CLONE);
      world.during = () => Effect.sync(() => void world.present.add(CLONE));
      expect((yield* world.resume()).asked).toEqual(["t-empty", "t-fine"]);
      expect((yield* world.resume()).asked).toEqual(["t-fine"]);
      world.later(-60_000);
      yield* foundNow(world);
    }),
  );

  it.effect("is asked for again after a day, for what was pushed there by other means", () =>
    Effect.gen(function* () {
      const { world } = yield* known;
      world.later(FOUND_NOTHING_FOR_MS - 1);
      expect((yield* world.resume()).asked).toEqual(["t-fine"]);
      world.later(1);
      yield* foundNow(world);
    }),
  );
});

describe("the log of how long a resume took", () => {
  it.effect("says the whole, and what went to folders put back and to those that weren't", () =>
    Effect.gen(function* () {
      const world = machineOf([made("t-a"), made("t-empty"), made("t-b"), made("t-failed")]);
      const seconds: Record<string, number> = { "t-a": 5, "t-empty": 1, "t-b": 7, "t-failed": 2 };
      world.answer = ({ threadId }) =>
        threadId === "t-empty"
          ? NOTHING
          : threadId === "t-failed"
            ? new HostFailed({ message: "git fetch failed" })
            : RESTORED;
      world.during = ({ threadId }) => TestClock.adjust(`${seconds[threadId]!} seconds`);
      const lines: Array<Record<string, unknown>> = [];
      const logger = Logger.make(({ message, fiber }) => {
        if ([message].flat().includes("a machine's threads were resumed"))
          lines.push({ ...fiber.getRef(References.CurrentLogAnnotations) });
      });
      yield* world.resume().pipe(Effect.provide(Logger.layer([logger])));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ tookMs: 15_000, restoredMs: 12_000, blockedMs: 3_000 });
    }),
  );
});
