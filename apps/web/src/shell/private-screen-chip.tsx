import type { ComputerScreenState } from "@gram/contracts";
import { useState } from "react";

import { useApi } from "@/api/context";
import type { Api } from "@/api/types";
import { useSubscription } from "@/lib/effects";
import { cn } from "@/lib/utils";

const follow = (api: Api, changed: (screen: ComputerScreenState | null) => void) => {
  const abort = new AbortController();
  void (async () => {
    try {
      for await (const event of api.computerViewFeed(abort.signal, false))
        if (event.type === "screen" && !abort.signal.aborted) changed(event.screen);
    } catch {
      if (!abort.signal.aborted) changed(null);
    }
  })();
  return () => abort.abort();
};

/**
 * Says in the main window that an agent is using a private screen, with Stop, so it shows and can
 * be ended where the companion is closed. Nothing while no screen is up.
 */
export function PrivateScreenChip({ className }: { className?: string }) {
  const api = useApi();
  const [screen, setScreen] = useState<ComputerScreenState | null>(null);
  const [stopping, setStopping] = useState(false);
  useSubscription(() => follow(api, setScreen), [api]);
  if (screen === null) return null;
  const stop = () => {
    setStopping(true);
    void api
      .computerViewStop(screen.threadId)
      .catch((error: unknown) => console.error("private screen: stop", error))
      .finally(() => setStopping(false));
  };
  return (
    <span
      data-testid="private-screen-chip"
      role="status"
      title={screen.action?.summary}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-sm border border-edge px-1.5 text-meta text-muted-foreground",
        className,
      )}
    >
      <span aria-hidden className="size-2 rounded-full bg-status-working" />
      Private screen live
      <button
        type="button"
        disabled={stopping}
        onClick={stop}
        className="rounded-xs px-1 text-link outline-none hover:bg-surface-2 focus-visible:focus-ring"
      >
        Stop
      </button>
    </span>
  );
}
