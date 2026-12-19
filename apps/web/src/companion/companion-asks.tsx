import { ChevronUp } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";
import type { NeedsYouItem } from "@/orchestration/needs-you-items";

import { KIND_WORD } from "./companion-decide";
import { CompanionGlyph } from "./companion-glyphs";
import { useCompanion } from "./companion-store";

/** Where the composer puts an ask of its own (the look card), on top of the stack. */
export const AskSlot = createContext<HTMLElement | null>(null);

/** An ask the composer raises, shown in the stack at the top of the chat when there is one. */
export function OwnAsk({ children }: { children: ReactNode }) {
  const slot = useContext(AskSlot);
  return slot === null ? children : createPortal(children, slot);
}

/**
 * What waits on the person, stacked at the top of the chat, newest first: the newest as a card
 * with the rest folded behind it, opened to the whole list by its count. A card opens the
 * decision view on it.
 */
export function AskStack({
  needs,
  namesWorkspace,
}: {
  /** Newest first. */
  needs: readonly NeedsYouItem[];
  namesWorkspace: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (needs.length === 0) return null;
  const more = needs.length - 1;
  const unfolded = open && more > 0;
  const shown = unfolded ? needs : needs.slice(0, 1);
  return (
    <section
      data-testid="companion-ask-stack"
      data-count={needs.length}
      data-open={unfolded || undefined}
      aria-label="Waiting on you"
      className="flex shrink-0 flex-col"
    >
      <ol
        className={cn(
          "flex flex-col gap-1.5",
          unfolded && "max-h-60 overflow-y-auto overscroll-contain",
        )}
      >
        {shown.map((item, index) => (
          <li key={item.key} className="companion-inset flex min-w-0 items-start gap-1 rounded-xl">
            <button
              type="button"
              data-testid="companion-ask"
              data-at={item.at}
              data-kind={item.kind}
              onClick={() => useCompanion.getState().showSheet({ kind: "decide", start: item.key })}
              className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 rounded-xl px-2.5 py-1.5 text-left outline-none hover:bg-surface-2 focus-visible:focus-ring"
            >
              <span className="flex min-w-0 items-center gap-1.5 text-meta text-status-needs">
                <CompanionGlyph
                  kind={item.kind === "approval" ? "approval" : "ask"}
                  mark="needs"
                  className="size-3.5"
                />
                <span data-testid="companion-ask-where" className="truncate">
                  {[KIND_WORD[item.kind], namesWorkspace ? item.workspace : undefined, item.where]
                    .filter((part) => part !== undefined)
                    .join(" · ")}
                </span>
              </span>
              <span data-testid="companion-ask-title" className="line-clamp-2 text-body">
                {item.title}
                {item.command !== undefined && (
                  <code className="ml-1.5 font-mono text-meta text-muted-foreground">
                    {item.command}
                  </code>
                )}
              </span>
            </button>
            {index === 0 && more > 0 && (
              <button
                type="button"
                data-testid="companion-ask-more"
                aria-expanded={unfolded}
                aria-label={unfolded ? "Fold the asks" : `Show ${more} more`}
                onClick={() => setOpen(!unfolded)}
                className="mt-1.5 mr-1.5 flex h-5 min-w-6 shrink-0 items-center justify-center rounded-full px-1.5 font-mono text-meta text-status-needs outline-none hover:bg-surface-2 focus-visible:focus-ring"
              >
                {unfolded ? <ChevronUp aria-hidden className="size-3.5" /> : `+${more}`}
              </button>
            )}
          </li>
        ))}
      </ol>
      {!unfolded && more > 0 && (
        <span aria-hidden className="flex flex-col items-stretch">
          <span className="companion-inset mx-2 h-2 rounded-b-lg border-t-0" />
          {more > 1 && (
            <span className="companion-inset mx-4 h-1.5 rounded-b-lg border-t-0 opacity-70" />
          )}
        </span>
      )}
    </section>
  );
}
