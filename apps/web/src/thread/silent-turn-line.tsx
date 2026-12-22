import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { useNow } from "@/lib/use-now";

/** Longer than a thread that is about to be reminded takes to start on it. */
export const SILENT_AFTER_MS = 4000;

/**
 * Where a turn ended without telling the person anything, the simple view's last line: without it
 * the chat would stop at their own message and look as if nothing had happened. `soon` holds it
 * back a moment, for a thread Gram is about to ask for its answer. `onDetails` shows what the agent
 * did instead.
 */
export function SilentTurnLine({
  soon,
  onDetails,
}: {
  soon: boolean;
  onDetails: (() => void) | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [since] = useState(() => Date.now());
  const now = useNow(soon, ref);
  if (soon && now - since < SILENT_AFTER_MS) return <div ref={ref} className="h-px" />;
  return (
    <div
      ref={ref}
      role="status"
      data-testid="silent-turn"
      className="my-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-reading text-muted-foreground"
    >
      The agent stopped without sending an answer.
      {onDetails !== undefined && (
        <Button size="xs" variant="outline" data-testid="silent-turn-details" onClick={onDetails}>
          Show what it did
        </Button>
      )}
    </div>
  );
}
