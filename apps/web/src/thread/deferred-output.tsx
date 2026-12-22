import { createContext, useState } from "react";

import { useApi } from "@/api/context";
import { Button } from "@/components/ui/button";
import { useSubscription } from "@/lib/effects";
import { useDelayed } from "@/lib/timers";

import {
  readOutputs,
  useOutputRead,
  watchOutput,
  type DeferredCall,
  type OutputSource,
} from "./tool-outputs";

/** The message whose tool cards are below, which their output is asked for by. */
export const OutputSourceContext = createContext<OutputSource | undefined>(undefined);

/** The call a card is for, when the feed left its output out: its body mounts `DeferredOutput`. */
export const DeferredCallContext = createContext<DeferredCall | undefined>(undefined);

/**
 * Reads a call's output while it is mounted, for `useFilledPart` to show: once for a call that
 * ended, as it comes for one still running. Itself it shows only that it is taking a moment, or
 * that it failed.
 */
export function DeferredOutput({ call }: { call: DeferredCall }) {
  const [attempt, setAttempt] = useState(0);
  return <Reader key={attempt} call={call} onRetry={() => setAttempt((n) => n + 1)} />;
}

function Reader({ call, onRetry }: { call: DeferredCall; onRetry: () => void }) {
  const api = useApi();
  const { source, toolCallId, running } = call;
  const { threadId, messageId } = source;
  useSubscription(() => {
    const own = { source: { threadId, messageId }, toolCallId, running };
    return running ? watchOutput(api, own) : readOutputs(api, threadId, [own]);
  }, [api, threadId, messageId, toolCallId, running]);
  const status = useOutputRead(call)?.status;
  const slow = useDelayed(status !== "read", 200);
  if (status === "failed")
    return (
      <p role="alert" className="flex items-center gap-2 text-meta text-muted-foreground">
        Couldn't load the output.
        <Button variant="outline" size="xs" onClick={onRetry}>
          Try again
        </Button>
      </p>
    );
  return slow ? <p className="text-meta text-muted-foreground">Loading output…</p> : null;
}
