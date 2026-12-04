// A limit hold re-checked when it may no longer apply: a turn on a login Gram can't tell apart,
// a person's resume refused again, and a joined machine's replaced login.
import { describe, expect, it } from "@effect/vitest";
import type { AgentEvent, ThreadId, HostId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import {
  LIMIT_RESUME_BATCH_GAP_MS,
  LIMIT_RESUME_JITTER_MS,
  LIMIT_RETRY_TEXT,
} from "./limit-wait.ts";
import { RuntimeTestLayer, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

import {
  NOW,
  RESET,
  CLAUDE_LIMIT,
  BARE_429,
  settle,
  sessionOf,
  sentTo,
  waitSent,
  running,
  fail,
  complete,
  waitOf,
  loginLayer,
  EARLY_FIRST_BATCH,
} from "./limit-wait-fixtures.ts";

/** Claude's refusal again, naming a later reset: 14:00 in Oslo, 12:00Z. */
const LATER_RESET = Date.parse("2026-10-15T12:00:00Z");
const LATER_LIMIT: AgentEvent = {
  ...CLAUDE_LIMIT,
  error: "You've hit your session limit · resets 2pm (Europe/Oslo)",
};

describe("a hold that may no longer apply", () => {
  it.effect(
    "tries a hold on an unread login once when a turn elsewhere goes through, then holds to the new reset",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const runtimes = yield* ThreadRuntimes;
        const { thread: held, session: old } = yield* running();
        yield* fail(held.id, CLAUDE_LIMIT);
        const original = (yield* waitOf(held.id))!;
        // Each unread login is a key of its own, so a new worker isn't held by it.
        yield* TestClock.adjust("1 minute");
        const { thread: other } = yield* running();
        expect(yield* waitOf(other.id)).toBeUndefined();
        yield* complete(other.id);
        yield* settle;
        expect(yield* waitOf(held.id)).toMatchObject({ cleared: expect.any(Number) });
        yield* TestClock.adjust(EARLY_FIRST_BATCH);
        yield* waitSent(held.id, 2);
        // It tries in a fresh process, which reads the login as it is now.
        expect(yield* sessionOf(held.id)).not.toBe(old);
        expect(yield* sentTo(held.id)).toEqual(["one", LIMIT_RETRY_TEXT]);
        const triedAt = yield* Clock.currentTimeMillis;
        yield* fail(held.id, LATER_LIMIT);
        expect(yield* waitOf(held.id)).toMatchObject({
          kind: "limit",
          account: original.account,
          since: original.since,
          resetsAt: LATER_RESET,
          refused: triedAt,
        });
        // Another turn that goes through says nothing new: one try per hold, never a loop.
        yield* TestClock.adjust("5 minutes");
        yield* runtimes.send(other.id, { text: "more" });
        yield* waitSent(other.id, 2);
        yield* complete(other.id);
        yield* settle;
        yield* TestClock.adjust("30 minutes");
        yield* settle;
        expect((yield* waitOf(held.id))!.cleared).toBeUndefined();
        expect(yield* sentTo(held.id)).toEqual(["one", LIMIT_RETRY_TEXT]);
      }).pipe(Effect.provide(loginLayer(() => undefined))),
  );

  it.effect("holds a user's resume refused again to the reset, without backing off", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const runtimes = yield* ThreadRuntimes;
      const { thread } = yield* running();
      yield* fail(thread.id, CLAUDE_LIMIT);
      yield* TestClock.adjust("10 minutes");
      yield* runtimes.resumeLimitWait(thread.id);
      yield* waitSent(thread.id, 2);
      expect(yield* sentTo(thread.id)).toEqual(["one", LIMIT_RETRY_TEXT]);
      const triedAt = yield* Clock.currentTimeMillis;
      // The same "resets 12:50pm" again, before 12:50: the limit still holds, to that reset.
      yield* fail(thread.id, CLAUDE_LIMIT);
      expect(yield* waitOf(thread.id)).toMatchObject({
        kind: "limit",
        resetsAt: RESET,
        since: NOW,
        refused: triedAt,
      });
      yield* TestClock.adjust("30 minutes");
      yield* settle;
      expect(yield* sentTo(thread.id)).toHaveLength(2);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect(
    "a joined machine's replaced login lets its held threads try once, in order, and leaves others",
    () => {
      const machine = "joined-token" as HostId;
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const runtimes = yield* ThreadRuntimes;
        const workers: Array<ThreadId> = [];
        for (let i = 0; i < 4; i++) {
          workers.push((yield* running(undefined, machine)).thread.id);
          yield* TestClock.adjust("1 second");
        }
        const orchestrator = (yield* running("orchestrator", machine)).thread.id;
        for (const id of [...workers, orchestrator]) yield* fail(id, CLAUDE_LIMIT);
        const { thread: here } = yield* running();
        yield* fail(here.id, CLAUDE_LIMIT);
        const hereBefore = yield* waitOf(here.id);
        const { thread: busy, session: busySession } = yield* running(undefined, machine);
        yield* TestClock.adjust("1 minute");

        yield* runtimes.credentialsChanged(machine, "claude");
        yield* settle;
        expect(yield* waitOf(here.id)).toEqual(hereBefore);
        const at = new Map<ThreadId, number>();
        for (const id of [...workers, orchestrator]) {
          const wait = (yield* waitOf(id))!;
          expect(wait.cleared).toEqual(expect.any(Number));
          at.set(id, wait.resumeAt);
        }
        const times = workers.map((id) => at.get(id)!);
        // The orchestrator first, then the workers longest waiting first, three to a batch.
        expect(at.get(orchestrator)!).toBeLessThan(Math.min(...times));
        expect(times[3]! - Math.max(...times.slice(0, 3))).toBeGreaterThan(
          LIMIT_RESUME_BATCH_GAP_MS - LIMIT_RESUME_JITTER_MS,
        );
        // A session mid-turn there reopens at its turn's end, on the new login.
        yield* complete(busy.id);
        yield* settle;
        yield* waitFor(
          "the busy thread's fresh session",
          sessionOf(busy.id).pipe(Effect.map((s) => s !== busySession)),
        );
        yield* TestClock.adjust(2 * LIMIT_RESUME_BATCH_GAP_MS + LIMIT_RESUME_JITTER_MS + 1);
        for (const id of [...workers, orchestrator]) yield* waitSent(id, 2);
        expect(yield* sentTo(orchestrator)).toEqual(["one", LIMIT_RETRY_TEXT]);
        expect(yield* sentTo(here.id)).toEqual(["one"]);
      }).pipe(Effect.provide(loginLayer(() => undefined, Effect.succeed(undefined), machine)));
    },
  );

  it.effect(
    "backs off a bare 429 met by a try before the reset, rather than holding for days",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const runtimes = yield* ThreadRuntimes;
        const { thread } = yield* running();
        yield* fail(thread.id, CLAUDE_LIMIT);
        yield* runtimes.resumeLimitWait(thread.id);
        yield* waitSent(thread.id, 2);
        yield* fail(thread.id, {
          type: "turnEnd",
          reason: "error",
          error: "API Error: 429",
          failure: BARE_429,
        });
        expect(yield* waitOf(thread.id)).toMatchObject({ kind: "backoff", attempt: 1 });
      }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("keeps the try on evidence for a hold whose Resume was refused before", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const runtimes = yield* ThreadRuntimes;
      const { thread: held } = yield* running();
      yield* fail(held.id, CLAUDE_LIMIT);
      yield* runtimes.resumeLimitWait(held.id);
      yield* waitSent(held.id, 2);
      yield* fail(held.id, CLAUDE_LIMIT);
      expect(yield* waitOf(held.id)).toMatchObject({ refused: expect.any(Number) });
      // The login is swapped after that refusal: a turn on an unread login now still tries it.
      yield* TestClock.adjust("1 minute");
      const { thread: other } = yield* running();
      yield* complete(other.id);
      yield* settle;
      expect(yield* waitOf(held.id)).toMatchObject({ cleared: expect.any(Number) });
      yield* TestClock.adjust(EARLY_FIRST_BATCH);
      yield* waitSent(held.id, 3);
    }).pipe(Effect.provide(loginLayer(() => undefined))),
  );

  it.effect(
    "holds a message typed into a held thread to the reset when refused, without backing off",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const runtimes = yield* ThreadRuntimes;
        const { thread } = yield* running();
        yield* fail(thread.id, CLAUDE_LIMIT);
        yield* runtimes.send(thread.id, { text: "go on" });
        yield* waitSent(thread.id, 2);
        yield* fail(thread.id, CLAUDE_LIMIT);
        expect(yield* waitOf(thread.id)).toMatchObject({
          kind: "limit",
          resetsAt: RESET,
          refused: expect.any(Number),
        });
      }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("staggers an orchestrator's resumes of many held workers as a reset's resume", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const runtimes = yield* ThreadRuntimes;
      const workers: Array<ThreadId> = [];
      for (let i = 0; i < 4; i++) workers.push((yield* running()).thread.id);
      for (const id of workers) yield* fail(id, CLAUDE_LIMIT);
      const now = yield* Clock.currentTimeMillis;
      const at: Array<number | undefined> = [];
      for (const id of workers) at.push(yield* runtimes.tryLimitWait(id));
      // Three at once, the fourth a batch later; asking again doesn't move one already going.
      expect(at).toEqual([now, now, now, now + LIMIT_RESUME_BATCH_GAP_MS]);
      expect(yield* runtimes.tryLimitWait(workers[3]!)).toBe(now + LIMIT_RESUME_BATCH_GAP_MS);
      yield* settle;
      for (const id of workers.slice(0, 3)) yield* waitSent(id, 2);
      expect(yield* sentTo(workers[3]!)).toEqual(["one"]);
      yield* TestClock.adjust(LIMIT_RESUME_BATCH_GAP_MS);
      yield* waitSent(workers[3]!, 2);
      expect(yield* sentTo(workers[3]!)).toEqual(["one", LIMIT_RETRY_TEXT]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
