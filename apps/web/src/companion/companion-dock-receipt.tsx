import { Check, CircleDashed, RotateCcw, TriangleAlert, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { showReceipt, undoReceipt, type DockReceipt } from "./companion-dock-model";

/** "14:05": when something in the dock happened. */
export const clock = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

const RECEIPT_ICON = { allow: Check, always: Check, deny: X } as const;

const RECEIPT_WORDS = {
  held: "",
  sending: "",
  sent: "",
  failed: "Not sent: ",
  undone: "Taken back: ",
} as const;

const wordsOf = (receipt: DockReceipt): string => {
  const { notSent, ids, state } = receipt;
  if (
    state === "failed" &&
    notSent !== undefined &&
    notSent.length > 0 &&
    notSent.length < ids.length
  )
    return `${notSent.length} of ${ids.length} not sent: `;
  return RECEIPT_WORDS[state];
};

/**
 * An answer given in the dock, as a quiet line in the exchange: what was decided, on what, and when.
 * One whose send failed says so; the card is back in the dock with Retry.
 */
export function DockReceiptLine({ receipt }: { receipt: DockReceipt }) {
  const { state } = receipt;
  const failed = state === "failed";
  const Icon = failed
    ? TriangleAlert
    : state === "undone"
      ? RotateCcw
      : state === "held" || state === "sending"
        ? CircleDashed
        : RECEIPT_ICON[receipt.decision];
  return (
    <p
      data-testid="companion-receipt"
      data-state={state}
      className="flex min-w-0 shrink-0 items-center gap-1.5 text-meta whitespace-nowrap text-muted-foreground"
    >
      <Icon aria-hidden className={cn("size-3.5 shrink-0", failed && "text-destructive")} />
      <span className="shrink-0">{`${wordsOf(receipt)}${receipt.label}`}</span>
      <span className="min-w-0 flex-1 truncate font-mono">{receipt.subject}</span>
      <time
        dateTime={new Date(receipt.at).toISOString()}
        className="shrink-0 font-mono text-subtle"
      >
        {clock(receipt.at)}
      </time>
      {state === "held" && receipt.held !== undefined && (
        <Button
          size="xs"
          variant="ghost"
          data-testid="companion-receipt-undo"
          onClick={() => undoReceipt(receipt)}
        >
          Undo
        </Button>
      )}
      {failed && (
        <Button
          size="xs"
          variant="ghost"
          data-testid="companion-receipt-show"
          onClick={() => showReceipt(receipt)}
        >
          Show
        </Button>
      )}
    </p>
  );
}
