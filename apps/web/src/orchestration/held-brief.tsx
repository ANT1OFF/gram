import type { FeatureCardHeld, WorkspaceId } from "@gram/contracts";
import { Hourglass } from "lucide-react";
import { useState } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { useNow } from "@/lib/use-now";
import { useThreadsStore } from "@/stores/threads";
import { heldStateText, limitShareText } from "@/usage/limit-format";

function useRelease(workspaceId: WorkspaceId, held: FeatureCardHeld) {
  const api = useApi();
  const [pending, setPending] = useState(false);
  const release = () => {
    setPending(true);
    api
      .releaseHeldBrief(workspaceId, held.id)
      .catch((error: unknown) =>
        useThreadsStore.getState().applyEvent({
          type: "notify",
          kind: "error",
          title: `Couldn't start ${held.title}`,
          body: errorMessage(error),
        }),
      )
      .finally(() => setPending(false));
  };
  return { pending, release };
}

const heldWhy = (held: FeatureCardHeld): string =>
  held.reason ??
  (held.waitsForSlot === true
    ? "Its usage limit has reset, but every worker slot is taken, so it starts when a worker finishes."
    : held.retryAt !== undefined
      ? "Its usage limit has reset, but the spawn was refused for now, so it is tried again."
      : `${limitShareText(held)}, so this low-priority brief waits for the reset.`);

const RELEASE =
  "relative shrink-0 rounded-sm px-1 text-meta text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/** One held brief as a line of a feature card: its title, its release time and Release now. */
export function HeldBriefLine({
  workspaceId,
  held,
}: {
  workspaceId: WorkspaceId;
  held: FeatureCardHeld;
}) {
  const now = useNow(true, undefined, 60_000);
  const { pending, release } = useRelease(workspaceId, held);
  const reason = heldWhy(held);
  return (
    <li
      data-testid="held-brief"
      data-held-id={held.id}
      title={reason}
      className="flex min-w-0 items-center gap-2 text-meta"
    >
      <Hourglass aria-hidden className="-mx-0.75 size-icon-row shrink-0 text-muted-foreground" />
      <span className="w-36 min-w-0 shrink-0 truncate font-medium">{held.title}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        <span data-testid="held-until" className="tabular-nums">
          {heldStateText(held, now)}
        </span>
        <span className="sr-only">. {reason}</span>
      </span>
      <button
        type="button"
        data-testid="held-release"
        disabled={pending}
        onClick={release}
        aria-label={`Release ${held.title} now`}
        className={RELEASE}
      >
        Release now
      </button>
    </li>
  );
}
