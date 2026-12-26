import type { ThreadId, WaitId, WaitItem } from "@gram/contracts";

const ITEMS_MOST = 5_000;

const keyOf = (threadId: ThreadId, id: WaitId) => `${threadId} ${id}`;

/**
 * Whose words an item holds that its agent didn't write itself: everyone who added, edited, settled
 * or reopened it, so whoever tells of it can say whose they are. `undefined` is another thread, or
 * a caller nobody signed in as. Kept in memory: of an item added before a restart somebody unknown
 * may have written part, whoever changes it next.
 */
export const makeWaitChangers = () => {
  const items = new Map<string, Set<string | undefined>>();
  const keep = (key: string, people: Set<string | undefined>) => {
    items.delete(key);
    items.set(key, people);
    for (const oldest of items.keys()) {
      if (items.size <= ITEMS_MOST) break;
      items.delete(oldest);
    }
  };
  return {
    /** A new item, with whose words it holds: nobody's (`[]`) where its own agent wrote it. */
    added: (threadId: ThreadId, id: WaitId, people: ReadonlyArray<string | undefined>): void =>
      keep(keyOf(threadId, id), new Set(people)),
    /** Said before the change is stored, so nobody reads one whose author isn't known here. */
    changed: (threadId: ThreadId, id: WaitId, person: string | undefined): void => {
      const key = keyOf(threadId, id);
      keep(key, (items.get(key) ?? new Set([undefined])).add(person));
    },
    of: (
      threadId: ThreadId,
      item: Pick<WaitItem, "id" | "source" | "person">,
    ): ReadonlySet<string | undefined> =>
      new Set([
        ...(items.get(keyOf(threadId, item.id)) ?? [undefined]),
        ...(item.source === "user" ? [item.person] : []),
      ]),
  };
};
