import { BrainIcon } from "lucide-react";

import { Shimmer } from "@/components/ai-elements/shimmer";
import { ExpandPresence } from "@/motion";

/**
 * The line that says the model is thinking. It exists only while the reasoning part streams, and
 * folds away as it ends rather than vanishing under the reader: a finished one leaves nothing in
 * the transcript, since most models don't return the text anyway. It carries the reply's gap above
 * it, so that folds away with it and nothing below moves again once it is gone.
 */
export function ReasoningBlock({ isStreaming }: { isStreaming: boolean }) {
  return (
    <ExpandPresence open={isStreaming} className="-mt-3">
      <div
        data-testid="reasoning-note"
        role="status"
        className="not-prose flex items-center gap-1.5 pt-3 text-meta text-muted-foreground"
      >
        <BrainIcon aria-hidden className="size-icon-row" />
        <Shimmer duration={1}>Thinking…</Shimmer>
      </div>
    </ExpandPresence>
  );
}
