import { describe, expect, it } from "@effect/vitest";
import type { MessageId, ThreadId } from "@gram/contracts";
import type { FakeSession } from "./fake-agent.ts";
import * as Effect from "effect/Effect";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadWaits } from "../waits/service.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import { makeRuntimeTestLayer, TEST_CONFIG, waitFor } from "./test-harness.ts";
import { CheckoutService, TurnHooks } from "./hooks.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

// A model call the embedding host refuses over a spend cap it keeps (HTTP 402) stops the turn, and
// the thread says so in the host's words, with the host's link to raise it, never as a refused
// sign-in. The host's words are as Claude Code prints them for a 402.

const CAP_WORDS =
  "Paused at its spend cap ($25.02 of $25.00 at list price). Raise it on the Runs page.";
const CLAUDE_SAYS = `API Error: 402 ${CAP_WORDS}`;

const SPEND_CAP_URL = "https://portal.example/runs?thread=$threadId";

const layer = (spendCapUrl: string | undefined) =>
  makeRuntimeTestLayer(TurnHooks.layerNoop, CheckoutService.layerNoGit, {
    ...TEST_CONFIG,
    ...(spendCapUrl === undefined ? {} : { spendCapUrl }),
  });

const start = Effect.gen(function* () {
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
  return { thread, session };
});

const waitStatus = (threadId: ThreadId, status: string) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    return yield* waitFor(
      `status ${status}`,
      runtimes.status(threadId).pipe(Effect.map((s) => s === status)),
    );
  });

const refuse = (session: FakeSession, n: number) => {
  const reply = `refused-${n}` as MessageId;
  return session.emit(
    { type: "chunk", messageId: reply, chunk: { type: "start", messageId: reply } },
    { type: "chunk", messageId: reply, chunk: { type: "finish" } },
    {
      type: "turnEnd",
      reason: "error",
      error: CLAUDE_SAYS,
      failure: { kind: "costGuard", retryable: false, httpStatus: 402, code: "unknown" },
    },
  );
};

describe("a thread stopped by a spend cap", () => {
  it.effect("says so in the host's words, links where to raise it and waits on a person once", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const waits = yield* ThreadWaits;
      const runtimes = yield* ThreadRuntimes;
      const fake = yield* FakeAgentControl;
      const { thread, session } = yield* start;
      yield* waitStatus(thread.id, "running");
      yield* refuse(session, 1);
      yield* waitStatus(thread.id, "error");

      const failed = (yield* store.getThread(thread.id)).lastError;
      const link = SPEND_CAP_URL.replace("$threadId", thread.id);
      expect(failed).toMatchObject({
        kind: "costGuard",
        httpStatus: 402,
        retryable: false,
        action: { label: "Raise cap", url: link },
      });
      expect(failed?.text).toContain("$25.02 of $25.00");
      expect(failed?.text).not.toMatch(/sign-in|API Error/i);
      const raised = yield* waits.open(thread.id);
      expect(raised).toEqual([expect.objectContaining({ kind: "action", link })]);

      // Trying again before the cap is raised is refused the same way: still one item.
      yield* runtimes.send(thread.id, { text: "again" });
      const next = yield* waitFor(
        "the second send",
        fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length >= 1 && s)),
      );
      yield* waitStatus(thread.id, "running");
      yield* refuse(next, 2);
      yield* waitStatus(thread.id, "error");
      expect((yield* waits.open(thread.id)).map((item) => item.id)).toEqual([raised[0]!.id]);

      // Raised, the next turn goes through: the error and the item it raised are settled.
      yield* runtimes.send(thread.id, { text: "carry on" });
      const third = yield* waitFor(
        "the third send",
        fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length >= 1 && s)),
      );
      yield* waitStatus(thread.id, "running");
      yield* third.completeTurn();
      yield* waitStatus(thread.id, "idle");
      expect((yield* store.getThread(thread.id)).lastError).toBeUndefined();
      expect(yield* waits.open(thread.id)).toEqual([]);
    }).pipe(Effect.provide(layer(SPEND_CAP_URL))),
  );

  it.effect("names no link and raises no item where the deployment gives none", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const waits = yield* ThreadWaits;
      const { thread, session } = yield* start;
      yield* waitStatus(thread.id, "running");
      yield* refuse(session, 1);
      yield* waitStatus(thread.id, "error");
      const failed = (yield* store.getThread(thread.id)).lastError;
      expect(failed).toMatchObject({ kind: "costGuard", httpStatus: 402 });
      expect(failed).not.toHaveProperty("action");
      expect(yield* waits.open(thread.id)).toEqual([]);
    }).pipe(Effect.provide(layer(undefined))),
  );
});
