import { describe, expect, it } from "@effect/vitest";
import type { Thread, ThreadId } from "@gram/contracts";
import type { SinkBatch, SinkEvent } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { endpoint, eventually } from "./acceptance-harness.ts";
import { makeEventSink } from "./event-sink.ts";
import { openOutbox } from "./outbox.ts";

const upsert = (id: string, title: string) => ({
  type: "thread.upsert",
  at: 1,
  threadId: id,
  data: { id, title },
});
const usage = { type: "usage", at: 1, threadId: "gone", data: { inputTokens: 5, outputTokens: 1 } };

describe("a deleted thread in the event outbox", () => {
  it("keeps no word of it, with every other thread's events and every number as they were", () => {
    const outbox = openOutbox(":memory:");
    outbox.append([
      {
        type: "sink.started",
        at: 1,
        data: {
          threads: [
            { id: "gone", title: "a secret" },
            { id: "kept", title: "a plan" },
          ],
        },
      },
      upsert("gone", "a secret"),
      upsert("kept", 'about "gone"'),
      { type: "message", at: 1, threadId: "gone", data: { id: "m1", seq: 1, message: "a secret" } },
      usage,
    ]);
    outbox.confirm(2);
    outbox.setCreator("gone", "person-1");
    outbox.setCreator("kept", "person-2");
    outbox.planBackfill(["gone", "kept"], 1000);

    outbox.forget("gone");
    outbox.forget("gone");

    const removed = { type: "thread.removed", at: 1, threadId: "gone", data: { id: "gone" } };
    expect(outbox.after(0, 10)).toEqual([
      {
        seq: 1,
        type: "sink.started",
        at: 1,
        data: { threads: [{ id: "kept", title: "a plan" }] },
      },
      { seq: 2, ...removed },
      { seq: 3, ...upsert("kept", 'about "gone"') },
      { seq: 4, ...removed },
      { seq: 5, ...usage },
    ]);
    expect([...outbox.creators()]).toEqual([["kept", "person-2"]]);
    expect(outbox.backfillNext()).toEqual({ threadId: "kept", afterSeq: 0 });
    outbox.close();
  });

  it.live("says nothing more of it, not even from what the sink still had to read", () =>
    Effect.gen(function* () {
      const held: Array<SinkEvent> = [];
      const to = yield* endpoint<SinkBatch>((batch) => {
        for (const event of batch.events) if (event.seq === held.length + 1) held.push(event);
        return { json: { ack: held.length } };
      });
      const sink = yield* makeEventSink({
        endpoint: { url: to.url, token: "sink-token" },
        file: ":memory:",
        on: Effect.succeed(true),
        threads: Effect.succeed([] as ReadonlyArray<Thread>),
      });
      const gone = "gone" as ThreadId;
      expect(yield* sink.forgetThread(gone)).toBe(true);
      yield* sink.record({ type: "message", threadId: gone, data: { message: "a secret" } });
      yield* sink.record({ type: "message", threadId: "kept", data: { message: "a plan" } });
      yield* eventually(
        "both events",
        Effect.sync(() => held.length >= 3),
      );
      expect(held.slice(-2).map(({ type, data }) => ({ type, data }))).toEqual([
        { type: "thread.removed", data: { id: "gone" } },
        { type: "message", data: { message: "a plan" } },
      ]);
    }),
  );
});
