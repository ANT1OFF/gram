import { describe, expect, it } from "@effect/vitest";
import { AgentUnavailable, type Thread, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { ResumeOptions } from "./history-plans.ts";
import type { Runtime } from "./runtime-state.ts";
import { makeOpenAnew } from "./session-anew.ts";

const BRANCH = {
  id: "thread-1",
  model: { agent: "claude", model: "opus" },
  forkedFrom: { threadId: "source", agentSessionId: "session" },
  branchedAt: { messageId: "m", conversation: "kept", files: "point" },
} as unknown as Thread;

/** Opens a branch whose fork of its source's session failed with `error`. */
const opened = (error: AgentUnavailable) =>
  Effect.gen(function* () {
    let thread = BRANCH;
    const anew = makeOpenAnew({
      store: {
        updateThread: (_id: ThreadId, change: (now: Thread) => Thread) =>
          Effect.sync(() => (thread = change(thread))),
        hasMessages: () => Effect.succeed(true),
      } as unknown as ThreadStoreShape,
      hub: { publish: () => Effect.void },
      publishUpsert: () => Effect.void,
      resumeOptions: () => Effect.succeed({}),
      seed: () => Effect.succeed("the turns before"),
    });
    const resume: ResumeOptions = { resumeId: "session", fork: true, resumeAt: "agent-message" };
    const exit = yield* anew(
      { threadId: BRANCH.id } as Runtime,
      BRANCH,
      resume,
      () => Effect.succeed("a new session"),
      error,
    ).pipe(Effect.option);
    return { exit, thread };
  });

const failed = (message: string, reason?: AgentUnavailable["reason"]) =>
  new AgentUnavailable({ agent: "claude", message, ...(reason === undefined ? {} : { reason }) });

describe("opening a new session where the point can't be resumed", () => {
  it.effect("keeps the session after a failure that may pass", () =>
    Effect.gen(function* () {
      for (const error of [
        failed("Claude Code didn't start: no response within 30000 ms", "startup-failed"),
        failed("Codex couldn't open the thread: model gpt-x not found", "startup-failed"),
        failed("Sign in to go on"),
        failed("Not signed in", "not-logged-in"),
      ]) {
        const { exit, thread } = yield* opened(error);
        expect(exit._tag, error.message).toBe("None");
        expect(thread).toBe(BRANCH);
      }
    }),
  );

  it.effect("tells a new one the turns where the agent hasn't the session or the message", () =>
    Effect.gen(function* () {
      for (const error of [
        failed("gone", "session-not-found"),
        failed("No message found with message.uuid of: 1f2e", "startup-failed"),
        failed(
          "Codex couldn't open the thread: no rollout found for thread id x",
          "startup-failed",
        ),
        failed("Turn 12 isn't in thread 34."),
      ]) {
        const { exit, thread } = yield* opened(error);
        expect(exit, error.message).toMatchObject({
          _tag: "Some",
          value: { session: "a new session", conversationLost: "rebuilt" },
        });
        expect(thread.forkedFrom).toEqual({ threadId: "source" });
        expect(thread.branchedAt).toEqual({
          messageId: "m",
          conversation: "retold",
          files: "point",
        });
      }
    }),
  );
});
