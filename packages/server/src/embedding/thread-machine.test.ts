import { describe, expect, it } from "@effect/vitest";
import { HostId, HostUnavailable, LOCAL_HOST_ID, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { NOT_YOUR_MACHINE } from "../host/ownership.ts";
import { makeMachinePreWake, MachinePreWake } from "../host/pre-wake.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { makeStopMarks } from "../host/stop-marks.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { SHARED_MACHINE } from "../rpc/handlers/terminal.ts";
import { EmbedInbound, type EmbedHandler } from "./inbound.ts";
import { notePrivacy, ONLY_READS } from "./readable-by.ts";
import { ASLEEP, NO_MACHINE, PERSON_WAIT_MS, ThreadMachineInboundLive } from "./thread-machine.ts";

const ADA = { id: "ada", name: "Ada" };
const GRACE = { id: "grace", name: "Grace" };

const world = (name: string, more: { thread?: object; hostId?: HostId; unpaired?: true } = {}) =>
  Effect.gen(function* () {
    const machineId = HostId.make(`machine-${name}`);
    const id = ThreadId.make(`thread-${name}`);
    const thread = {
      id,
      checkout: { path: `/work/${name}`, hostId: more.hostId ?? machineId },
      ...more.thread,
    };
    const machine = { id: machineId, name, confirmedAt: 1, owner: ADA.id, onDemand: "sandbox" };
    const stops = makeStopMarks();
    const events: Array<{ action: string; actor: { id: string } }> = [];
    let online = false;
    const remote = {
      machines: {
        get: () => (more.unpaired ? undefined : machine),
        awayOf: () => undefined,
        takeBack: () => machine,
        list: () => [machine],
        known: () => [machine],
        whyNotBack: () => "It can't come back.",
      },
      connection: (hostId: HostId) =>
        online
          ? Effect.succeed({} as never)
          : Effect.fail(new HostUnavailable({ hostId, message: "away" })),
      stops,
    } as never;
    const store = {
      getThread: (asked: ThreadId) =>
        asked === id ? Effect.succeed(thread) : Effect.fail(new Error("none")),
      getSettings: Effect.succeed({ hosting: { enabled: true } }),
      appendActorEvents: (entries: typeof events) =>
        Effect.sync(() => void events.push(...entries)),
    } as never;
    const handlers = new Map<string, EmbedHandler>();
    const preWake = yield* makeMachinePreWake({ remote, store });
    yield* Layer.build(
      ThreadMachineInboundLive.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(EmbedInbound, {
              route: (_method, route, handler) =>
                Effect.sync(() => void handlers.set(route, handler)),
              respond: () => Effect.succeed(undefined),
            }),
            Layer.succeed(RemoteHosts)(remote),
            Layer.succeed(ThreadStore)(store),
            Layer.succeed(MachinePreWake)(preWake),
          ),
        ),
      ),
    );
    return {
      id,
      machineId,
      stops,
      events,
      back: () => (online = true),
      ask: (as: unknown = ADA, threadId: unknown = id, rest: object = {}) =>
        handlers.get("thread-machine")!({ person: as, threadId, ...rest }).pipe(
          Effect.map(({ status, body }) => ({ status, ...(body as object) })),
        ),
    };
  });

describe("a thread's machine, started for a person's terminal or ports", () => {
  it.effect("is wanted until it is back, and recorded once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { ask, back, stops, machineId, events } = yield* world("start");
        expect(yield* ask()).toEqual({ status: 200, state: "starting", began: true });
        yield* TestClock.adjust("1 second");
        expect(stops.wanted(machineId)).toBe(true);
        expect(yield* ask()).toEqual({ status: 200, state: "starting" });
        back();
        yield* TestClock.adjust("2 seconds");
        expect(yield* ask()).toEqual({ status: 200, state: "ready" });
        expect(stops.wanted(machineId)).toBe(false);
        expect(events.map(({ action, actor }) => [action, actor.id])).toEqual([
          ["thread.machine", "ada"],
        ]);
      }),
    ),
  );

  it.effect("is let go when nobody asks any more", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { ask, stops, machineId } = yield* world("lapse");
        yield* ask();
        yield* TestClock.adjust(PERSON_WAIT_MS + 2_000);
        expect(stops.wanted(machineId)).toBe(false);
        expect(yield* ask()).toMatchObject({ began: true });
      }),
    ),
  );

  it.effect("is only looked at where the caller may not start it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { ask, back, stops, machineId, id, events } = yield* world("look");
        const look = () => ask(ADA, id, { start: false });
        expect(yield* look()).toEqual({ status: 409, error: ASLEEP });
        yield* TestClock.adjust("1 second");
        expect(stops.wanted(machineId)).toBe(false);
        back();
        expect(yield* look()).toEqual({ status: 200, state: "ready" });
        expect(events).toEqual([]);
      }),
    ),
  );

  it.effect("isn't started by whoever may not open a terminal on it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { ask, stops, machineId, id, events } = yield* world("others");
        expect(yield* ask(GRACE)).toEqual({ status: 409, error: NOT_YOUR_MACHINE });
        expect((yield* ask(ADA, "thread-none")).status).toBe(404);
        expect((yield* ask({})).status).toBe(400);
        notePrivacy({ id, readableBy: GRACE.id, readers: [ADA.id] });
        expect(yield* ask()).toEqual({ status: 409, error: ONLY_READS });
        yield* TestClock.adjust("1 second");
        expect(stops.wanted(machineId)).toBe(false);
        expect(events).toEqual([]);
      }),
    ),
  );

  it.effect("isn't started where it also holds a thread the person can't see", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { ask, stops, machineId } = yield* world("shared");
        notePrivacy({
          id: ThreadId.make("thread-private-beside"),
          readableBy: GRACE.id,
          checkout: { path: "/work/beside", hostId: machineId },
        });
        expect(yield* ask()).toEqual({ status: 409, error: SHARED_MACHINE });
        yield* TestClock.adjust("1 second");
        expect(stops.wanted(machineId)).toBe(false);
      }),
    ),
  );

  it.effect("says why there is none to start", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const none = yield* world("none", { hostId: LOCAL_HOST_ID });
        expect(yield* none.ask()).toEqual({ status: 409, error: NO_MACHINE });
        const gone = yield* world("gone", { unpaired: true });
        expect((yield* gone.ask()).status).toBe(409);
        const placed = yield* world("placed", {
          thread: { awaitingMachine: { startedBy: ADA.id } },
        });
        expect(yield* placed.ask()).toEqual({ status: 200, state: "starting" });
      }),
    ),
  );
});
