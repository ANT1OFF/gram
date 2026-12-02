import { screenLabel, type ScreenContext } from "@gram/contracts";
import { Eye, Lock, X } from "lucide-react";

import { Button } from "@/components/ui/button";

import { canLook, useAwareness, useAwarenessSettings } from "./companion-awareness";

/** The chat's header: "Look at this", or the looking mark while a capture runs. */
export function LookHeader() {
  const { look } = useAwarenessSettings();
  const looking = useAwareness((s) => s.looking);
  const ask = useAwareness((s) => s.ask);
  if (look === "off" || !canLook()) return null;
  return (
    <div className="flex items-center justify-end" aria-live="polite">
      {looking ? (
        <span
          data-testid="companion-looking"
          className="flex h-6 items-center gap-1 rounded-full border border-primary px-2 text-meta text-primary"
        >
          <Eye aria-hidden className="size-icon-chip" />
          Looking…
        </span>
      ) : (
        <Button type="button" size="xs" variant="ghost" data-testid="companion-look" onClick={ask}>
          <Eye aria-hidden />
          Look at this
        </Button>
      )}
    </div>
  );
}

/** The card the first look in a thread asks with. */
export function LookAsk({
  label,
  waiting,
  onAnswer,
}: {
  label: string | undefined;
  /** A message waits on the answer. */
  waiting: boolean;
  onAnswer: (answer: "thread" | "once" | "no") => void;
}) {
  return (
    <section
      data-testid="companion-look-ask"
      aria-label="Look at your screen?"
      className="companion-inset flex flex-col gap-2 rounded-xl p-2.5"
    >
      <strong className="text-body font-medium">
        {label === undefined ? "Look at your screen?" : `Look at ${label}?`}
      </strong>
      <p className="text-meta text-muted-foreground">
        Takes one picture of that window for this thread
        {waiting ? ", sent with your message" : ""}. Nothing is kept after the message, and the
        companion is never in it.
      </p>
      <div className="flex flex-wrap gap-1">
        <Button type="button" size="xs" onClick={() => onAnswer("thread")}>
          Allow in this thread
        </Button>
        <Button type="button" size="xs" variant="outline" onClick={() => onAnswer("once")}>
          Just this once
        </Button>
        <Button type="button" size="xs" variant="ghost" onClick={() => onAnswer("no")}>
          Don't
        </Button>
      </div>
    </section>
  );
}

/** The picture waiting in the composer, to send or remove. */
export function CaptureChip({
  name,
  url,
  onRemove,
}: {
  name: string;
  url: string;
  onRemove: () => void;
}) {
  return (
    <div
      data-testid="companion-capture"
      className="flex max-w-full items-center gap-1.5 self-start rounded-lg border border-edge p-0.5 pr-1 text-meta text-muted-foreground"
    >
      <img src={url} alt="" className="h-7 w-11 rounded-md object-cover" />
      <span className="min-w-0 truncate">{name}</span>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label="Remove the picture"
        onClick={onRemove}
      >
        <X />
      </Button>
    </div>
  );
}

/** Under a sent message: what the person was in as they sent it. */
export function ScreenNote({ screen }: { screen: ScreenContext }) {
  return (
    <span
      data-testid="companion-screen-note"
      className="flex max-w-[85%] min-w-0 items-center gap-1 self-end text-meta text-subtle"
    >
      {screen.hidden === true ? (
        <Lock aria-hidden className="size-icon-chip shrink-0" />
      ) : (
        <Eye aria-hidden className="size-icon-chip shrink-0" />
      )}
      <span className="truncate">
        {screen.hidden === true ? `${screen.app} · title hidden` : screenLabel(screen)}
      </span>
    </span>
  );
}

/** Under the composer: what the next message will carry of the person's screen. */
export function SendsLine({ preview }: { preview: ScreenContext | undefined }) {
  return (
    <span data-testid="companion-sends" className="px-2 pb-0.5 text-meta text-subtle">
      {preview?.hidden === true ? `Sends ${preview.app}, title hidden` : "Sends what you're in"}
    </span>
  );
}
