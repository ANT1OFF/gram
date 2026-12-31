import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { harness, openSession } from "./session-harness.ts";

const check = (id: string, status: string, completedAt: number | null, active = false) =>
  Effect.gen(function* () {
    const turn = { id, status, completedAt, error: null };
    const h = harness({ stored: { user: { thr_1: { cwd: "/repo", pages: [[turn]] } } } });
    const session = yield* openSession().pipe(Effect.provide(h.layer));
    const ends: string[] = [];
    yield* session.events.pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          if (event.type === "turnEnd") ends.push(event.reason);
        }),
      ),
      Effect.forkScoped,
    );
    yield* session.send({ text: "one" });
    h.push({
      method: "turn/started",
      params: { threadId: "thr_1", turn: { id: "turn_9", status: "inProgress" } },
    } as never);
    h.push({
      method: "thread/status/changed",
      params: { threadId: "thr_1", status: { type: "idle" } },
    });
    if (active)
      h.push({
        method: "thread/status/changed",
        params: { threadId: "thr_1", status: { type: "active", activeFlags: [] } },
      });
    yield* TestClock.adjust("30 seconds");
    const before = [...ends];
    h.push({
      method: "turn/completed",
      params: { threadId: "thr_1", turn: { id: "turn_9", status: "completed" } },
    } as never);
    yield* TestClock.adjust("1 second");
    expect(ends).toHaveLength(1);
    return before;
  });

describe("Codex reports idle without the turn completion", () => {
  it.effect(
    "finishes once from the same completed turn even if the notification arrives later",
    () =>
      Effect.gen(function* () {
        expect(yield* check("turn_9", "completed", 42)).toEqual(["completed"]);
      }),
  );

  it.effect("leaves a turn open without a matching, settled completion", () =>
    Effect.gen(function* () {
      expect(yield* check("other", "completed", 42)).toEqual([]);
      expect(yield* check("turn_9", "inProgress", null)).toEqual([]);
      expect(yield* check("turn_9", "completed", null)).toEqual([]);
      expect(yield* check("turn_9", "completed", 42, true)).toEqual([]);
    }),
  );

  it.effect("asks again after a failed answer and after one that came too early", () =>
    Effect.gen(function* () {
      let answer: "fails" | "running" | "completed" = "fails";
      const stored = {
        cwd: "/repo",
        get pages() {
          if (answer === "fails") throw new Error("synthetic failure");
          return [
            [{ id: "turn_9", status: answer, completedAt: answer === "running" ? null : 42 }],
          ];
        },
      };
      const h = harness({ stored: { user: { thr_1: stored } } });
      const session = yield* openSession().pipe(Effect.provide(h.layer));
      const ends: string[] = [];
      yield* session.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (event.type === "turnEnd") ends.push(event.reason);
          }),
        ),
        Effect.forkScoped,
      );
      yield* session.send({ text: "one" });
      h.push({
        method: "turn/started",
        params: { threadId: "thr_1", turn: { id: "turn_9", status: "inProgress" } },
      } as never);
      h.push({
        method: "thread/status/changed",
        params: { threadId: "thr_1", status: { type: "idle" } },
      });
      yield* TestClock.adjust("11 seconds");
      answer = "running";
      yield* TestClock.adjust("20 seconds");
      expect(ends).toEqual([]);
      answer = "completed";
      yield* TestClock.adjust("40 seconds");
      expect(ends).toEqual(["completed"]);
      yield* TestClock.adjust("10 minutes");
      expect(ends).toHaveLength(1);
    }),
  );
});
