import type { ThreadId } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import type { CompanionTask, Drop } from "./companion-model";
import {
  awaySummary,
  CALM,
  DEFAULT_MEETING_APPS,
  dndFor,
  dndOn,
  EMPTY_QUEUE,
  enqueue,
  fades,
  knownBefore,
  meetingIn,
  noteSeen,
  seenKeys,
  prune,
  quietReason,
  readDnd,
  release,
  snapshotOf,
  urgencyOf,
  WAKE_DWELL_MS,
} from "./companion-nudges";

const drop = (key: string, tone: Drop["tone"]): Drop => ({ key, tone, text: key });
const task = (id: string, phase: CompanionTask["phase"], extra: Partial<CompanionTask> = {}) =>
  ({ id: id as ThreadId, title: `Task ${id}`, phase, at: 0, ...extra }) satisfies CompanionTask;

describe("urgencyOf", () => {
  it("drops asks and failures, keeps finished work and replies to the badge", () => {
    expect(urgencyOf({ tone: "needs" })).toBe("urgent");
    expect(urgencyOf({ tone: "failed" })).toBe("urgent");
    expect(urgencyOf({ tone: "done" })).toBe("normal");
    expect(urgencyOf({ tone: "reply" })).toBe("normal");
  });
});

describe("quietReason", () => {
  it("is quiet while what the desktop is doing isn't known yet, behind do not disturb", () => {
    const now = Date.UTC(2026, 5, 15);
    expect(quietReason(undefined, undefined, DEFAULT_MEETING_APPS, now)).toBe("unknown");
    expect(quietReason(undefined, { until: "off" }, DEFAULT_MEETING_APPS, now)).toBe("dnd");
  });

  const now = 1_000_000;
  it("is calm with nothing going on", () => {
    expect(quietReason(CALM, undefined, DEFAULT_MEETING_APPS, now)).toBeUndefined();
  });
  it("names do not disturb first, then sharing, fullscreen and a meeting", () => {
    const busy = { fullscreen: true, sharing: true, classes: ["zoom"] };
    expect(quietReason(busy, { until: "off" }, DEFAULT_MEETING_APPS, now)).toBe("dnd");
    expect(quietReason(busy, undefined, DEFAULT_MEETING_APPS, now)).toBe("sharing");
    expect(quietReason({ ...busy, sharing: false }, undefined, DEFAULT_MEETING_APPS, now)).toBe(
      "fullscreen",
    );
    expect(quietReason({ ...CALM, classes: ["zoom"] }, undefined, ["zoom"], now)).toBe("meeting");
  });
  it("ends do not disturb at its time", () => {
    expect(quietReason(CALM, { until: now + 1 }, [], now)).toBe("dnd");
    expect(quietReason(CALM, { until: now }, [], now)).toBeUndefined();
  });
  it("follows the person's meeting list", () => {
    expect(quietReason({ ...CALM, classes: ["zoom"] }, undefined, [], now)).toBeUndefined();
  });
});

describe("meetingIn", () => {
  it("matches a class whole or by its prefix, in any case", () => {
    expect(meetingIn(["firefox", "Zoom.real"], ["zoom"])).toBe("Zoom.real");
    expect(meetingIn(["teams-for-linux"], [" Teams-For-Linux "])).toBe("teams-for-linux");
    expect(meetingIn(["zoomer"], ["zoom"])).toBeUndefined();
    expect(meetingIn(["zoom"], [""])).toBeUndefined();
  });
});

describe("do not disturb", () => {
  const at = new Date(2026, 11, 2, 14, 32).getTime();
  it("lasts the chosen time", () => {
    expect(dndFor("30m", at)).toEqual({ until: at + 30 * 60_000 });
    expect(dndFor("1h", at)).toEqual({ until: at + 60 * 60_000 });
    expect(dndFor("off-until-turned-off", at)).toEqual({ until: "off" });
    expect(dndFor("end", at)).toBeUndefined();
  });
  it("runs to 08:00 tomorrow in the afternoon, and to 08:00 today before it", () => {
    expect(dndFor("morning", at)).toEqual({ until: new Date(2026, 11, 3, 8).getTime() });
    const early = new Date(2026, 11, 2, 5, 0).getTime();
    expect(dndFor("morning", early)).toEqual({ until: new Date(2026, 11, 2, 8).getTime() });
  });
  it("reads only what it stored", () => {
    expect(readDnd({ until: "off" })).toEqual({ until: "off" });
    expect(readDnd({ until: 5 })).toEqual({ until: 5 });
    expect(readDnd({ until: Number.NaN })).toBeUndefined();
    expect(readDnd("off")).toBeUndefined();
    expect(dndOn(readDnd(null), 0)).toBe(false);
  });
});

describe("the quiet-time queue", () => {
  it("holds each urgent drop once and releases oldest first", () => {
    let queue = enqueue(EMPTY_QUEUE, drop("a", "needs"));
    queue = enqueue(queue, drop("b", "failed"));
    queue = enqueue(queue, drop("a", "needs"));
    expect(queue.waiting.map((each) => each.key)).toEqual(["a", "b"]);
    const first = release(queue);
    expect(first.next?.key).toBe("a");
    const second = release(first.queue);
    expect(second.next?.key).toBe("b");
    expect(release(second.queue).next).toBeUndefined();
  });
  it("lets an answered ask go without showing it", () => {
    const queue = enqueue(enqueue(EMPTY_QUEUE, drop("a", "needs")), drop("b", "needs"));
    const left = prune(queue, (each) => each.key !== "a");
    expect(left.waiting.map((each) => each.key)).toEqual(["b"]);
    expect(prune(left, () => true)).toBe(left);
  });
});

describe("awaySummary", () => {
  const before = snapshotOf(
    [{ key: "old-ask" }],
    [task("t1", "doing"), task("t2", "done")],
    [{ id: "r1" }],
  );
  it("lists what came while away, asks first, then failures, done and replies", () => {
    const summary = awaySummary(
      before,
      {
        needs: [
          { key: "old-ask", title: "Old" },
          { key: "new-ask", title: "Which base?", workspace: "gram", workspaceId: "w1" },
        ],
        tasks: [
          task("t1", "failed", { line: "e2e failed" }),
          task("t2", "done"),
          task("t3", "done", { workspace: "site" }),
        ],
        replies: [
          { id: "r1", text: "old", settled: true },
          { id: "r2", text: "Notes updated", settled: true, workspace: "docs" },
          { id: "r3", text: "still streaming", settled: false },
        ],
      },
      10,
      20,
    );
    expect(summary?.lines.map((line) => [line.tone, line.text, line.workspace])).toEqual([
      ["needs", "Which base?", "gram"],
      ["failed", "Task t1: e2e failed", undefined],
      ["done", "Task t3", "site"],
      ["reply", "Notes updated", "docs"],
    ]);
    expect(summary?.since).toBe(10);
  });
  it("is nothing when nothing changed", () => {
    expect(
      awaySummary(
        before,
        {
          needs: [{ key: "old-ask", title: "Old" }],
          tasks: [task("t1", "doing"), task("t2", "done")],
          replies: [{ id: "r1", text: "old", settled: true }],
        },
        10,
        20,
      ),
    ).toBeUndefined();
  });
});

describe("fades", () => {
  const calm = { near: true, restedMs: 0, urgent: false, open: false };
  it("steps back for a passing cursor", () => {
    expect(fades(calm)).toBe(true);
    expect(fades({ ...calm, near: false })).toBe(false);
  });
  it("stays when something is urgent, open, or the cursor rests on it", () => {
    expect(fades({ ...calm, urgent: true })).toBe(false);
    expect(fades({ ...calm, open: true })).toBe(false);
    expect(fades({ ...calm, restedMs: WAKE_DWELL_MS })).toBe(false);
  });
});

describe("what came while away, by when it was first seen", () => {
  it("counts what loaded at start as known, and dates what came after", () => {
    let seen = noteSeen({}, ["ask-1", "t1:doing"], 100, false);
    seen = noteSeen(seen, ["ask-1", "t1:failed", "reply:r2"], 500, true);
    expect(seen).toEqual({ "ask-1": 0, "t1:doing": 0, "t1:failed": 500, "reply:r2": 500 });
    const before = knownBefore(seen, 300);
    const summary = awaySummary(
      before,
      {
        needs: [{ key: "ask-1", title: "Old ask" }],
        tasks: [task("t1", "failed")],
        replies: [{ id: "r2", text: "Back", settled: true }],
      },
      300,
      600,
    );
    expect(summary?.lines.map((line) => line.key)).toEqual(["t1:failed", "reply:r2"]);
  });
  it("follows settled replies only", () => {
    expect(
      seenKeys({
        needs: [{ key: "a" }],
        tasks: [task("t", "done")],
        replies: [
          { id: "r1", settled: true },
          { id: "r2", settled: false },
        ],
      }),
    ).toEqual(["a", "t:done", "reply:r1"]);
  });
});
