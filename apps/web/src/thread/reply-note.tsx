import type { ThreadId } from "@gram/contracts";
import { useMemo } from "react";

import { SelectionNote } from "@/composer/selection-note";

import { transcriptScroller } from "./transcript";

/** "Note for the agent" on a passage selected in one of the agent's replies in this thread. */
export function ReplyNote({ threadId }: { threadId: ThreadId }) {
  const container = useMemo(
    () => ({
      get current() {
        return transcriptScroller(threadId) ?? null;
      },
    }),
    [threadId],
  );
  return (
    <SelectionNote
      threadId={threadId}
      container={container}
      within='[data-testid="message-assistant"]'
      source={{ kind: "reply", label: "reply" }}
    />
  );
}
