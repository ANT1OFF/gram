import type { ThreadId, WaitId, WaitItem } from "@gram/contracts";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useState } from "react";

import { useApi } from "@/api/context";
import { cn } from "@/lib/utils";

import { Ended } from "./waiting-ended";
import { recentlyResolved, resolvedAs } from "./waiting-model";

/** What a thread's Waiting on you resolved in the last day, folded, each with Reopen. */
export function ResolvedLine({
  threadId,
  openKey,
  hidden,
  now,
  onReopen,
}: {
  threadId: ThreadId;
  openKey: string;
  hidden: ReadonlySet<WaitId>;
  now: number;
  onReopen: (item: WaitItem) => void;
}) {
  const api = useApi();
  const [open, setOpen] = useState(false);
  const all = useQuery({
    queryKey: ["thread.listWaits", threadId, "all", openKey],
    queryFn: () => api.listWaits(threadId, "all"),
    placeholderData: (previous) => previous,
  });
  const resolved = recentlyResolved(all.data ?? [], now).filter((item) => !hidden.has(item.id));
  if (resolved.length === 0) return null;
  return (
    <li data-testid="waiting-resolved" className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1 px-2 py-1 text-meta text-muted-foreground hover:text-foreground phone:min-h-11"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-icon-chip transition-transform duration-(--dur-fast)",
            open && "rotate-90",
          )}
        />
        Resolved ({resolved.length})
      </button>
      {open && (
        <ul className="flex flex-col">
          {resolved.map((item) => (
            <li
              key={item.id}
              data-testid="waiting-resolved-item"
              data-ending={resolvedAs(item)?.ending}
              className="flex items-start gap-2 px-2 py-1 pl-6 text-meta text-muted-foreground"
            >
              <Ended item={item} now={now}>
                <button
                  type="button"
                  data-testid="waiting-reopen"
                  onClick={() => onReopen(item)}
                  className="shrink-0 rounded-sm text-link hover:underline phone:min-h-11 phone:px-2"
                >
                  Reopen
                </button>
              </Ended>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
