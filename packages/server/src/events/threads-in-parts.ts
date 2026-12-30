import { createHash } from "node:crypto";
import type { HeldThreads, ServerEvent, ThreadsPart, ThreadSummary } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { lightSummary } from "./light-thread.ts";

/** How much JSON one part of the thread list holds; a thread longer than that has its own. */
export const THREADS_PART_CHARS = 512 * 1024;

const HEAVY_LIST_CHARS = 4 * 1024 * 1024;
const MANY_THREADS = 500;
const FIELDS_NAMED = 12;

/** What a thread list is made of, for the log: field names, sizes and counts, and no contents. */
export const threadListMakeup = (threads: ReadonlyArray<ThreadSummary>) => {
  const fields = new Map<string, number>();
  let chars = 0;
  let largestThreadChars = 0;
  for (const { thread, ...live } of threads) {
    let mine = 0;
    for (const [prefix, record] of [
      ["", live],
      ["thread.", thread],
    ] as const)
      for (const [name, value] of Object.entries(record)) {
        const size = JSON.stringify(value)?.length ?? 0;
        fields.set(prefix + name, (fields.get(prefix + name) ?? 0) + size);
        mine += size;
      }
    chars += mine;
    largestThreadChars = Math.max(largestThreadChars, mine);
  }
  return {
    threads: threads.length,
    archived: threads.filter(({ thread }) => thread.parked).length,
    chars,
    largestThreadChars,
    fields: [...fields]
      .toSorted(([, a], [, b]) => b - a)
      .slice(0, FIELDS_NAMED)
      .map(([name, size]) => `${name}: ${size}`)
      .join(", "),
  };
};

type Sent = ServerEvent | ThreadsPart;
type Place = { readonly from: number; readonly sent: number };

const markOf = (json: string) => createHash("sha256").update(json).digest("base64url").slice(0, 22);

const partsOf = (threads: ReadonlyArray<ThreadSummary>, held: HeldThreads): Stream.Stream<Sent> =>
  Stream.unfold({ from: 0, sent: 0 }, ({ from, sent }: Place) =>
    Effect.gen(function* (): Effect.fn.Return<readonly [Sent, Place] | undefined> {
      if (from > threads.length) return undefined;
      let to = from;
      let chars = 0;
      const some: Array<ThreadSummary> = [];
      const marks: Array<string> = [];
      while (to < threads.length) {
        const light = lightSummary(threads[to]!);
        const json = JSON.stringify(light);
        const mark = markOf(json);
        const same = Object.hasOwn(held, light.thread.id) && held[light.thread.id] === mark;
        const size = same ? light.thread.id.length : json.length;
        if (to > from && chars + size > THREADS_PART_CHARS) break;
        if (!same) {
          some.push(light);
          marks.push(mark);
        }
        chars += size;
        to += 1;
      }
      const names = some.length < to - from;
      if (to < threads.length || names) {
        const ids = names ? { ids: threads.slice(from, to).map(({ thread }) => thread.id) } : {};
        return [
          { type: "threads.part", threads: some, marks, ...ids },
          { from: to, sent: sent + chars },
        ];
      }
      if (threads.length > MANY_THREADS || sent + chars > HEAVY_LIST_CHARS)
        yield* Effect.logInfo("a window was sent a long thread list").pipe(
          Effect.annotateLogs({ ...threadListMakeup(threads), sentChars: sent + chars }),
        );
      return [
        { type: "threads.snapshot", threads: some },
        { from: threads.length + 1, sent: 0 },
      ];
    }),
  );

/**
 * `events` with each `threads.snapshot` made light (`lightSummary`) and in parts, every event in a
 * frame of its own. A thread the window holds as it is now (`held`) is named, not sent.
 */
export const threadsInParts = <E, R>(
  events: Stream.Stream<ServerEvent, E, R>,
  held: HeldThreads = {},
) =>
  Stream.flatMap(events, (event): Stream.Stream<Sent> =>
    event.type === "threads.snapshot" ? partsOf(event.threads, held) : Stream.succeed(event),
  );
