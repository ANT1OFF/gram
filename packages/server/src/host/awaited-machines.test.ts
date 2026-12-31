import { describe, expect, it } from "@effect/vitest";
import { HostId, HostUnavailable, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { makeStopMarks, RESUME_STALL_MS } from "./stop-marks.ts";
import { stopStatus } from "./stop-resume.ts";
import { generateHostKey } from "./machine-keys.ts";
import {
  createPairedMachines,
  MAX_PROVISIONED,
  memoryMachineStore,
  NO_ROOM_TO_TAKE_BACK,
} from "./paired-machines.ts";
import type { RemoteHostsShape, SignedOut } from "./remote-hosts.ts";
import {
  awaitedMachines,
  MACHINE_FORGOTTEN,
  MACHINE_NOT_STARTED,
  type WorkerHost,
} from "./worker-host.ts";

// A session about to open on a joined machine that was stopped and started on another disk waits
// for the machine's threads to be resumed: until then its folder may not be there.

const ID = HostId.make("m-one");
const HOST = { id: ID } as unknown as WorkerHost;

const setup = (embedding = true, via?: string, startsNone = false) => {
  let online = true;
  let signedOut: SignedOut | undefined;
  const stops = makeStopMarks();
  const get = (id: HostId) =>
    online
      ? Effect.succeed(HOST)
      : Effect.fail(new HostUnavailable({ hostId: id, message: "away" }));
  const forSession = awaitedMachines(
    get,
    {
      machines: { get: () => ({ confirmedAt: 1, name: "The worker", via }) } as never,
      stops,
      signedOutOf: () => signedOut,
    },
    { getSettings: Effect.succeed({ hosting: { enabled: embedding } } as never) },
    60_000,
    () => Effect.succeed(startsNone),
  );
  return {
    stops,
    forSession,
    away: () => (online = false),
    back: () => (online = true),
    /** A call for the machine was refused: this computer is signed out of its server. */
    refusedSignedOut: (why: string) => {
      signedOut = { since: 1, why, told: (signedOut?.told ?? 0) + 1 };
    },
  };
};

const OPEN_THREADS = {
  listThreads: Effect.succeed([
    { id: "t-one", parked: false },
    { id: "t-archived", parked: true },
  ]),
} as never;

describe("a session on a machine started again after a stop", () => {
  it.effect("waits for its threads to be resumed before it opens", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { stops, forSession, away, back } = setup();
        stops.stopped(ID, []);
        stops.away(ID);
        away();
        // It dials in again, on another disk: its folders are put back by the resume.
        back();
        stops.back(ID);
        const opening = yield* Effect.forkScoped(forSession(ID));
        yield* TestClock.adjust("5 seconds");
        expect(opening.pollUnsafe()).toBeUndefined();
        stops.resumed(ID);
        yield* TestClock.adjust("1 second");
        expect(yield* Fiber.join(opening)).toBe(HOST);
      }),
    ),
  );

  it.effect("waits past its own wait for a resume under way, for as long as that runs", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { stops, forSession, away, back } = setup();
        stops.stopped(ID, []);
        stops.away(ID);
        away();
        back();
        stops.back(ID);
        // Its resume is putting folders back: longer than the minute the session waits for a start.
        const generation = stops.resumeStarted(ID);
        const opening = yield* Effect.forkScoped(forSession(ID));
        yield* TestClock.adjust("3 minutes");
        expect(opening.pollUnsafe()).toBeUndefined();
        stops.settle(ID, generation);
        stops.resumed(ID, generation);
        yield* TestClock.adjust("1 second");
        expect(yield* Fiber.join(opening)).toBe(HOST);
      }),
    ),
  );

  it.effect("times out waiting for a relayed worker and can retry once it is ready", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { stops, forSession, away, back } = setup(true, "https://hosted.example");
        away();
        stops.stopped(ID, []);
        stops.away(ID);
        const opening = yield* Effect.forkScoped(Effect.flip(forSession(ID)));
        yield* TestClock.adjust("30 seconds");
        expect(stops.wanted(ID)).toBe(true);

        back();
        stops.back(ID);
        const generation = stops.resumeStarted(ID);
        yield* TestClock.adjust("31 seconds");
        expect(yield* Fiber.join(opening)).toMatchObject({ hostId: ID, _tag: "HostUnavailable" });
        expect(stops.wanted(ID)).toBe(false);

        stops.settle(ID, generation);
        stops.resumed(ID, generation);
        expect(yield* forSession(ID)).toBe(HOST);
      }),
    ),
  );

  it.effect("ends at once, saying so, when a start is refused as this computer is signed out", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { stops, forSession, away, refusedSignedOut } = setup(true, "https://hosted.example");
        away();
        stops.stopped(ID, []);
        stops.away(ID);
        // Said by an earlier wait's wake: this one asks again rather than end on it.
        refusedSignedOut("This computer is signed out of Hosted. Sign in again.");
        const opening = yield* Effect.forkScoped(Effect.flip(forSession(ID)));
        yield* TestClock.adjust("2 seconds");
        expect(opening.pollUnsafe()).toBeUndefined();
        expect(stops.wanted(ID)).toBe(true);
        refusedSignedOut("This computer is signed out of Hosted. Sign in again.");
        yield* TestClock.adjust("1 second");
        const failed = yield* Fiber.join(opening);
        expect(failed).toMatchObject({ hostId: ID, _tag: "HostUnavailable" });
        expect(failed.message).toContain("This computer is signed out of Hosted. Sign in again.");
        expect(failed.message).not.toMatch(/not ready within/);
        expect(stops.wanted(ID)).toBe(false);
      }),
    ),
  );

  it.effect("waits too when this Gram never saw the stop but was told the disk is new", () =>
    Effect.scoped(
      Effect.gen(function* () {
        // As after a restart: nothing remembered of the stop, only what the starter said.
        const { stops, forSession } = setup();
        stops.expect(ID);
        stops.back(ID);
        const opening = yield* Effect.forkScoped(forSession(ID));
        yield* TestClock.adjust("5 seconds");
        expect(opening.pollUnsafe()).toBeUndefined();
        stops.resumed(ID);
        yield* TestClock.adjust("1 second");
        expect(yield* Fiber.join(opening)).toBe(HOST);
      }),
    ),
  );

  it.effect("opens a thread's session once its own folders are back, before the rest", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { stops, forSession } = setup();
        const mine = ThreadId.make("t-mine");
        stops.expect(ID);
        stops.back(ID);
        const opening = yield* Effect.forkScoped(forSession(ID, mine));
        yield* TestClock.adjust("5 seconds");
        expect(opening.pollUnsafe()).toBeUndefined();
        // Its folders go first.
        expect([...stops.awaited(ID)]).toEqual([mine]);
        stops.threadBack(ID, ThreadId.make("t-other"));
        yield* TestClock.adjust("5 seconds");
        expect(opening.pollUnsafe()).toBeUndefined();
        stops.threadBack(ID, mine);
        yield* TestClock.adjust("1 second");
        expect(yield* Fiber.join(opening)).toBe(HOST);
        // Another thread on it still waits for the whole resume.
        expect(stops.resuming(ID)).toBe(true);
      }),
    ),
  );

  it.effect("opens at once on a machine that was only readied and taken back", () =>
    Effect.gen(function* () {
      const { stops, forSession } = setup();
      stops.stopped(ID, []);
      stops.back(ID);
      expect(yield* forSession(ID)).toBe(HOST);
    }),
  );
});

describe("a session on a machine back on another disk, with the hosted features off", () => {
  it.effect("waits for the machine's resume rather than open over folders not put back", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { stops, forSession, away } = setup(false);
        stops.arrive(ID, { diskId: "disk-aaaaaaaa", bootId: "boot-aaaaaaaa" });
        stops.arrive(ID, { diskId: "disk-bbbbbbbb", bootId: "boot-bbbbbbbb" });
        stops.back(ID);
        const opening = yield* Effect.forkScoped(forSession(ID));
        yield* TestClock.adjust("5 seconds");
        expect(opening.pollUnsafe()).toBeUndefined();
        stops.resumed(ID, stops.resumeStarted(ID), true);
        yield* TestClock.adjust("1 second");
        expect(yield* Fiber.join(opening)).toBe(HOST);
        // A machine that is away isn't waited for, as before.
        away();
        const refused = yield* Effect.flip(forSession(ID));
        expect(refused.message).toBe("away");
      }),
    ),
  );
});

describe("the stop status of a machine back after a stop", () => {
  it.effect("still says it is owed a resume after the sessions waiting on it gave up", () =>
    Effect.gen(function* () {
      let at = 0;
      const stops = makeStopMarks(() => at);
      const deps = {
        hosts: {
          machines: { list: () => [{ id: ID, name: "box", confirmedAt: 1 }] },
          connection: () => Effect.succeed({}),
          stops,
        } as never,
      };
      stops.expect(ID);
      stops.back(ID);
      at = RESUME_STALL_MS;
      expect(stops.resuming(ID)).toBe(true);
      expect(stops.stalled(ID)).toBe(RESUME_STALL_MS);
      expect((yield* stopStatus({ ...deps, store: OPEN_THREADS }))[0]).toMatchObject({
        resuming: true,
      });
    }),
  );

  it.effect("says it is owed a resume until it has one, however it was started", () =>
    Effect.gen(function* () {
      const stops = makeStopMarks();
      const deps = {
        hosts: {
          machines: { list: () => [{ id: ID, name: "box", confirmedAt: 1 }] },
          connection: () => Effect.succeed({}),
          stops,
        } as never,
      };
      stops.stopped(ID, []);
      stops.away(ID);
      stops.back(ID);
      expect((yield* stopStatus({ ...deps, store: OPEN_THREADS }))[0]).toMatchObject({
        online: true,
        resuming: true,
      });
      stops.resumed(ID);
      expect((yield* stopStatus({ ...deps, store: OPEN_THREADS }))[0]?.resuming).toBeUndefined();
    }),
  );

  it.effect("names each thread a resume couldn't put back, with why", () =>
    Effect.gen(function* () {
      const stops = makeStopMarks();
      const deps = {
        hosts: {
          machines: { list: () => [{ id: ID, name: "box", confirmedAt: 1 }] },
          connection: () => Effect.succeed({}),
          stops,
        } as never,
      };
      stops.stopped(ID, []);
      stops.away(ID);
      stops.back(ID);
      const generation = stops.resumeStarted(ID);
      stops.block(ID, ThreadId.make("t-one"), "Its folder couldn't be fetched.", generation);
      stops.resumed(ID, generation, true);
      expect((yield* stopStatus({ ...deps, store: OPEN_THREADS }))[0]).toMatchObject({
        blocked: [{ threadId: "t-one", reason: "Its folder couldn't be fetched." }],
      });
      // A later resume that puts it back lifts it.
      stops.threadBack(ID, ThreadId.make("t-one"));
      expect((yield* stopStatus({ ...deps, store: OPEN_THREADS }))[0]?.blocked).toBeUndefined();
      // Nor is one named that nobody opens: archived, or closed since.
      stops.block(ID, ThreadId.make("t-archived"), "Its folder is gone.");
      stops.block(ID, ThreadId.make("t-closed"), "Its folder is gone.");
      expect((yield* stopStatus({ ...deps, store: OPEN_THREADS }))[0]?.blocked).toBeUndefined();
    }),
  );
});

const onPutAwayHost = (options: { readonly embedding?: boolean; readonly full?: boolean } = {}) => {
  const machines = createPairedMachines(memoryMachineStore());
  const provisioned = machines.provision({
    name: "sandbox",
    platform: "linux",
    publicKey: generateHostKey().publicKey,
    owner: "run/1",
    onDemand: "thread",
  });
  if (provisioned.kind !== "provisioned") throw new Error(provisioned.message);
  const { id } = provisioned.machine;
  machines.putAway(id);
  if (options.full === true)
    for (let n = 0; n < MAX_PROVISIONED; n++)
      machines.provision({
        name: `other ${n}`,
        platform: "linux",
        publicKey: generateHostKey().publicKey,
      });
  const stops = makeStopMarks();
  let online = false;
  const connection = (hostId: HostId) =>
    Effect.suspend(() =>
      online ? Effect.succeed(HOST) : Effect.fail(new HostUnavailable({ hostId, message: "away" })),
    );
  const hosts = { machines, stops, connection } as unknown as RemoteHostsShape;
  return {
    id,
    machines,
    hosts,
    forSession: awaitedMachines(
      connection,
      hosts,
      {
        getSettings: Effect.succeed({
          hosting: { enabled: options.embedding ?? true },
        } as never),
      },
      60_000,
    ),
    start: () => (online = true),
  };
};

describe("a session that may not have its machine started", () => {
  const T = ThreadId.make("t-synthetic");

  it.effect("is refused at once by one that is off or being stopped, which it never asks for", () =>
    Effect.gen(function* () {
      const { stops, forSession, away, back } = setup(true, undefined, true);
      away();
      expect((yield* Effect.flip(forSession(ID, T))).message).toBe(MACHINE_NOT_STARTED);
      expect(stops.wanted(ID)).toBe(false);
      back();
      stops.readying(ID);
      expect((yield* Effect.flip(forSession(ID, T))).message).toBe(MACHINE_NOT_STARTED);
      expect(stops.wanted(ID)).toBe(false);
    }),
  );

  it.effect("opens on one that is there", () =>
    Effect.gen(function* () {
      const { forSession } = setup(true, undefined, true);
      expect(yield* forSession(ID, T)).toBe(HOST);
    }),
  );
});

describe("a session on a host put away", () => {
  it.effect("has it listed and wanted again, and opens once it is there", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { id, hosts, forSession, start } = onPutAwayHost();
        expect(yield* stopStatus({ hosts, store: OPEN_THREADS })).toEqual([]);
        const opening = yield* Effect.forkScoped(forSession(id));
        yield* TestClock.adjust("5 seconds");
        expect(yield* stopStatus({ hosts, store: OPEN_THREADS })).toMatchObject([
          { id, name: "sandbox", online: false, wanted: true },
        ]);
        start();
        yield* TestClock.adjust("1 second");
        expect(yield* Fiber.join(opening)).toBe(HOST);
      }),
    ),
  );

  it.effect("says there is no room when it can't be listed again, and leaves it put away", () =>
    Effect.gen(function* () {
      const { id, machines, forSession } = onPutAwayHost({ full: true });
      expect((yield* Effect.flip(forSession(id))).message).toBe(NO_ROOM_TO_TAKE_BACK);
      expect(machines.awayOf(id)).toBeDefined();
    }),
  );

  it.effect("leaves it put away where nobody starts machines", () =>
    Effect.gen(function* () {
      const { id, machines, forSession } = onPutAwayHost({ embedding: false });
      expect((yield* Effect.flip(forSession(id))).message).toBe("away");
      expect(machines.awayOf(id)).toBeDefined();
    }),
  );

  it.effect("says a removed machine is gone, and how to carry on", () =>
    Effect.gen(function* () {
      const { id, machines, forSession } = onPutAwayHost();
      machines.remove(id);
      expect((yield* Effect.flip(forSession(id))).message).toBe(MACHINE_FORGOTTEN);
    }),
  );
});
