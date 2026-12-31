import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type { ClaudeSdkShape } from "./sdk.ts";
import { harness, openSession } from "./session-harness.ts";

describe("ClaudeHost.open", () => {
  it.effect("says a resumed conversation is behind what the thread last heard from it", () =>
    Effect.gen(function* () {
      const entries: Array<{ type: string; uuid?: string }> = [];
      const transcript: NonNullable<ClaudeSdkShape["importSessionToStore"]> = async (
        sessionId,
        store,
      ) => {
        if (sessionId === "gone") throw new Error(`Session ${sessionId} not found`);
        await store.append({ projectKey: "-repo", sessionId }, entries);
      };
      const behind = (resumeId: string, lastHeard?: ReadonlyArray<string>) =>
        openSession({ resumeId, ...(lastHeard === undefined ? {} : { lastHeard }) }).pipe(
          Effect.provide(harness({ transcript }).layer),
          Effect.map((session) => session.behind),
        );
      // Nothing to read, or a record this can't be told from: never behind.
      expect(yield* behind("r1", ["a2"])).toBeUndefined();
      entries.push({ type: "user", uuid: "u1" }, { type: "assistant", uuid: "a1" });
      expect(yield* behind("gone", ["a2"])).toBeUndefined();
      expect(yield* behind("r1")).toBeUndefined();
      expect(yield* behind("r1", ["a1", "a2"])).toBeUndefined();
      expect(yield* behind("r1", ["a2", "a3"])).toBe(true);
    }),
  );
});
