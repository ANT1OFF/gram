import { describe, expect, it } from "@effect/vitest";
import type { ServerEvent, ThreadsPart, ThreadSummary } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { threadListMakeup, threadsInParts, THREADS_PART_CHARS } from "./threads-in-parts.ts";

/** Made-up threads as a workspace of a year has them: some with long logs, most archived. */
const threads = (count: number, logChars: number) =>
  Array.from(
    { length: count },
    (_, n) =>
      ({
        status: "cold",
        pendingRequests: [],
        queue: [],
        thread: {
          id: `thread-${n}`,
          title: `Thread ${n}`,
          parked: n % 10 !== 0,
          notes: "x".repeat(logChars),
        },
      }) as unknown as ThreadSummary,
  );

const frames = (events: ReadonlyArray<ServerEvent>, held?: Readonly<Record<string, string>>) =>
  threadsInParts(Stream.fromIterable(events), held).pipe(
    Stream.chunks,
    Stream.runCollect,
    Effect.map((chunks): ReadonlyArray<ReadonlyArray<ServerEvent | ThreadsPart>> => chunks),
  );
const listed = (sent: ReadonlyArray<ReadonlyArray<ServerEvent | ThreadsPart>>) =>
  sent.flat().flatMap((event) => ("threads" in event ? event.threads : []));

describe("the thread list a window is sent", () => {
  it.effect("goes out in small frames when it is 34 MB, whole and in its order", () =>
    Effect.gen(function* () {
      const all = threads(4_000, 8_400);
      expect(JSON.stringify(all).length).toBeGreaterThan(33_650_000);
      const removed = { type: "thread.removed", threadId: "thread-1" } as unknown as ServerEvent;
      const sent = yield* frames([{ type: "threads.snapshot", threads: all }, removed]);
      for (const frame of sent) {
        expect(frame).toHaveLength(1);
        expect(JSON.stringify(frame).length).toBeLessThan(THREADS_PART_CHARS + 10_000);
      }
      expect(listed(sent)).toEqual(all);
      const types = sent.flat().map(({ type }) => type);
      expect(new Set(types.slice(0, -2))).toEqual(new Set(["threads.part"]));
      expect(types.slice(-2)).toEqual(["threads.snapshot", "thread.removed"]);
    }),
  );

  it.effect("goes out as it always did when it is short, and when there is none", () =>
    Effect.gen(function* () {
      for (const some of [[], threads(3, 10)]) {
        const event: ServerEvent = { type: "threads.snapshot", threads: some };
        expect(yield* frames([event])).toEqual([[event]]);
      }
    }),
  );

  it.effect(
    "names the threads a window still holds as they are, and sends it only the others",
    () =>
      Effect.gen(function* () {
        const all = threads(1_000, 2_000);
        const first = yield* frames([{ type: "threads.snapshot", threads: all }]);
        const held: Record<string, string> = {};
        for (const event of first.flat())
          if (event.type === "threads.part")
            event.threads.forEach(({ thread }, at) => (held[thread.id] = event.marks![at]!));
        expect(Object.keys(held).length).toBeGreaterThan(700);
        const changed = { ...all[1]!, status: "running" } as ThreadSummary;
        const now = [all[0]!, changed, ...all.slice(3)];
        const again = (yield* frames([{ type: "threads.snapshot", threads: now }], held)).flat();
        const resent = again.flatMap((event) => ("threads" in event ? event.threads : []));
        expect(resent).toContain(changed);
        expect(resent.length).toBe(1 + all.length - Object.keys(held).length);
        const named = again.flatMap((event) =>
          event.type === "threads.part"
            ? (event.ids ?? event.threads.map(({ thread }) => thread.id))
            : event.type === "threads.snapshot"
              ? event.threads.map(({ thread }) => thread.id)
              : [],
        );
        expect(named).toEqual(now.map(({ thread }) => thread.id));
        expect(again.at(-1)?.type).toBe("threads.snapshot");
      }),
  );

  it.effect("gives a thread longer than a part a frame of its own, and the rest theirs", () =>
    Effect.gen(function* () {
      const [first, long, last] = [...threads(1, 10), ...threads(1, 600_000), ...threads(1, 10)];
      const sent = yield* frames([{ type: "threads.snapshot", threads: [first!, long!, last!] }]);
      expect(sent.flat().map((event) => ("threads" in event ? event.threads.length : 0))).toEqual([
        1, 1, 1,
      ]);
    }),
  );

  it("is told of in the log by field and size, with nothing of what it holds", () => {
    const makeup = threadListMakeup(threads(20, 5_000));
    expect(makeup).toMatchObject({ threads: 20, archived: 18 });
    expect(makeup.fields.startsWith("thread.notes: 10")).toBe(true);
    expect(JSON.stringify(makeup)).not.toMatch(/xx|Thread 1|thread-1/);
  });

  it.effect(
    "is a fraction of its size for threads that ran many jobs, and says so per thread",
    () =>
      Effect.gen(function* () {
        const jobs = Array.from({ length: 12 }, (_, n) => ({
          id: `j-${n}`,
          label: "tests",
          host: "w-1",
          startedAt: 1,
          state: "exited",
          tail: `${"line of a test run\n".repeat(210)}ok`,
        }));
        const all = threads(600, 10).map(
          (each) => ({ ...each, thread: { ...each.thread, jobs } }) as unknown as ThreadSummary,
        );
        const before = JSON.stringify(all).length;
        const sent = listed(yield* frames([{ type: "threads.snapshot", threads: all }]));
        expect(before).toBeGreaterThan(28_000_000);
        expect(JSON.stringify(sent).length).toBeLessThan(before / 25);
        expect(sent).toHaveLength(600);
        expect(sent.every(({ light }) => light === true)).toBe(true);
      }),
  );
});
