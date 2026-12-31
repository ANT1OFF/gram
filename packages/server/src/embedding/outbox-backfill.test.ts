import { describe, expect, it } from "@effect/vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import type { DatabaseSync as Database } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openOutbox } from "./outbox.ts";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: typeof Database;
};

describe("the event outbox's backfill", () => {
  it("owes a thread what was cut, unless it still owes it more", () => {
    const outbox = openOutbox(":memory:");
    expect(outbox.messageBytes()).toBeUndefined();
    outbox.planBackfill(["a"], 1000);
    outbox.appendBackfill("a", [], 5);
    outbox.setMessageBytes(4000, { bytes: 1000, threadIds: ["a", "b"] });
    expect(outbox.messageBytes()).toBe(4000);
    // Its own backfill wasn't done, so it goes whole from its first message.
    expect(outbox.backfillNext()).toEqual({ threadId: "a", afterSeq: 0 });
    outbox.appendBackfill("a", [], "done");
    expect(outbox.backfillNext()).toEqual({ threadId: "b", afterSeq: 0, cutAt: 1000 });
    // Raised again before that was sent: what was cut at the smaller size is still owed.
    outbox.setMessageBytes(8000, { bytes: 4000, threadIds: ["b"] });
    expect(outbox.backfillNext()).toEqual({ threadId: "b", afterSeq: 0, cutAt: 1000 });
    outbox.close();
  });

  it("doesn't trust the size it said once an older server has recorded events", () => {
    const dir = mkdtempSync(join(tmpdir(), "gram-outbox-"));
    try {
      const file = join(dir, "event-sink.db");
      const event = { type: "thread.status", at: 1, data: {} };
      const open = <A>(read: (outbox: ReturnType<typeof openOutbox>) => A): A => {
        const outbox = openOutbox(file);
        const answer = read(outbox);
        outbox.close();
        return answer;
      };
      open((outbox) => {
        outbox.planBackfill([], 4000);
        outbox.append([event]);
        outbox.restart("unsent");
        outbox.append([event]);
      });
      expect(open((outbox) => outbox.messageBytes())).toBe(4000);
      const old = new DatabaseSync(file);
      old.exec(`INSERT INTO events VALUES (2, 1, '{"seq":2,"type":"message","at":1,"data":{}}');
        UPDATE meta SET value = '2' WHERE key = 'last';`);
      old.close();
      expect(open((outbox) => outbox.messageBytes())).toBeUndefined();
      open((outbox) => outbox.restart("unsent"));
      expect(open((outbox) => outbox.messageBytes())).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("goes on with a backfill an older server planned", () => {
    const dir = mkdtempSync(join(tmpdir(), "gram-outbox-"));
    try {
      const file = join(dir, "event-sink.db");
      const old = new DatabaseSync(file);
      old.exec(`CREATE TABLE backfill (position INTEGER PRIMARY KEY, thread_id TEXT NOT NULL UNIQUE,
        after_seq INTEGER NOT NULL) STRICT; INSERT INTO backfill VALUES (1, 'a', 3);`);
      old.close();
      const outbox = openOutbox(file);
      expect(outbox.backfillNext()).toEqual({ threadId: "a", afterSeq: 3 });
      outbox.close();
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("reads no more than the bytes asked for, and one event at least", () => {
    const outbox = openOutbox(":memory:");
    const event = { type: "message", at: 1, data: { text: "x".repeat(1000) } };
    outbox.append([event, event, event]);
    const seqs = (bytes?: number) => outbox.after(0, 10, bytes).map(({ seq }) => seq);
    expect(seqs()).toEqual([1, 2, 3]);
    expect(seqs(2500)).toEqual([1, 2]);
    expect(seqs(10)).toEqual([1]);
    outbox.close();
  });
});
