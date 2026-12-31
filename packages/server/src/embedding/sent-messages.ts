import { createHash } from "node:crypto";
import type { ThreadId } from "@gram/contracts";
import type { StoredMessage } from "../persistence/thread-store.ts";

const KEPT = 5000;
const REMOVED_IDS_MAX = 500;

/** Which stored messages a sink has sent, so that one that hasn't changed isn't sent twice. */
export const makeSentMessages = () => {
  const sent = new Map<string, string>();
  return {
    /** Whether `stored` is still to be sent, or is to be sent `again`; it counts as sent after. */
    owed: (threadId: ThreadId, stored: StoredMessage, again: boolean): boolean => {
      const key = `${threadId} ${stored.message.id}`;
      const held = createHash("sha256")
        .update(JSON.stringify([stored.role, stored.turnId ?? null, stored.message]))
        .digest("base64");
      if (!again && sent.get(key) === held) return false;
      sent.delete(key);
      sent.set(key, held);
      if (sent.size > KEPT) sent.delete(sent.keys().next().value!);
      return true;
    },
    clear: () => sent.clear(),
    forgetThread: (threadId: ThreadId) => {
      for (const key of sent.keys()) if (key.startsWith(`${threadId} `)) sent.delete(key);
    },
    /** The events that name messages a rewind took away, at most 500 in each. */
    removed: <S extends { readonly threadId: ThreadId }>(scope: S, ids: ReadonlyArray<string>) => {
      for (const id of ids) sent.delete(`${scope.threadId} ${id}`);
      return Array.from({ length: Math.ceil(ids.length / REMOVED_IDS_MAX) }, (_, part) => ({
        type: "messages.removed" as const,
        ...scope,
        data: { ids: ids.slice(part * REMOVED_IDS_MAX, (part + 1) * REMOVED_IDS_MAX) },
      }));
    },
  };
};
