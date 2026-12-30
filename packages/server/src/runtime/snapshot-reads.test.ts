import { expect, it } from "@effect/vitest";
import { QueueItemId, RequestId, ThreadId, TurnId, WaitId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { sqliteProbe } from "../perf/sqlite-probe.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { RuntimeTestLayer } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

it.effect("batches cold thread reads and only fetches queues and waits where present", () =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const project = yield* store.ensureProject({ root: "/work", name: "Example" });
    for (let i = 0; i < 50; i++) {
      yield* store.insertThread({
        id: ThreadId.make(String(i)),
        projectId: project.id,
        title: "Work",
        model: { agent: "claude", model: "synthetic" },
        userNamed: false,
        mode: "default",
        checkout: { kind: "main", path: "/work" },
        labels: [],
        pinned: false,
        parked: i % 2 === 0,
        unread: false,
        createdAt: i,
        lastActivityAt: i,
      });
    }
    const queued = ThreadId.make("4");
    const queue = [{ id: QueueItemId.make("first"), input: { text: "One" } }];
    yield* store.putQueue(queued, queue);
    yield* store.putRequest(
      ThreadId.make("5"),
      { kind: "question", id: RequestId.make("card"), questions: [] },
      1,
    );
    yield* store.updatePlan(ThreadId.make("6"), (record) => ({
      ...record,
      turnPlan: [{ content: "Run tests", status: "pending" }],
    }));
    yield* store.putWait(ThreadId.make("7"), {
      id: WaitId.make("wait"),
      kind: "draft",
      title: "Draft",
      source: "helper",
      createdAt: 1,
    });
    const turn = TurnId.make("billed");
    yield* store.startTurn(queued, turn, 1);
    yield* store.endTurn(turn, {
      endedAt: 2,
      reason: "completed",
      usage: { tokens: { inputTokens: 5, outputTokens: 1 } },
    });
    const probe = sqliteProbe();
    yield* Effect.addFinalizer(() => Effect.sync(probe.restore));
    probe.start();
    const snapshot = yield* runtimes.snapshot;
    const { calls } = probe.stop();
    expect(snapshot).toHaveLength(50);
    expect(snapshot.flatMap((s) => s.queue)).toEqual(queue);
    expect(
      calls.filter(({ sql }) =>
        /FROM (queue_items|pending_requests|thread_plans|wait_items|turns)/.test(sql),
      ),
    ).toHaveLength(6);
    for (const entry of snapshot) expect(entry).toEqual(yield* runtimes.summaryOf(entry.thread.id));
    yield* store.putQueue(queued, []);
    expect((yield* runtimes.snapshot).flatMap((s) => s.queue)).toEqual([]);
  }).pipe(Effect.provide(RuntimeTestLayer)),
);
