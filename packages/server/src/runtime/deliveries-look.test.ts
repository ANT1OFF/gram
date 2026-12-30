// Whatever keeps a system delivery from being sent as it arrives, it waits, and is tried again while
// the thread has a running turn (`makeKeepLooking`). Over the queue alone, so that each way
// `pumpDeliveries` and `makeSteerDeliveries` return early can be set by hand.
import { describe, expect, it } from "@effect/vitest";
import type { Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Semaphore from "effect/Semaphore";
import * as TestClock from "effect/testing/TestClock";
import { makeMessageQueue, type MessageQueueDeps } from "./message-queue.ts";
import type { Runtime } from "./runtime-state.ts";
import { makeTurnLifecycle, type TurnLifecycleDeps } from "./turn-lifecycle.ts";
import { DELIVERY_RECHECK } from "./steered-delivery.ts";

const THREAD = "t1" as ThreadId;

const place = Effect.gen(function* () {
  const fibers = yield* FiberSet.make();
  const is = { queueHeld: false, limited: false, stopping: false, hold: true, asked: 0 };
  const thread: { value: Partial<Thread> } = { value: {} };
  const turn = { id: "turn" };
  const rt = {
    threadId: THREAD,
    lock: yield* Semaphore.make(1),
    status: "running",
    session: {},
    turn,
    capabilities: { steer: true },
    queue: [],
    background: [],
    activity: { subagentsRunning: false },
    deliveries: new Map(),
    closing: false,
    reserved: false,
  } as unknown as Runtime;
  const { pumpDeliveries, holdSteers, keepLooking } = makeMessageQueue({
    store: { getThread: () => Effect.sync(() => thread.value) },
    queueHeld: () => Effect.sync(() => is.queueHeld),
    waitWithAccount: () => Effect.sync(() => is.limited),
    isShuttingDown: () => is.stopping,
    dispatch: () => Effect.void,
    failPendingDeliveries: () => Effect.sync(() => rt.deliveries.clear()),
    outlive: (run: Effect.Effect<unknown>) => FiberSet.run(fibers, run),
  } as unknown as MessageQueueDeps);
  const holds = holdSteers(() =>
    Effect.sync(() => {
      is.asked += 1;
      return is.hold;
    }),
  );
  let built = 0;
  /** News, which is dropped as it is about to be sent. */
  const arrives = Effect.suspend(() => {
    rt.deliveries.set("news", {
      steer: true,
      build: () => Effect.sync(() => void (built += 1)),
      accepted: () => Effect.void,
      failed: () => Effect.void,
    });
    return pumpDeliveries(rt);
  });
  const looks = Effect.gen(function* () {
    yield* TestClock.adjust(DELIVERY_RECHECK);
    for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
  });
  const clears = ({ off, startsRunning }: Obstacle) =>
    Effect.suspend(() => {
      off(at);
      return startsRunning === true ? keepLooking(rt) : Effect.void;
    });
  const at = { rt, is, thread, turn };
  return { ...at, holds, arrives, looks, clears, built: () => built };
});
interface Place {
  readonly rt: Runtime;
  readonly is: { queueHeld: boolean; limited: boolean; stopping: boolean };
  readonly thread: { value: Partial<Thread> };
  readonly turn: object;
}

interface Obstacle {
  readonly what: string;
  readonly on: (at: Place) => void;
  readonly off: (at: Place) => void;
  /** The thread starts running as it clears, which `setStatus` tells `keepLooking`. */
  readonly startsRunning?: true;
}

const field = <K extends keyof Runtime>(
  what: string,
  name: K,
  on: unknown,
  off: unknown = undefined,
): Obstacle => ({
  what,
  on: ({ rt }) => void Object.assign(rt, { [name]: on }),
  off: ({ rt }) => void Object.assign(rt, { [name]: off }),
});
const state = (status: string, turn = true): Obstacle => ({
  what: `the thread is ${status}${turn ? "" : ", before its turn is open"}`,
  on: ({ rt }) => void Object.assign(rt, { status, ...(turn ? {} : { turn: undefined }) }),
  off: (at) => void Object.assign(at.rt, { status: "running", turn: at.turn }),
  startsRunning: true,
});
const threadIs = (what: string, value: object): Obstacle => ({
  what,
  on: ({ thread }) => void (thread.value = value),
  off: ({ thread }) => void (thread.value = {}),
});
const answers = (what: string, name: "queueHeld" | "limited" | "stopping"): Obstacle => ({
  what,
  on: ({ is }) => void (is[name] = true),
  off: ({ is }) => void (is[name] = false),
});

const IN_THE_WAY: ReadonlyArray<Obstacle> = [
  state("needsApproval"),
  state("needsInput"),
  state("starting", false),
  answers("the server is about to stop, and doesn't", "stopping"),
  answers("the account is out of usage", "limited"),
  answers("a person paused the queue", "queueHeld"),
  threadIs("the session is being switched", { sessionSwitch: { phase: "switching" } }),
  threadIs("a switch has its handoff to give first", {
    sessionSwitch: { phase: "ready", handoff: {} },
  }),
  threadIs("the thread waits for a machine", { awaitingMachine: { since: 0 } }),
  threadIs("the thread runs on a server", { sentTo: {} }),
  field("a hook of the worktree runs", "activeWorktreeHook", true),
  field("its folder is being cleaned up", "reserved", true, false),
  field("a stop is on its way", "stopsPending", 1, 0),
  field("its session isn't there yet", "session", undefined, {}),
  field("what the agent can do isn't known yet", "capabilities", undefined, { steer: true }),
  field("a message is being steered in", "steering", {}),
  field("another delivery is being steered in", "steeredDelivery", {}),
  field("the turn is a delivery's own, not yet taken", "carrying", { turnId: "turn" }),
  field("something is queued", "queue", [{ id: "q", input: { text: "x", notice: {} } }], []),
  {
    what: "an idle thread is about to open its session anew",
    on: ({ rt }) => void Object.assign(rt, { status: "idle", turn: undefined, reopenOnIdle: true }),
    off: ({ rt, turn }) => void Object.assign(rt, { status: "running", turn, reopenOnIdle: false }),
    startsRunning: true,
  },
  {
    what: "the turn before it compacts the idle thread",
    on: ({ rt }) =>
      void Object.assign(rt, { turn: { id: "other", idleCompaction: { compacted: false } } }),
    off: ({ rt, turn }) => void Object.assign(rt, { turn }),
  },
];

describe("news that arrives while something is in its way", () => {
  it.effect.each(IN_THE_WAY)("joins the turn once that and the hold are gone: $what", (obstacle) =>
    Effect.gen(function* () {
      const at = yield* place;
      yield* at.holds;
      obstacle.on(at);
      yield* at.arrives;
      yield* at.looks;
      expect(at.built()).toBe(0);
      yield* at.clears(obstacle);
      yield* at.looks;
      yield* at.looks;
      expect(at.built()).toBe(0);
      obstacle.on(at);
      at.is.hold = false;
      yield* at.looks;
      expect(at.built()).toBe(0);
      yield* at.clears(obstacle);
      yield* at.looks;
      expect(at.built()).toBe(1);
      yield* at.looks;
      expect(at.rt.lookingAtDeliveries).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect.each(IN_THE_WAY)(
    "joins it too when the hold ended before any look: $what",
    (obstacle) =>
      Effect.gen(function* () {
        const at = yield* place;
        yield* at.holds;
        obstacle.on(at);
        yield* at.arrives;
        at.is.hold = false;
        yield* at.looks;
        yield* at.looks;
        expect(at.built()).toBe(0);
        yield* at.clears(obstacle);
        yield* at.looks;
        expect(at.built()).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { status: "idle", session: {} },
    { status: "cold", session: undefined },
    { status: "running, between turns", session: {} },
    { status: "needsApproval" },
    { status: "needsInput" },
    { status: "ended" },
  ])("isn't looked at while the thread is $status", (over) =>
    Effect.gen(function* () {
      const at = yield* place;
      yield* at.holds;
      yield* at.arrives;
      yield* at.looks;
      at.is.queueHeld = true;
      Object.assign(at.rt, over, "session" in over ? { turn: undefined } : {});
      if (over.status.startsWith("running")) at.rt.status = "running";
      yield* at.looks;
      yield* at.looks;
      expect(at.rt.lookingAtDeliveries).toBe(false);
      expect(at.built()).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("isn't tried again by itself in a turn that one was steered into", () =>
    Effect.gen(function* () {
      const at = yield* place;
      yield* at.holds;
      yield* at.arrives;
      yield* at.looks;
      at.rt.turn!.triedDelivery = true;
      at.is.hold = false;
      yield* at.looks;
      yield* at.looks;
      expect(at.built()).toBe(0);
      expect(at.rt.lookingAtDeliveries).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("is looked at as a turn opens in a thread that was left as running", () =>
    Effect.gen(function* () {
      const looked: Array<string> = [];
      const { setStatus } = makeTurnLifecycle({
        keepLooking: (rt: Runtime) => Effect.sync(() => void looked.push(rt.status)),
        hub: { publish: () => Effect.void },
      } as unknown as TurnLifecycleDeps);
      const { rt } = yield* place;
      yield* setStatus(rt, "running");
      expect(looked).toEqual(["running"]);
    }).pipe(Effect.scoped),
  );
});
