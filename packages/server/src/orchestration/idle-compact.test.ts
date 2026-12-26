import { describe, expect, it } from "@effect/vitest";
import type {
  GramUIMessage,
  Thread,
  ThreadId,
  TurnId,
  UsageSummary,
  WorkspaceId,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { Timers } from "../embedding/timers.ts";
import type { TurnRecord } from "../persistence/thread-store.ts";
import type { ComposerHold } from "../runtime/composer-presence.ts";
import type { DeliveryRest, SystemDelivery } from "../runtime/thread-runtimes.ts";
import {
  cacheTtlOf,
  IDLE_COMPACT_AFTER_MS,
  IDLE_COMPACT_LATEST_MS,
  IDLE_COMPACT_MIN_CONTEXT,
  IDLE_COMPACT_MIN_IDLE_MS,
  IDLE_COMPACT_RETRY_MS,
  IDLE_COMPACT_STOP_WAIT_MS,
  IDLE_COMPACT_WAKE_COST,
  idleCompactionCost,
  idleCompactPaysForWake,
  idleCompactTimerKey,
  makeIdleCompactor,
  planIdleCompact,
  restHold,
  type IdleCompactHold,
  type IdleCompactScope,
} from "./idle-compact.ts";

// Synthetic only: an invented thread on an invented Claude model; no CLI, login or provider.
const threadId = "t-idle" as ThreadId;
const workspaceId = "w-idle" as WorkspaceId;
const claude = { model: { agent: "claude", model: "fake-opus" } } as Pick<Thread, "model">;
const thread = { id: threadId, ...claude } as Thread;
const scope: IdleCompactScope = {
  workspaceId,
  enabled: true,
  kind: "orchestrator",
  kinds: ["orchestrator"],
};
/** A worker in a workspace covering workers, waiting on a monitor with no wake set. */
const waitingWorker: IdleCompactScope = {
  ...scope,
  kind: "worker",
  kinds: ["orchestrator", "worker"],
  awaits: { armed: true },
};
const MIN = 60_000;
const usageAt = (anchor: number, overrides: Partial<UsageSummary> = {}): UsageSummary => ({
  tokens: { inputTokens: 4, outputTokens: 900, cacheReadTokens: 400_000, cacheWriteTokens: 3_000 },
  contextTokens: 400_000,
  cacheWrites: { fiveMinute: 0, oneHour: 3_000 },
  lastRequestAt: anchor,
  ...overrides,
});
const ended = (at: number, turnId = "turn-1") => ({
  turnId: turnId as TurnId,
  reason: "completed" as const,
  synthesized: false,
  queueEmpty: true,
  endedAt: at,
});
const atRest: DeliveryRest = { status: "idle", background: 0, subagentsRunning: false, waiting: 0 };

const plan = (input: Partial<Parameters<typeof planIdleCompact>[0]> = {}) =>
  planIdleCompact({
    thread: claude,
    scope,
    usage: usageAt(0),
    end: ended(MIN),
    ...input,
  });

describe("planIdleCompact", () => {
  it("compacts 55 minutes after the anchor, before the cache can expire", () => {
    expect(plan()).toEqual({
      at: IDLE_COMPACT_AFTER_MS,
      deadline: IDLE_COMPACT_LATEST_MS,
      contextTokens: 400_000,
    });
  });

  it("waits at least ten idle minutes after a turn that ended late", () => {
    const end = 46 * MIN;
    expect(plan({ end: ended(end) })).toMatchObject({ at: end + IDLE_COMPACT_MIN_IDLE_MS });
    // Ending later still leaves no warm moment ten minutes on: skip, never compact cold.
    expect(plan({ end: ended(52 * MIN) })).toEqual({ skip: "tooLate" });
  });

  it("is off when the workspace turned it off, or for a kind it doesn't cover", () => {
    expect(plan({ scope: { ...scope, enabled: false } })).toEqual({ skip: "disabled" });
    expect(plan({ scope: undefined })).toEqual({ skip: "disabled" });
    expect(plan({ scope: { ...waitingWorker, kinds: ["orchestrator"] } })).toEqual({
      skip: "kind",
    });
    expect(plan({ scope: waitingWorker })).toEqual(
      expect.objectContaining({ contextTokens: 400_000 }),
    );
  });

  it("compacts a worker only while something armed will bring it back", () => {
    expect(plan({ scope: { ...waitingWorker, awaits: { armed: false } } })).toEqual({
      skip: "notWaiting",
    });
    expect(plan({ scope: { ...waitingWorker, awaits: undefined } })).toEqual({
      skip: "notWaiting",
    });
    // A wake after the cache expires: the compaction saves its turn the cold write.
    expect(
      plan({
        scope: {
          ...waitingWorker,
          awaits: { armed: true, nextWakeAt: IDLE_COMPACT_LATEST_MS + 1 },
        },
      }),
    ).toEqual(expect.objectContaining({ at: IDLE_COMPACT_AFTER_MS }));
    // One due while the cache is warm reads it itself.
    expect(
      plan({
        scope: { ...waitingWorker, awaits: { armed: true, nextWakeAt: IDLE_COMPACT_LATEST_MS } },
      }),
    ).toEqual({ skip: "wakeFirst" });
    // An orchestrator's own wakes change nothing for it.
    expect(plan({ scope: { ...scope, awaits: { armed: false, nextWakeAt: MIN } } })).toEqual(
      expect.objectContaining({ at: IDLE_COMPACT_AFTER_MS }),
    );
  });

  it("runs for Claude only", () => {
    expect(plan({ thread: { model: { agent: "codex", model: "gpt" } } as never })).toEqual({
      skip: "agent",
    });
  });

  it(`needs at least ${IDLE_COMPACT_MIN_CONTEXT} tokens of context`, () => {
    expect(plan({ usage: usageAt(0, { contextTokens: IDLE_COMPACT_MIN_CONTEXT - 1 }) })).toEqual({
      skip: "small",
    });
    expect(plan({ usage: usageAt(0, { contextTokens: IDLE_COMPACT_MIN_CONTEXT }) })).toMatchObject({
      contextTokens: IDLE_COMPACT_MIN_CONTEXT,
    });
  });

  it("skips a five-minute or unknown TTL", () => {
    expect(
      plan({ usage: usageAt(0, { cacheWrites: { fiveMinute: 10, oneHour: 3_000 } }) }),
    ).toEqual({ skip: "ttl" });
    const { cacheWrites: _, ...noSplit } = usageAt(0);
    expect(plan({ usage: noSplit })).toEqual({ skip: "ttl" });
    expect(plan({ usage: usageAt(0, { cacheWrites: { fiveMinute: 0, oneHour: 0 } }) })).toEqual({
      skip: "ttl",
    });
  });

  it("needs the anchor, and never plans after its own compaction", () => {
    const { lastRequestAt: _, ...noAnchor } = usageAt(0);
    expect(plan({ usage: noAnchor })).toEqual({ skip: "noUsage" });
    expect(plan({ usage: undefined })).toEqual({ skip: "noUsage" });
    expect(plan({ end: { ...ended(MIN), idleCompaction: "completed" } })).toEqual({
      skip: "idleCompaction",
    });
  });

  it("tries again after one that didn't complete only once the context grew", () => {
    expect(plan({ lastAttempt: 400_000 })).toEqual({ skip: "attempted" });
    expect(plan({ lastAttempt: 360_000 })).toMatchObject({ contextTokens: 400_000 });
  });
});

describe("cost model", () => {
  it("pays at least twice its cost at the threshold, and never below about 85k tokens", () => {
    const at = idleCompactionCost(IDLE_COMPACT_MIN_CONTEXT);
    expect(at.saving / at.cost).toBeGreaterThanOrEqual(2);
    expect(idleCompactionCost(85_000).net).toBeLessThan(0);
    expect(idleCompactionCost(IDLE_COMPACT_MIN_CONTEXT).net).toBeGreaterThan(0);
  });

  it("wakes a stopped server for any compaction it plans, and for none that can't pay", () => {
    expect(idleCompactionCost(IDLE_COMPACT_MIN_CONTEXT).net).toBeGreaterThan(
      4 * IDLE_COMPACT_WAKE_COST,
    );
    expect(idleCompactPaysForWake(IDLE_COMPACT_MIN_CONTEXT)).toBe(true);
    expect(idleCompactPaysForWake(85_000)).toBe(false);
  });

  it("reads the TTL only from writes that asked for an hour and nothing shorter", () => {
    expect(cacheTtlOf({ fiveMinute: 0, oneHour: 1 })).toBe("1h");
    expect(cacheTtlOf({ fiveMinute: 1, oneHour: 9 })).toBe("5m");
    expect(cacheTtlOf({ fiveMinute: 0, oneHour: 0 })).toBeUndefined();
    expect(cacheTtlOf(undefined)).toBeUndefined();
  });

  it("holds a thread that is not wholly at rest", () => {
    expect(restHold(atRest)).toBeUndefined();
    expect(restHold({ ...atRest, status: "error" })).toBe("notAtRest");
    expect(restHold({ ...atRest, background: 1 })).toBe("notAtRest");
    expect(restHold({ ...atRest, subagentsRunning: true })).toBe("notAtRest");
    expect(restHold({ ...atRest, waiting: 1 })).toBe("notAtRest");
  });
});

/** What an outside scheduler was told: each wait's key and time, and each it was taken back. */
interface Registered {
  readonly key: string;
  readonly at: number;
  ended?: "came" | "taken back";
}

/** A compactor over stubs: the deliveries it asks for, and switches for each hold. */
const harness = Effect.gen(function* () {
  const requests: Array<SystemDelivery> = [];
  const compacted: Array<string> = [];
  const registered: Array<Registered> = [];
  const state = {
    usage: usageAt(0) as UsageSummary | undefined,
    lastTurn: { id: "turn-1", threadId, startedAt: 0, endedAt: MIN, reason: "completed" } as
      | TurnRecord
      | undefined,
    lastTurnMessages: [] as ReadonlyArray<GramUIMessage>,
    messageReads: 0,
    presence: undefined as ComposerHold | undefined,
    held: undefined as IdleCompactHold | undefined,
    scope: scope as IdleCompactScope | undefined,
  };
  const scheduler = {
    until: (key: string, at: number) =>
      Effect.gen(function* () {
        const entry: Registered = { key, at };
        registered.push(entry);
        const now = yield* Clock.currentTimeMillis;
        yield* Effect.sleep(Math.max(0, at - now));
        entry.ended = "came";
      }).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            const entry = registered.at(-1);
            if (entry !== undefined && entry.ended === undefined) entry.ended = "taken back";
          }),
        ),
      ),
    keepRegistered: Effect.void,
  };
  const compactor = yield* makeIdleCompactor({
    runtimes: {
      requestSystemDelivery: (_threadId, _key, delivery) =>
        Effect.sync(() => void requests.push(delivery)),
    },
    store: {
      lastTurnUsage: () => Effect.sync(() => state.usage),
      getThread: () => Effect.succeed(thread),
      lastTurn: () => Effect.sync(() => state.lastTurn),
      turnMessages: () =>
        Effect.sync(() => {
          state.messageReads++;
          return state.lastTurnMessages;
        }),
    },
    presence: { holdOf: () => Effect.sync(() => state.presence) },
    scope: () => Effect.sync(() => state.scope),
    held: () => Effect.sync(() => state.held),
    compacted: (t) => Effect.sync(() => void compacted.push(t.id)),
  }).pipe(Effect.provideService(Timers, scheduler));
  const build = (rest: DeliveryRest = atRest) => requests.at(-1)!.build("turn-c" as TurnId, rest);
  return { compactor, requests, compacted, registered, state, build };
});

/** The user message an idle compaction's turn opens with, as the store keeps it. */
const compactionMessage = {
  id: "m-compact",
  role: "user",
  parts: [
    { type: "text", text: "/compact" },
    {
      type: "data-idle-compact",
      id: "m-compact",
      data: { kind: "idleCompact", contextTokens: 400_000, workspaceId },
    },
  ],
} as GramUIMessage;

/** Plans one compaction from now and lets it fall due. */
const due = (h: Effect.Success<typeof harness>) =>
  Effect.gen(function* () {
    yield* h.compactor.onTurnEnd(thread, ended(MIN));
    yield* TestClock.adjust(IDLE_COMPACT_AFTER_MS);
    expect(h.requests).toHaveLength(1);
  });

describe("makeIdleCompactor", () => {
  it.effect("sends /compact with its notice at 55 minutes, not before", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* h.compactor.onTurnEnd(thread, ended(MIN));
      yield* TestClock.adjust(IDLE_COMPACT_AFTER_MS - 1);
      expect(h.requests).toHaveLength(0);
      yield* TestClock.adjust(1);
      expect(h.requests).toHaveLength(1);
      expect(yield* h.build()).toEqual({
        text: "/compact",
        wordsFrom: [],
        notice: { kind: "idleCompact", contextTokens: 400_000, workspaceId },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("a new turn cancels the waiting compaction", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* h.compactor.onTurnEnd(thread, ended(MIN));
      yield* h.compactor.onTurnStart(threadId);
      yield* TestClock.adjust(IDLE_COMPACT_AFTER_MS);
      expect(h.requests).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  for (const hold of ["typing", "draft", "unknownWindow"] as const) {
    it.effect(`waits while the composers say ${hold}, and gives up at the deadline`, () =>
      Effect.gen(function* () {
        const h = yield* harness;
        h.state.presence = hold;
        yield* h.compactor.onTurnEnd(thread, ended(MIN));
        yield* TestClock.adjust(IDLE_COMPACT_AFTER_MS + IDLE_COMPACT_RETRY_MS);
        expect(h.requests).toHaveLength(0);
        // It passes before the deadline: sent then.
        h.state.presence = undefined;
        yield* TestClock.adjust(IDLE_COMPACT_RETRY_MS);
        expect(h.requests).toHaveLength(1);
      }).pipe(Effect.scoped),
    );
  }

  it.effect("never sends once the deadline passed while something held it", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      h.state.presence = "draft";
      yield* h.compactor.onTurnEnd(thread, ended(MIN));
      yield* TestClock.adjust(IDLE_COMPACT_LATEST_MS);
      h.state.presence = undefined;
      yield* TestClock.adjust(10 * MIN);
      expect(h.requests).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.effect("waits out an open question or a held thread like a draft", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      h.state.held = "question";
      yield* h.compactor.onTurnEnd(thread, ended(MIN));
      yield* TestClock.adjust(IDLE_COMPACT_AFTER_MS + IDLE_COMPACT_RETRY_MS);
      expect(h.requests).toHaveLength(0);
      h.state.held = undefined;
      yield* TestClock.adjust(IDLE_COMPACT_RETRY_MS);
      expect(h.requests).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("drops a worker's compaction whose monitor went, or whose wake moved early", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      h.state.scope = waitingWorker;
      yield* h.compactor.onTurnEnd(thread, ended(MIN));
      h.state.scope = { ...waitingWorker, awaits: { armed: false } };
      yield* TestClock.adjust(IDLE_COMPACT_AFTER_MS);
      expect(h.requests).toHaveLength(0);
      // Planned again, then a wake set due before the deadline: it drops at send.
      h.state.scope = waitingWorker;
      h.state.usage = usageAt(IDLE_COMPACT_AFTER_MS);
      yield* h.compactor.onTurnEnd(thread, ended(IDLE_COMPACT_AFTER_MS + MIN, "turn-2"));
      yield* TestClock.adjust(IDLE_COMPACT_AFTER_MS);
      expect(h.requests).toHaveLength(1);
      h.state.scope = { ...waitingWorker, awaits: { armed: true, nextWakeAt: 0 } };
      expect(yield* h.build()).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("drops at send when the thread isn't wholly at rest", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* due(h);
      expect(yield* h.build({ ...atRest, background: 1 })).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("drops at send when a draft appeared after it fell due", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* due(h);
      h.state.presence = "draft";
      expect(yield* h.build()).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("drops at send once its deadline passed (a limit wait held it)", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* due(h);
      yield* TestClock.adjust(IDLE_COMPACT_LATEST_MS - IDLE_COMPACT_AFTER_MS + 1);
      expect(yield* h.build()).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("drops at send when a turn started after it was planned", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* due(h);
      yield* h.compactor.onTurnStart(threadId);
      expect(yield* h.build()).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("drops at send when the user turned it off meanwhile", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* h.compactor.onTurnEnd(thread, ended(MIN));
      yield* TestClock.adjust(IDLE_COMPACT_AFTER_MS);
      h.state.scope = { ...scope, enabled: false };
      expect(yield* h.build()).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("owes the boot context after a completed compaction, and plans no second one", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* h.compactor.onTurnEnd(thread, { ...ended(MIN), idleCompaction: "completed" });
      expect(h.compacted).toEqual([threadId]);
      yield* TestClock.adjust(2 * IDLE_COMPACT_AFTER_MS);
      expect(h.requests).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.effect("doesn't owe the boot context after one that failed or said nothing", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* h.compactor.onTurnEnd(thread, { ...ended(MIN), idleCompaction: "failed" });
      yield* h.compactor.onTurnEnd(thread, { ...ended(MIN), idleCompaction: "unknown" });
      expect(h.compacted).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("after one that didn't complete, waits for the context to grow", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* h.compactor.onTurnEnd(thread, ended(MIN));
      yield* TestClock.adjust(IDLE_COMPACT_AFTER_MS);
      expect(yield* h.build()).toBeDefined();
      yield* h.compactor.onTurnEnd(thread, { ...ended(MIN, "turn-c"), idleCompaction: "unknown" });
      // The next real turn, at the same context: nothing new to compact.
      yield* h.compactor.onTurnEnd(thread, ended(MIN, "turn-4"));
      yield* TestClock.adjust(IDLE_COMPACT_AFTER_MS);
      expect(h.requests).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("before a stop, sends a waiting compaction now and counts it until its turn ends", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* h.compactor.onTurnEnd(thread, ended(MIN));
      yield* TestClock.adjust(30 * MIN);
      expect(yield* h.compactor.compactBeforeStop).toEqual({ compacting: 1 });
      yield* TestClock.adjust(0);
      expect(h.requests).toHaveLength(1);
      expect(yield* h.build()).toBeDefined();
      // Still under way: a stop waits.
      expect(yield* h.compactor.compactBeforeStop).toEqual({ compacting: 1 });
      expect(h.requests).toHaveLength(1);
      yield* h.compactor.onTurnEnd(thread, {
        ...ended(31 * MIN, "turn-c"),
        idleCompaction: "completed",
      });
      expect(yield* h.compactor.compactBeforeStop).toEqual({ compacting: 0 });
    }).pipe(Effect.scoped),
  );

  it.effect("before a stop, doesn't wait on one something holds or one dropped at send", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      h.state.held = "question";
      yield* h.compactor.onTurnEnd(thread, ended(MIN));
      yield* TestClock.adjust(30 * MIN);
      expect(yield* h.compactor.compactBeforeStop).toEqual({ compacting: 0 });
      h.state.held = undefined;
      expect(yield* h.compactor.compactBeforeStop).toEqual({ compacting: 1 });
      yield* TestClock.adjust(0);
      h.state.presence = "draft";
      expect(yield* h.build()).toBeUndefined();
      expect(yield* h.compactor.compactBeforeStop).toEqual({ compacting: 0 });
    }).pipe(Effect.scoped),
  );

  it.effect("before a stop, stops waiting on a compaction whose end went unseen", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* h.compactor.onTurnEnd(thread, ended(MIN));
      yield* TestClock.adjust(30 * MIN);
      yield* h.compactor.compactBeforeStop;
      yield* TestClock.adjust(0);
      expect(yield* h.build()).toBeDefined();
      yield* TestClock.adjust(IDLE_COMPACT_STOP_WAIT_MS);
      expect(yield* h.compactor.compactBeforeStop).toEqual({ compacting: 0 });
    }).pipe(Effect.scoped),
  );

  it.effect("before a stop, has nothing to send once a waiting one's deadline passed", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      h.state.presence = "draft";
      yield* h.compactor.onTurnEnd(thread, ended(MIN));
      yield* TestClock.adjust(IDLE_COMPACT_LATEST_MS + MIN);
      h.state.presence = undefined;
      expect(yield* h.compactor.compactBeforeStop).toEqual({ compacting: 0 });
      expect(h.requests).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "before a stop, takes back the wake of one something holds, and still sends it here",
    () =>
      Effect.gen(function* () {
        const h = yield* harness;
        h.state.held = "question";
        yield* h.compactor.onTurnEnd(thread, ended(MIN));
        yield* TestClock.adjust(30 * MIN);
        expect(yield* h.compactor.compactBeforeStop).toEqual({ compacting: 0 });
        expect(h.registered).toEqual([
          { key: idleCompactTimerKey(threadId), at: IDLE_COMPACT_AFTER_MS, ended: "taken back" },
        ]);
        // The server wasn't stopped after all, and the question closed: it goes at its time.
        h.state.held = undefined;
        yield* TestClock.adjust(IDLE_COMPACT_AFTER_MS - 30 * MIN);
        expect(h.requests).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect("tells an outside scheduler when it is due, and takes it back when a turn starts", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* h.compactor.onTurnEnd(thread, ended(MIN));
      expect(h.registered).toEqual([
        { key: idleCompactTimerKey(threadId), at: IDLE_COMPACT_AFTER_MS },
      ]);
      yield* h.compactor.onTurnStart(threadId);
      expect(h.registered[0]!.ended).toBe("taken back");
    }).pipe(Effect.scoped),
  );
});

describe("a restart, as when a stopped server is woken for a compaction", () => {
  it.effect("compacts at once when it fell due while the server was stopped, once", () =>
    Effect.gen(function* () {
      // The server stopped before the turn's compaction was due, and wakes 56 minutes in.
      yield* TestClock.adjust(56 * MIN);
      const woken = yield* harness;
      yield* woken.compactor.resume(thread);
      yield* TestClock.adjust(0);
      expect(woken.requests).toHaveLength(1);
      expect(yield* woken.build()).toMatchObject({ text: "/compact" });
      // It compacted and stopped again; the next start finds the compaction as its last turn.
      yield* TestClock.adjust(MIN);
      const again = yield* harness;
      again.state.lastTurn = {
        id: "turn-c" as TurnId,
        threadId,
        startedAt: 56 * MIN,
        endedAt: 57 * MIN,
        reason: "completed",
      };
      again.state.lastTurnMessages = [compactionMessage];
      yield* again.compactor.resume(thread);
      yield* TestClock.adjust(2 * IDLE_COMPACT_AFTER_MS);
      expect(again.requests).toHaveLength(0);
      expect(again.registered).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("waits for its time again, and tells the scheduler again, when it isn't due yet", () =>
    Effect.gen(function* () {
      yield* TestClock.adjust(20 * MIN);
      const h = yield* harness;
      yield* h.compactor.resume(thread);
      expect(h.registered).toEqual([
        { key: idleCompactTimerKey(threadId), at: IDLE_COMPACT_AFTER_MS },
      ]);
      yield* TestClock.adjust(IDLE_COMPACT_AFTER_MS - 20 * MIN - 1);
      expect(h.requests).toHaveLength(0);
      yield* TestClock.adjust(1);
      expect(h.requests).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("reads a turn's messages only for a thread it could still compact", () =>
    Effect.gen(function* () {
      const warm = yield* harness;
      yield* warm.compactor.resume(thread);
      expect(warm.state.messageReads).toBe(1);
      const unused = yield* harness;
      unused.state.usage = undefined;
      yield* unused.compactor.resume(thread);
      const other = yield* harness;
      yield* other.compactor.resume({ ...thread, model: { agent: "codex", model: "fake" } });
      yield* TestClock.adjust(IDLE_COMPACT_LATEST_MS + 1);
      const late = yield* harness;
      yield* late.compactor.resume(thread);
      expect([unused, other, late].map((each) => each.state.messageReads)).toEqual([0, 0, 0]);
    }).pipe(Effect.scoped),
  );

  it.effect("plans nothing once the deadline passed, or after a turn still running", () =>
    Effect.gen(function* () {
      yield* TestClock.adjust(IDLE_COMPACT_LATEST_MS + MIN);
      const late = yield* harness;
      yield* late.compactor.resume(thread);
      yield* TestClock.adjust(0);
      expect(late.requests).toHaveLength(0);
      expect(late.registered).toEqual([]);
      const cut = yield* harness;
      cut.state.lastTurn = { ...cut.state.lastTurn!, endedAt: undefined };
      yield* cut.compactor.resume(thread);
      expect(cut.registered).toEqual([]);
    }).pipe(Effect.scoped),
  );
});
