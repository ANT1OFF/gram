import { describe, it, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import type { ThreadId } from "@gram/contracts";
import { UsageLimitReadings } from "../usage/limit-readings.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";
import { ClonedRuntimeTestLayer as RuntimeTestLayer } from "./test-harness.ts";
import {
  antigravityWorker,
  complete,
  fail,
  NOW,
  sentTo,
  sessionOf,
  settle,
  waitOf,
  waitSent,
} from "./limit-wait-fixtures.ts";
import { LIMIT_CLEARED_TEXT, LIMIT_RESUME_BATCH_GAP_MS } from "./limit-wait.ts";

const gemini = "gemini-4-neon";
const opus = "claude-opus-5-5";
const origin = { threadId: "orch" as ThreadId, title: "Orchestrator", depth: 1 };
const refuse = (id: ThreadId) =>
  fail(id, {
    type: "turnEnd",
    reason: "error",
    error: "Individual quota reached. Resets in 41m58s.",
    failure: { kind: "rateLimit", retryable: false },
  });
const weekly = NOW + 6 * 86400000;
const poll = (quota: string, reset = weekly) =>
  Effect.gen(function* () {
    const readings = yield* UsageLimitReadings;
    yield* readings.replaceSubscription(
      "antigravity",
      [
        {
          window: "seven_day",
          scope: "models",
          quota,
          status: "rejected",
          utilization: 1,
          resetsAt: reset,
        },
      ],
      yield* readings.current,
    );
    yield* settle;
  });
describe("Antigravity pool changes", () => {
  for (const model of [opus, "default"])
    it.effect(`holds ${model} on the Claude/GPT pool for the exact third-party countdown`, () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const worker = yield* antigravityWorker(model);
        yield* waitSent(worker.id, 1);
        yield* fail(worker.id, {
          type: "turnEnd",
          reason: "error",
          error:
            "⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 4h29m18s.",
          failure: { kind: "rateLimit", retryable: false },
        });
        const reset = NOW + ((4 * 60 + 29) * 60 + 18) * 1000;
        expect(yield* waitOf(worker.id)).toMatchObject({
          kind: "limit",
          account: expect.stringContaining("/3p/"),
          resetsAt: reset,
        });
        const other = yield* antigravityWorker(gemini);
        yield* waitSent(other.id, 1);
        yield* complete(other.id);
        yield* TestClock.setTime(reset);
        expect(yield* sentTo(worker.id)).toEqual(["work"]);
        yield* TestClock.adjust("31 seconds");
        yield* waitSent(worker.id, 2);
        expect(yield* waitOf(worker.id)).toBeUndefined();
      }).pipe(Effect.provide(RuntimeTestLayer)),
    );
  for (const source of ["setModel", "agent"])
    it.effect(`charges the current pool after a change from ${source}`, () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const runtimes = yield* ThreadRuntimes;
        const a = yield* antigravityWorker(gemini);
        const b = yield* antigravityWorker(gemini);
        for (const worker of [a, b]) {
          yield* waitSent(worker.id, 1);
          yield* complete(worker.id);
        }
        if (source === "setModel")
          yield* runtimes.setModel(a.id, { agent: "antigravity", model: opus });
        else {
          yield* (yield* sessionOf(a.id)).emit({ type: "model", model: opus });
          yield* settle;
        }
        yield* runtimes.send(a.id, { text: "other work", origin });
        yield* waitSent(a.id, 2);
        yield* refuse(a.id);
        expect((yield* waitOf(a.id))?.account).toContain("/3p/");
        yield* runtimes.send(b.id, { text: "continue", origin });
        yield* waitSent(b.id, 2);
        expect(yield* waitOf(b.id)).toBeUndefined();
      }).pipe(Effect.provide(RuntimeTestLayer)),
    );
  for (const blocked of [false, true])
    it.effect(
      `rechecks a switched wait when the destination is ${blocked ? "held" : "available"}`,
      () =>
        Effect.gen(function* () {
          yield* TestClock.setTime(NOW);
          const runtimes = yield* ThreadRuntimes;
          const { id } = yield* antigravityWorker(gemini);
          yield* waitSent(id, 1);
          yield* refuse(id);
          yield* runtimes.send(id, { text: "follow up", origin });
          yield* poll(blocked ? "3p" : "gemini");
          yield* runtimes.setModel(id, { agent: "antigravity", model: opus });
          yield* settle;
          if (blocked) {
            expect(yield* waitOf(id)).toMatchObject({
              account: expect.stringContaining("/3p/"),
              resetsAt: weekly,
            });
            yield* TestClock.adjust("1 hour");
            expect(yield* sentTo(id)).toEqual(["work"]);
          } else {
            yield* TestClock.adjust("31 seconds");
            expect(yield* sentTo(id)).toEqual(["work", LIMIT_CLEARED_TEXT]);
            yield* complete(id);
            yield* waitSent(id, 3);
            yield* complete(id);
            yield* TestClock.adjust("1 hour");
            expect(yield* waitOf(id)).toBeUndefined();
            expect(yield* sentTo(id)).toHaveLength(3);
          }
        }).pipe(Effect.provide(RuntimeTestLayer)),
    );
  it.effect("keeps the original refusal after moving its sole waiter", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const runtimes = yield* ThreadRuntimes;
      const a = yield* antigravityWorker(gemini);
      const b = yield* antigravityWorker(gemini);
      yield* waitSent(a.id, 1);
      yield* waitSent(b.id, 1);
      yield* complete(b.id);
      yield* refuse(a.id);
      yield* runtimes.setModel(a.id, { agent: "antigravity", model: opus });
      yield* TestClock.adjust("31 seconds");
      yield* runtimes.send(b.id, { text: "follow up", origin });
      expect(yield* waitOf(b.id)).toMatchObject({ resetsAt: NOW + 2518000 });
      expect(yield* sentTo(b.id)).toEqual(["work"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("a shorter reading does not override the six day refusal", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const runtimes = yield* ThreadRuntimes;
      const a = yield* antigravityWorker(gemini);
      const b = yield* antigravityWorker(opus);
      yield* waitSent(a.id, 1);
      yield* waitSent(b.id, 1);
      yield* refuse(a.id);
      yield* fail(b.id, {
        type: "turnEnd",
        reason: "error",
        error: "Weekly quota reached. Resets in 6d.",
        failure: { kind: "rateLimit", retryable: false },
      });
      yield* poll("3p", NOW + 3600000);
      yield* runtimes.setModel(a.id, { agent: "antigravity", model: opus });
      expect(yield* waitOf(a.id)).toMatchObject({ resetsAt: weekly });
      yield* TestClock.adjust("2 hours");
      expect(yield* sentTo(a.id)).toEqual(["work"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  for (const switched of [true, false])
    it.effect(`rechecks a 429 backoff against a rejected pool (switch ${switched})`, () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const runtimes = yield* ThreadRuntimes;
        const { id } = yield* antigravityWorker(switched ? gemini : opus);
        yield* waitSent(id, 1);
        yield* fail(id, {
          type: "turnEnd",
          reason: "error",
          error: "HTTP 429",
          failure: { kind: "rateLimit", retryable: true },
        });
        expect(yield* waitOf(id)).toMatchObject({ kind: "backoff" });
        yield* poll("3p");
        if (switched) yield* runtimes.setModel(id, { agent: "antigravity", model: opus });
        yield* TestClock.adjust("1 minute");
        expect(yield* waitOf(id)).toMatchObject({
          kind: "limit",
          resetsAt: weekly,
          account: expect.stringContaining("/3p/"),
        });
        expect(yield* sentTo(id)).toEqual(["work"]);
      }).pipe(Effect.provide(RuntimeTestLayer)),
    );

  it.effect("a mid-prompt selection never clears another pool on success", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      yield* poll("gemini");
      yield* TestClock.adjust("1 second");
      const runtimes = yield* ThreadRuntimes;
      const { id } = yield* antigravityWorker(opus);
      yield* waitSent(id, 1);
      yield* runtimes.setModel(id, { agent: "antigravity", model: gemini });
      yield* complete(id);
      expect(yield* (yield* UsageLimitReadings).current).toMatchObject([
        { quota: "gemini", status: "rejected" },
      ]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("stays staggered after a weekly extension", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const ids: ThreadId[] = [];
      for (let i = 0; i < 4; i++) {
        const { id } = yield* antigravityWorker(gemini);
        yield* waitSent(id, 1);
        ids.push(id);
      }
      for (const id of ids) yield* refuse(id);
      yield* poll("gemini");
      yield* TestClock.adjust("1 hour");
      const times: number[] = [];
      for (const id of ids) {
        const wait = yield* waitOf(id);
        expect(wait?.resetsAt).toBe(weekly);
        times.push(wait!.resumeAt);
      }
      expect(new Set(times).size).toBe(4);
      expect(Math.max(...times)).toBeGreaterThan(weekly + LIMIT_RESUME_BATCH_GAP_MS);
      const last = ids[times.indexOf(Math.max(...times))]!;
      const first = ids[times.indexOf(Math.min(...times))]!;
      yield* TestClock.setTime(weekly + 31000);
      yield* waitSent(first, 2);
      yield* complete(first);
      yield* TestClock.setTime(weekly + 43000);
      expect(yield* sentTo(last)).toEqual(["work"]);
      yield* TestClock.setTime(weekly + 76000);
      yield* waitSent(last, 2);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
