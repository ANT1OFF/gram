import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { harness, openSession } from "./session-harness.ts";

describe("CodexSession after a provider refusal", () => {
  it.effect(
    "ends a turn the provider's safety policy refused, sends nothing again by itself, and takes the next message",
    () =>
      Effect.gen(function* () {
        const h = harness();
        const session = yield* openSession().pipe(Effect.provide(h.layer));
        yield* session.send({ text: "review the token masking" });
        const turn = {
          id: "turn_9",
          items: [],
          itemsView: "notLoaded",
          startedAt: 1,
          completedAt: null,
          durationMs: null,
        } as const;
        const error = {
          message: "This content was flagged for possible cybersecurity risk.",
          codexErrorInfo: "cyberPolicy",
          additionalDetails: null,
        } as const;
        h.push({
          method: "turn/started",
          params: { threadId: "thr_1", turn: { ...turn, status: "inProgress", error: null } },
        } as never);
        h.push({
          method: "error",
          params: { error, willRetry: false, threadId: "thr_1", turnId: "turn_9" },
        } as never);
        h.push({
          method: "turn/completed",
          params: { threadId: "thr_1", turn: { ...turn, status: "failed", error } },
        } as never);
        const ended = yield* session.events.pipe(
          Stream.takeUntil((event) => event.type === "turnEnd"),
          Stream.runCollect,
        );
        expect(ended.at(-1)).toMatchObject({
          type: "turnEnd",
          reason: "error",
          failure: { kind: "unknown", code: "cyberPolicy", retryable: false },
        });
        const starts = () => h.calls.filter(([method]) => method === "turn/start");
        expect(starts()).toHaveLength(1);
        yield* session.send({ text: "hand back what you have" });
        expect(starts()).toHaveLength(2);
        expect(starts()[1]?.[1]).toMatchObject({ threadId: "thr_1" });
      }),
  );
});
