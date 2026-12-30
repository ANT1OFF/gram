import { CircleHelp, Clock, TriangleAlert } from "lucide-react";
import { useSyncExternalStore } from "react";

import { useApi } from "@/api/context";
import { Button } from "@/components/ui/button";
import { sendAgain, takeBack } from "@/composer/outbox";
import { cn } from "@/lib/utils";
import { type Outgoing, useOutgoingStore } from "@/stores/outgoing";

/** What a message on its way says of itself, so the conversation and the queue agree. */
export const OUTGOING_WORDS = {
  sending: "Sending…",
  waiting: "Waiting for the connection to send it",
  checking: "Not known yet if it arrived. Checking when the connection is back",
  failed: "Not sent",
  unknown: "May not have arrived",
  look: "Look for it here before you send it again.",
  again: "Try again",
  back: "Put back in the box",
} as const;

/** Where a message on its way stands, in words; `away` while the connection is down. */
export const wordsOf = ({ state, why, attempted }: Outgoing, away: boolean): string => {
  if (state === "failed" || state === "unknown") {
    const said = why === undefined ? OUTGOING_WORDS[state] : `${OUTGOING_WORDS[state]}: ${why}`;
    return state === "failed" ? said : `${said}. ${OUTGOING_WORDS.look}`;
  }
  if (state === "checking") return OUTGOING_WORDS.checking;
  if (!away) return OUTGOING_WORDS.sending;
  return attempted === true ? OUTGOING_WORDS.checking : OUTGOING_WORDS.waiting;
};

const boxBeside = (element: Element) =>
  element
    .closest("[data-thread-view]")
    ?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');

/**
 * Under a message this window sent and the server hasn't shown yet: that it is being sent, or what
 * went wrong, with Try again and the way back into the prompt box. Read out as it changes.
 */
export function OutgoingLine({ id, className }: { id: string; className?: string | undefined }) {
  const api = useApi();
  const entry = useOutgoingStore((s) => s.all.find((each) => each.id === id));
  const away = useSyncExternalStore(
    api.connection.subscribe,
    () => api.connection.get().status === "reconnecting",
    () => false,
  );
  if (entry === undefined) return null;
  const stuck = entry.state === "failed" || entry.state === "unknown";
  const Icon = entry.state === "failed" ? TriangleAlert : stuck ? CircleHelp : Clock;
  return (
    <div
      data-testid="message-outgoing"
      data-state={entry.state}
      className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 text-meta", className)}
    >
      <span
        role={stuck ? "alert" : "status"}
        className={cn(
          "flex min-w-0 items-start gap-1 wrap-anywhere",
          entry.state === "failed" ? "text-destructive" : "text-muted-foreground",
        )}
      >
        <Icon aria-hidden className="mt-0.5 size-icon-chip shrink-0" />
        {wordsOf(entry, away)}
      </span>
      {stuck && (
        <span className="flex items-center gap-1">
          <Button size="xs" variant="outline" onClick={() => void sendAgain(api, id)}>
            {OUTGOING_WORDS.again}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={({ currentTarget }) => {
              const box = boxBeside(currentTarget);
              takeBack(id);
              box?.focus({ preventScroll: true });
            }}
          >
            {OUTGOING_WORDS.back}
          </Button>
        </span>
      )}
    </div>
  );
}
