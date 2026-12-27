import { describe, expect, it } from "@effect/vitest";
import type { AgentFailure } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { FakeAgentControl } from "./fake-agent.ts";
import { RuntimeTestLayer, waitFor } from "./test-harness.ts";
import { MODEL_ERROR_REST_MS } from "./thread-error.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const REFUSED: AgentFailure = { kind: "modelUnavailable", retryable: false };
const UNKNOWN: AgentFailure = { kind: "unknown", retryable: false };

/** A thread whose turn failed with `failure`, its session still open and `queued` waiting. */
const failedThread = (failure: AgentFailure, queued: ReadonlyArray<string> = []) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const fake = yield* FakeAgentControl;
    const thread = yield* runtimes.create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
      input: { text: "one" },
    });
    const session = yield* waitFor(
      "the first send",
      fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
    );
    for (const text of queued) yield* runtimes.send(thread.id, { text });
    yield* session.emit({ type: "turnEnd", reason: "error", error: "No.", failure });
    yield* waitFor(
      "the failed turn",
      runtimes.status(thread.id).pipe(Effect.map((s) => s === "error")),
    );
    return { id: thread.id, session };
  });

describe("ThreadRuntimes.restSession after a failed turn", () => {
  it.effect("rests the open session when nothing waits", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { id } = yield* failedThread(UNKNOWN);
      expect(yield* runtimes.restSession(id)).toBe("rested");
      yield* waitFor("cold", runtimes.status(id).pipe(Effect.map((s) => s === "cold")));
      expect(yield* runtimes.restSession(id)).toBe("none");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("rests over what waits for a refused model, and keeps it queued", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { id } = yield* failedThread(REFUSED, ["two"]);
      expect(yield* runtimes.restSession(id)).toBe("rested");
      yield* waitFor("cold", runtimes.status(id).pipe(Effect.map((s) => s === "cold")));
      const [summary] = yield* runtimes.snapshot;
      expect(summary?.queue.map((item) => item.input.text)).toEqual(["two"]);
      expect(summary?.thread.lastError?.kind).toBe("modelUnavailable");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("leaves it open while its agent is about to report on a task that ended", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { id, session } = yield* failedThread(UNKNOWN);
      yield* session.emit({ type: "status", status: "running" });
      yield* TestClock.adjust("1 second");
      expect(yield* runtimes.restSession(id)).toBe("working");
      yield* session.emit({ type: "status", status: "idle" });
      yield* TestClock.adjust("1 second");
      expect(yield* runtimes.restSession(id)).toBe("rested");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("leaves it open over a queue after another failure, or a day later", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const unknown = yield* failedThread(UNKNOWN, ["two"]);
      expect(yield* runtimes.restSession(unknown.id)).toBe("working");
      const refused = yield* failedThread(REFUSED, ["two"]);
      yield* TestClock.adjust(MODEL_ERROR_REST_MS);
      expect(yield* runtimes.restSession(refused.id)).toBe("working");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
