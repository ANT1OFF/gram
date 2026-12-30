import type { ThreadId } from "@gram/contracts";
import { CircleHelp } from "lucide-react";

import { outgoingTo, useOutgoingStore } from "@/stores/outgoing";
import { useOutgoing } from "@/thread/use-outgoing";

import { forgetOutgoing } from "./outbox";

export const PUT_BACK_WORDS = {
  "may arrive":
    "The message you put back may still arrive. Look for it in the conversation before you send this.",
  arrived:
    "The message you put back arrived after all, and is in the conversation. Sending this sends it a second time.",
} as const;

const dismiss = (threadId: ThreadId) => {
  for (const { id, state } of outgoingTo(useOutgoingStore.getState().all, threadId))
    if (state === "returned") forgetOutgoing(id);
};

/** Above the composer while it holds the words of a message that may have been sent already. */
export function PutBackNote({ threadId }: { threadId: ThreadId }) {
  const { returned } = useOutgoing(threadId);
  if (returned === undefined) return null;
  return (
    <div
      role={returned === "arrived" ? "alert" : "status"}
      data-testid="put-back-note"
      data-state={returned}
      className="flex w-full thread-column items-center gap-2 px-6 pt-2 text-meta text-muted-foreground"
    >
      <CircleHelp aria-hidden className="size-icon-row shrink-0" />
      <span>{PUT_BACK_WORDS[returned]}</span>
      <button
        type="button"
        className="ml-auto shrink-0 rounded-(--radius-sm) px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
        onClick={() => dismiss(threadId)}
      >
        Dismiss
      </button>
    </div>
  );
}
