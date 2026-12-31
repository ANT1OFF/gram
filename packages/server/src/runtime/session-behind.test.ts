import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import { ClonedRuntimeTestLayer as RuntimeTestLayer, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const waitStatus = (threadId: ThreadId, status: string) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    return yield* waitFor(
      `status ${status}`,
      runtimes.status(threadId).pipe(Effect.map((s) => s === status)),
    );
  });

describe("ThreadRuntimes", () => {
  it.effect("gives a session that came back older than its thread the turns it is missing", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const store = yield* ThreadStore;
      const fake = yield* FakeAgentControl;
      const thread = yield* runtimes.create({
        projectRoot: "/work/repo",
        checkout: { kind: "main", path: "/work/repo" },
        input: { text: "remember the word heron" },
      });
      const session = yield* waitFor(
        "the first send",
        fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
      );
      yield* session.completeTurn("noted: heron");
      yield* waitStatus(thread.id, "idle");
      const rest = Effect.andThen(TestClock.adjust("15 minutes"), waitStatus(thread.id, "cold"));
      const next = (text: string, count: number) =>
        runtimes.send(thread.id, { text }).pipe(
          Effect.andThen(
            waitFor(
              "the resumed session's send",
              Effect.sync(() => {
                const opened = fake.sessions[count - 1];
                return opened?.sent.length === 1 && opened;
              }),
            ),
          ),
        );
      yield* rest;

      // The machine kept its disk: the session has it all, and is given nothing.
      const kept = yield* next("which word?", 2);
      expect(kept.options.resumeId).toBe(session.agentSessionId);
      expect(kept.sent[0]!.text).toBe("which word?");
      yield* kept.completeTurn("it was heron");
      yield* waitStatus(thread.id, "idle");
      yield* rest;

      // A machine brought back from an earlier save: the session resumes without its last turn.
      const said = (yield* store.lastMessages(thread.id, 4)).findLast(
        (message) => message.role === "assistant",
      );
      for (const id of said!.metadata!.agentMessageIds!) yield* fake.forgetSaid(id);
      const behind = yield* next("and now?", 3);
      expect(behind.options.resumeId).toBe(session.agentSessionId);
      const read = behind.sent[0]!.text;
      expect(read).toContain("missing the thread's latest turns");
      expect(read).toMatch(/<gram-handoff [^>]*>[\s\S]*it was heron[\s\S]*<\/gram-handoff>/);
      expect(read.endsWith("\nand now?")).toBe(true);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
