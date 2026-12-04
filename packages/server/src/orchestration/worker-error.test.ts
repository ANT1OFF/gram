import { describe, expect, it } from "@effect/vitest";
import type { Thread } from "@gram/contracts";
import { threadError, UNKNOWN_FAILURE } from "../runtime/thread-error.ts";
import { wakeWorthy } from "./rules.ts";
import { workerErrorOf } from "./worker-error.ts";

const errorOf = (failure: Parameters<typeof threadError>[0], detail: string) =>
  workerErrorOf({ lastError: threadError(failure, detail, { gateway: false }, 1) } as Thread);

describe("workerErrorOf", () => {
  it("tells the orchestrator a worker its provider refused was refused, not that it broke", () => {
    const error = errorOf(
      { kind: "unknown", code: "cyberPolicy", retryable: false },
      "This content was flagged for possible cybersecurity risk.",
    );
    expect(error?.refused).toBe(true);
    const reason = wakeWorthy({ type: "workerError", worker: "Reviewer", error });
    expect(reason).not.toContain("is in error");
    expect(reason).toContain("refused again");

    expect(errorOf(UNKNOWN_FAILURE, "the agent session failed")?.refused).toBeUndefined();
  });
});
