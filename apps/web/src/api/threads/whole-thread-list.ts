import type { HeldThreads, ServerEvent, ThreadsPart, ThreadSummary } from "@gram/contracts";

type Held = Map<string, { readonly mark: string; readonly summary: ThreadSummary }>;

/**
 * Puts a thread list that comes in parts together again: the parts are kept until the
 * `threads.snapshot` that ends them, so nothing ever sees a list that isn't whole. What came before
 * a connection dropped is kept too, and `held` says so to the server, which then sends only what
 * the next list has besides. Which threads that list has is the server's word alone.
 */
export function threadListInParts() {
  let kept: Held = new Map();

  return {
    held: (): HeldThreads | undefined =>
      kept.size === 0
        ? undefined
        : Object.fromEntries([...kept].map(([id, { mark }]) => [id, mark])),
    async *whole(events: AsyncIterable<ServerEvent | ThreadsPart>): AsyncGenerator<ServerEvent> {
      const list: ThreadSummary[] = [];
      const listed: Held = new Map();
      for await (const event of events) {
        if (event.type === "threads.part") {
          event.threads.forEach((summary, at) => {
            const mark = event.marks?.[at];
            if (mark === undefined) return;
            kept.set(summary.thread.id, { mark, summary });
            listed.set(summary.thread.id, { mark, summary });
          });
          if (event.ids === undefined) {
            list.push(...event.threads);
            continue;
          }
          for (const id of event.ids) {
            const known = kept.get(id);
            if (known === undefined) {
              kept = new Map();
              throw new Error("the thread list names a thread this window doesn't hold");
            }
            listed.set(id, known);
            list.push(known.summary);
          }
          continue;
        }
        if (event.type !== "threads.snapshot") {
          yield event;
          continue;
        }
        kept = new Map(listed);
        listed.clear();
        yield { ...event, threads: [...list.splice(0), ...event.threads] };
      }
    },
  };
}
