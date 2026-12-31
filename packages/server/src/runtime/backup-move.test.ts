// A thread whose provider stops moves to its profile's backup and goes on, against the fake agent
// and the test clock.
import { describe, expect, it } from "@effect/vitest";
import type { AgentFailure, AgentKind, MessageId, ThreadId } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { UsageLimitReadings } from "../usage/limit-readings.ts";
import { EventHub } from "../events/event-hub.ts";
import * as TestClock from "effect/testing/TestClock";
import { clonedTestDatabase } from "../persistence/test-database.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import { makeQueueItemId } from "./runtime-state.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { BACKUP_DELAY_MS } from "./limit-backup.ts";
import {
  CLAUDE_LIMIT,
  complete,
  fail,
  FIRST_BATCH,
  NOW,
  running,
  sentTo,
  sessionOf,
  settle,
  waitOf,
  waitSent,
  waitStatus,
} from "./limit-wait-fixtures.ts";
import { BACKUP_TEXT, LIMIT_CLEARED_TEXT, LIMIT_RESUME_TEXT } from "./limit-wait.ts";
import {
  ClonedRuntimeTestLayer as RuntimeTestLayer,
  makeRuntimeTestLayer,
  waitFor,
} from "./test-harness.ts";
import { RETRY_DEADLINE, ThreadRuntimes } from "./thread-runtimes.ts";

const withBackup = (
  id: ThreadId,
  fallbacks: ReadonlyArray<{ agent: AgentKind; model: string }> = [
    { agent: "codex", model: "fake-opus" },
  ],
) =>
  ThreadStore.pipe(
    Effect.flatMap((store) =>
      store.updateThread(id, (t) => ({ ...t, profile: { charter: "", fallbacks } })),
    ),
  );
const turnEnd = (error: string, failure: AgentFailure) =>
  ({ type: "turnEnd", reason: "error", error, failure }) as const;
const DOWN = turnEnd("API Error: 503 upstream unavailable", {
  kind: "network",
  httpStatus: 503,
  retryable: true,
});

const BACKGROUND = {
  type: "backgroundTasks",
  tasks: [
    {
      taskId: "b1",
      kind: "shell",
      description: "Checks",
      command: "check",
      toolCallId: "tool",
      startedAt: NOW,
    },
  ],
} as const;

const dividers = (id: ThreadId) =>
  ThreadStore.pipe(
    Effect.flatMap((store) => store.messagesWithParts(id, ["data-handoff"])),
    Effect.map((messages) =>
      messages.flatMap((message) =>
        message.parts.flatMap((part) => (part.type === "data-handoff" ? [part.data] : [])),
      ),
    ),
  );

const started = Effect.gen(function* () {
  yield* TestClock.setTime(NOW);
  const { thread, session } = yield* running();
  yield* withBackup(thread.id);
  return { id: thread.id, session };
});

const allowed = Effect.gen(function* () {
  const readings = yield* UsageLimitReadings;
  yield* readings.replaceSubscription(
    "claude",
    [
      { status: "allowed", window: "five_hour", utilization: 0.1, resetsAt: NOW + 4 * 3600000 },
      { status: "allowed", window: "seven_day", utilization: 0.1, resetsAt: NOW + 5 * 86400000 },
    ],
    yield* readings.current,
  );
  yield* settle;
});

const movedOn = (id: ThreadId) =>
  Effect.gen(function* () {
    yield* TestClock.adjust(Duration.millis(BACKUP_DELAY_MS + 1));
    yield* waitSent(id, 2);
    const thread = yield* (yield* ThreadStore).getThread(id);
    expect(thread.model).toEqual({ agent: "codex", model: "fake-opus" });
    expect(thread.limitWait).toBeUndefined();
    expect(thread.lastError).toBeUndefined();
    const [, sent] = yield* sentTo(id);
    // The new session reads the conversation first, then is told to go on.
    expect(sent).toContain("one");
    expect(sent).toContain(BACKUP_TEXT);
  });

describe("a thread with a backup", () => {
  for (const stage of ["model saved", "continuation queued", "wait cleared"])
    it.effect(`resumes once on the backup after restart (${stage})`, () =>
      Effect.gen(function* () {
        const file = yield* clonedTestDatabase;
        const layer = () =>
          makeRuntimeTestLayer(
            undefined,
            undefined,
            undefined,
            undefined,
            ThreadStore.layerSqlite(file),
          );
        const threadId = yield* Effect.gen(function* () {
          const { id } = yield* started;
          const store = yield* ThreadStore;
          const model = { agent: "codex", model: "fake-opus" } as const;
          yield* fail(id, CLAUDE_LIMIT);
          expect((yield* waitOf(id))?.backup).toBeDefined();
          yield* store.updateThread(id, ({ agentSessionId: _, ...t }) => ({ ...t, model }));
          if (stage !== "model saved")
            yield* store.putQueue(id, [
              {
                id: makeQueueItemId(),
                actor: "server",
                noticeKey: "limit-resume",
                input: { text: BACKUP_TEXT, author: "server", wordsFrom: [] },
              },
            ]);
          if (stage === "wait cleared")
            yield* store.updateThread(id, ({ limitWait: _, ...t }) => t);
          return id;
        }).pipe(Effect.provide(layer()));
        yield* Effect.gen(function* () {
          yield* (yield* ThreadRuntimes).sendQueuedAtBoot;
          yield* TestClock.adjust("3 seconds");
          yield* settle;
          const sent = yield* sentTo(threadId);
          expect(sent).toHaveLength(1);
          expect(sent[0]?.split("\n").at(-1)).toBe(BACKUP_TEXT);
          expect(sent[0]).toContain("one");
          yield* complete(threadId);
          yield* TestClock.setTime(FIRST_BATCH);
          expect(yield* sentTo(threadId)).toHaveLength(1);
          expect(yield* waitOf(threadId)).toBeUndefined();
        }).pipe(Effect.provide(layer()));
      }),
    );
  it.effect("restores history when another message carries on after the move", () =>
    Effect.gen(function* () {
      const file = yield* clonedTestDatabase;
      const layer = () =>
        makeRuntimeTestLayer(
          undefined,
          undefined,
          undefined,
          undefined,
          ThreadStore.layerSqlite(file),
        );
      const threadId = yield* Effect.gen(function* () {
        const { id } = yield* started;
        const store = yield* ThreadStore;
        yield* fail(id, CLAUDE_LIMIT);
        yield* store.updateThread(id, ({ agentSessionId: _, limitWait: __, ...t }) => ({
          ...t,
          model: { agent: "codex", model: "fake-opus" },
        }));
        yield* store.putQueue(id, [
          { id: makeQueueItemId(), actor: "server", input: { text: "new instructions" } },
        ]);
        return id;
      }).pipe(Effect.provide(layer()));
      yield* Effect.gen(function* () {
        yield* (yield* ThreadRuntimes).sendQueuedAtBoot;
        yield* waitSent(threadId, 1);
        const sent = yield* sentTo(threadId);
        expect(sent).toHaveLength(1);
        expect(sent[0]).toContain("new instructions");
        expect(sent[0]).toContain("one");
      }).pipe(Effect.provide(layer()));
    }),
  );
  it.effect("never publishes a manual choice with an automatic move still pending", () =>
    Effect.gen(function* () {
      const { id } = yield* started;
      yield* fail(id, CLAUDE_LIMIT);
      expect((yield* waitOf(id))?.backup).toBeDefined();
      const waits: unknown[] = [];
      yield* (yield* EventHub)
        .internalEvents((e) => e.type === "thread.upsert")
        .pipe(
          Stream.runForEach((e) =>
            Effect.sync(() => {
              if (
                e.type === "thread.upsert" &&
                e.thread.id === id &&
                e.thread.model.model === "fake-haiku"
              )
                waits.push(e.thread.limitWait);
            }),
          ),
          Effect.forkScoped,
        );
      yield* settle;
      yield* (yield* ThreadRuntimes).startFreshOn(id, { agent: "codex", model: "fake-haiku" });
      yield* settle;
      expect(waits.length).toBeGreaterThan(0);
      expect(waits[0]).toBeUndefined();
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
  it.effect("accepts a completed background report with only a running status", () =>
    Effect.gen(function* () {
      const { id, session } = yield* started;
      yield* session.emit(BACKGROUND);
      yield* fail(id, DOWN);
      yield* TestClock.adjust("2 seconds");
      yield* session.emit(
        { type: "backgroundTasks", tasks: [] },
        { type: "status", status: "running" },
      );
      yield* TestClock.adjust("15 seconds");
      expect((yield* waitOf(id))?.backup?.why).toBe("outage");
      yield* session.emit(
        { type: "turnEnd", reason: "completed" },
        { type: "status", status: "idle" },
      );
      yield* settle;
      yield* TestClock.adjust("30 seconds");
      expect(yield* sentTo(id)).toEqual(["one"]);
      expect(yield* waitOf(id)).toBeUndefined();
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  for (const timing of ["after completion", "during outage", "early release"])
    it.effect(`does not repeat an agent-initiated turn (${timing})`, () =>
      Effect.gen(function* () {
        const { id, session } = yield* started;
        yield* session.emit(BACKGROUND);
        yield* fail(id, timing === "during outage" ? DOWN : CLAUDE_LIMIT);
        yield* TestClock.adjust("2 seconds");
        const messageId = "task-report" as MessageId;
        yield* session.emit(
          { type: "backgroundTasks", tasks: [] },
          {
            type: "chunk",
            messageId,
            chunk: { type: "start", messageId, messageMetadata: { initiator: "agent" } },
          },
        );
        yield* waitStatus(id, "running");
        if (timing === "early release") {
          yield* allowed;
          yield* TestClock.adjust("30 seconds");
        }
        if (timing === "during outage") {
          yield* TestClock.adjust("15 seconds");
          expect((yield* waitOf(id))?.backup?.why).toBe("outage");
          expect((yield* (yield* ThreadStore).getThread(id)).lastError).toBeUndefined();
        }
        yield* session.emit(
          { type: "chunk", messageId, chunk: { type: "finish" } },
          { type: "turnEnd", reason: "completed" },
          { type: "status", status: "idle" },
        );
        yield* waitStatus(id, "idle");
        yield* TestClock.adjust("30 seconds");
        expect(yield* sentTo(id)).toEqual(["one"]);
        expect(yield* waitOf(id)).toBeUndefined();
        expect(yield* dividers(id)).toEqual([]);
      }).pipe(Effect.provide(RuntimeTestLayer)),
    );

  it.effect("starts fresh on another model of the same provider during an outage", () =>
    Effect.gen(function* () {
      const { id, session } = yield* started;
      yield* session.emit(BACKGROUND);
      yield* fail(id, DOWN);
      yield* TestClock.adjust("2 seconds");
      yield* session.emit({ type: "backgroundTasks", tasks: [] });
      yield* settle;
      expect((yield* waitOf(id))?.backup?.why).toBe("outage");
      const chosen = { agent: "claude", model: "fake-haiku" } as const;
      yield* (yield* ThreadRuntimes).startFreshOn(id, chosen);
      yield* waitSent(id, 2);
      const thread = yield* (yield* ThreadStore).getThread(id);
      expect(thread.model).toEqual(chosen);
      expect(thread.limitWait).toBeUndefined();
      expect(yield* sessionOf(id)).not.toBe(session);
      const [, sent] = yield* sentTo(id);
      expect(sent).toContain("one");
      expect(sent).toContain(LIMIT_RESUME_TEXT);
      yield* complete(id);
      yield* TestClock.adjust("30 seconds");
      expect(yield* sentTo(id)).toHaveLength(2);
      expect((yield* dividers(id)).map((divider) => divider.model)).toEqual(["fake-haiku"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("keeps the pick going when the automatic move comes due while its session opens", () =>
    Effect.gen(function* () {
      const fake = yield* FakeAgentControl;
      yield* fake.setCloseDelay("3 seconds");
      const { id, session } = yield* started;
      yield* fake.setCloseDelay(undefined);
      yield* session.emit(BACKGROUND);
      yield* fail(id, DOWN);
      yield* TestClock.setTime(NOW + BACKUP_DELAY_MS + 5 * 60_000 - 1000);
      yield* session.emit({ type: "backgroundTasks", tasks: [] });
      yield* settle;
      const chosen = { agent: "claude", model: "fake-haiku" } as const;
      const picking = yield* (yield* ThreadRuntimes)
        .startFreshOn(id, chosen)
        .pipe(Effect.forkScoped);
      yield* waitStatus(id, "starting");
      yield* TestClock.adjust("2 seconds");
      yield* settle;
      expect((yield* waitOf(id))?.backup?.why).toBe("outage");
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(picking);
      yield* waitSent(id, 2);
      yield* complete(id);
      yield* TestClock.adjust("30 seconds");
      const thread = yield* (yield* ThreadStore).getThread(id);
      expect(thread.model).toEqual(chosen);
      expect(thread.lastError).toBeUndefined();
      expect(yield* sentTo(id)).toHaveLength(2);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  for (const method of ["setModel", "startFreshOn"] as const)
    it.effect(`keeps a manual same-provider choice through ${method}`, () =>
      Effect.gen(function* () {
        const { id, session } = yield* started;
        yield* session.emit(BACKGROUND);
        yield* fail(id, CLAUDE_LIMIT);
        yield* TestClock.adjust("2 seconds");
        yield* session.emit({ type: "backgroundTasks", tasks: [] });
        yield* settle;
        const chosen = { agent: "claude", model: "fake-haiku" } as const;
        yield* (yield* ThreadRuntimes)[method](id, chosen);
        yield* TestClock.adjust("30 seconds");
        expect((yield* (yield* ThreadStore).getThread(id)).model).toEqual(chosen);
        expect(yield* waitOf(id)).toMatchObject({ kind: "limit" });
        expect((yield* waitOf(id))?.backup).toBeUndefined();
        yield* TestClock.setTime(FIRST_BATCH);
        yield* waitSent(id, 2);
        expect((yield* sentTo(id))[1]).toContain(LIMIT_RESUME_TEXT);
      }).pipe(Effect.provide(RuntimeTestLayer)),
    );

  it.effect("releases a pending backup on fresh allowed readings", () =>
    Effect.gen(function* () {
      const { id, session } = yield* started;
      yield* session.emit(BACKGROUND);
      yield* fail(id, CLAUDE_LIMIT);
      yield* TestClock.adjust("2 minutes");
      yield* allowed;
      yield* TestClock.adjust("30 seconds");
      expect(yield* sentTo(id)).toEqual(["one", LIMIT_CLEARED_TEXT]);
      expect(yield* waitOf(id)).toBeUndefined();
      expect(yield* sessionOf(id)).toBe(session);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("retries an outage backup after an open subagent finishes", () =>
    Effect.gen(function* () {
      const { id, session } = yield* started;
      const messageId = "child" as MessageId;
      yield* session.emit({
        type: "chunk",
        messageId,
        chunk: { type: "start", messageId, messageMetadata: { parentToolUseId: "bg" } },
      });
      yield* fail(id, DOWN);
      yield* TestClock.adjust("2 seconds");
      expect((yield* waitOf(id))?.backup?.why).toBe("outage");
      yield* session.emit({ type: "chunk", messageId, chunk: { type: "finish" } });
      yield* settle;
      yield* TestClock.adjust("1 minute");
      yield* movedOn(id);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
  it.effect("ends the outage wait after five minutes without stopping a running task", () =>
    Effect.gen(function* () {
      const { id, session } = yield* started;
      yield* session.emit(BACKGROUND);
      yield* fail(id, DOWN);
      yield* TestClock.adjust("4 minutes");
      expect((yield* waitOf(id))?.backup?.why).toBe("outage");
      yield* TestClock.adjust("2 minutes");
      yield* waitStatus(id, "error");
      expect(yield* waitOf(id)).toBeUndefined();
      expect(yield* sessionOf(id)).toBe(session);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
  it.effect("resumes on the original provider if the limit resets during background work", () =>
    Effect.gen(function* () {
      const { id, session } = yield* started;
      yield* session.emit(BACKGROUND);
      yield* fail(id, { ...CLAUDE_LIMIT, error: "Usage limit reached. Resets in 11 minutes." });
      expect((yield* waitOf(id))?.backup?.why).toBe("limit");
      yield* TestClock.adjust("12 minutes");
      yield* waitSent(id, 2);
      expect(yield* sentTo(id)).toEqual(["one", LIMIT_RESUME_TEXT]);
      expect(yield* sessionOf(id)).toBe(session);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
  it.effect("waits without stopping background work", () =>
    Effect.gen(function* () {
      const { id, session } = yield* started;
      yield* session.emit(BACKGROUND);
      yield* fail(id, CLAUDE_LIMIT);
      yield* TestClock.adjust("2 seconds");
      yield* settle;
      expect((yield* (yield* ThreadStore).getThread(id)).model.agent).toBe("claude");
      expect(yield* waitOf(id)).toMatchObject({ kind: "limit" });
      expect(yield* sessionOf(id)).toBe(session);
      yield* session.emit({ type: "backgroundTasks", tasks: [] });
      yield* settle;
      yield* TestClock.adjust("30 minutes");
      expect((yield* (yield* ThreadStore).getThread(id)).model.agent).toBe("codex");
      yield* movedOn(id);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
  it.effect("moves off a provider that is down, with the conversation, and never fails", () =>
    Effect.gen(function* () {
      const { id } = yield* started;
      yield* fail(id, DOWN);
      expect(yield* waitOf(id)).toMatchObject({
        backup: { agent: "codex", model: "fake-opus", why: "outage" },
      });
      expect((yield* (yield* ThreadStore).getThread(id)).lastError).toBeUndefined();
      yield* movedOn(id);
      expect(yield* dividers(id)).toMatchObject([
        { previousAgent: "claude", agent: "codex", model: "fake-opus", backup: "outage" },
      ]);
      yield* complete(id);
      yield* waitStatus(id, "idle");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("moves off a usage limit rather than wait hours for its reset", () =>
    Effect.gen(function* () {
      const { id } = yield* started;
      yield* fail(id, CLAUDE_LIMIT);
      yield* movedOn(id);
      expect(yield* dividers(id)).toMatchObject([{ backup: "limit" }]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("moves once the agent has retried an unreachable provider to its deadline", () =>
    Effect.gen(function* () {
      const { id, session } = yield* started;
      yield* session.emit({ type: "status", status: "retrying", detail: "Reconnecting... 1/5" });
      yield* TestClock.adjust(Duration.sum(RETRY_DEADLINE, Duration.seconds(1)));
      yield* waitFor(
        "the interrupt",
        Effect.sync(() => session.interrupts === 1),
      );
      yield* settle;
      yield* movedOn(id);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("fails as before once the backup's provider is down too", () =>
    Effect.gen(function* () {
      const { id } = yield* started;
      yield* fail(id, DOWN);
      yield* movedOn(id);
      yield* fail(id, DOWN);
      expect(yield* waitOf(id)).toBeUndefined();
      expect((yield* (yield* ThreadStore).getThread(id)).lastError).toMatchObject({
        kind: "network",
      });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("leaves a safety refusal and a spend cap to a person", () =>
    Effect.gen(function* () {
      for (const failure of [
        { kind: "unknown", code: "cyberPolicy", retryable: false },
        { kind: "costGuard", httpStatus: 402, retryable: false },
      ] as const) {
        const { id } = yield* started;
        yield* fail(id, turnEnd("refused", failure));
        expect((yield* (yield* ThreadStore).getThread(id)).lastError).toMatchObject(failure);
        yield* TestClock.adjust("1 hour");
        expect(yield* sentTo(id)).toHaveLength(1);
      }
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("waits the limit out where the backup lists no such model", () =>
    Effect.gen(function* () {
      const { id } = yield* started;
      yield* withBackup(id, [{ agent: "codex", model: "gone" }]);
      yield* fail(id, CLAUDE_LIMIT);
      yield* TestClock.adjust(Duration.millis(BACKUP_DELAY_MS + 1));
      yield* waitFor("the wait", waitOf(id).pipe(Effect.map((w) => w?.backup === undefined)));
      expect(yield* waitOf(id)).toMatchObject({ kind: "limit" });
      yield* settle;
      yield* TestClock.setTime(FIRST_BATCH);
      yield* waitSent(id, 2);
      expect(yield* sentTo(id)).toEqual(["one", LIMIT_RESUME_TEXT]);
      expect((yield* sessionOf(id)).options.model?.agent ?? "claude").toBe("claude");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("fails where an outage's backup can't open", () =>
    Effect.gen(function* () {
      const { id } = yield* started;
      yield* withBackup(id, [{ agent: "codex", model: "gone" }]);
      yield* fail(id, DOWN);
      yield* TestClock.adjust(Duration.millis(BACKUP_DELAY_MS + 1));
      yield* waitStatus(id, "error");
      expect(yield* waitOf(id)).toBeUndefined();
      expect(yield* sentTo(id)).toHaveLength(1);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("ends the old provider's wait when a person moves the thread themselves", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { thread } = yield* running();
      yield* fail(thread.id, CLAUDE_LIMIT);
      expect(yield* waitOf(thread.id)).toBeDefined();
      yield* (yield* ThreadRuntimes).startFreshOn(thread.id, {
        agent: "codex",
        model: "fake-opus",
      });
      expect(yield* waitOf(thread.id)).toBeUndefined();
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
