import { screenLabel, type ScreenContext } from "@gram/contracts";
import { Eye, Lock, X } from "lucide-react";

import { Button } from "@/components/ui/button";

import { canLook, canSee, useAwareness, useAwarenessSettings } from "./companion-awareness";
import { CompanionGlyph, CompanionIcon } from "./companion-glyphs";

const lookable = (seen: ScreenContext | undefined): seen is ScreenContext =>
  seen !== undefined && seen.hidden !== true;

/**
 * Whether the top row shows the look icon: while a capture runs, or when looking is on and the
 * window the person is in can be looked at. Where the companion may not read what they are in, it
 * can't tell, and shows it whenever looking is on.
 */
export function useLookShown(): boolean {
  const { look, ambient } = useAwarenessSettings();
  const looking = useAwareness((s) => s.looking);
  const seen = useAwareness((s) => s.seen);
  if (look === "off" || !canLook()) return false;
  if (looking || !(ambient && canSee())) return true;
  return lookable(seen);
}

/** The top row's look icon, or its looking mark while a capture runs. */
export function LookIcon() {
  const looking = useAwareness((s) => s.looking);
  const ask = useAwareness((s) => s.ask);
  const seen = useAwareness((s) => s.seen);
  return looking ? (
    <span
      role="status"
      aria-label="Looking…"
      title="Looking…"
      data-testid="companion-looking"
      className="grid size-6 shrink-0 place-items-center text-primary"
    >
      <CompanionGlyph kind="capture" live />
    </span>
  ) : (
    <CompanionIcon
      kind="capture"
      label={`Look at ${lookable(seen) ? screenLabel(seen) : "this"}`}
      testId="companion-look"
      onClick={ask}
    />
  );
}

/** The card the first look in a thread asks with. */
export function LookAsk({
  label,
  waiting,
  keep,
  onAnswer,
}: {
  label: string | undefined;
  /** A message waits on the answer. */
  waiting: boolean;
  /** Pictures stay with the thread rather than going after their turn. */
  keep: boolean;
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
        Takes one picture of that window alone, for you to check before it goes
        {waiting ? " with your message" : ""}.{" "}
        {keep
          ? "It stays with this thread until you delete the thread."
          : "It's deleted once the agent's turn ends."}{" "}
        The companion and other windows are never in it.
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

/** Under the composer: what the next message will carry of the person's screen, and a way out. */
export function SendsLine({
  preview,
  skipped,
  onSkip,
}: {
  preview: ScreenContext | undefined;
  skipped: boolean;
  onSkip: () => void;
}) {
  const what =
    preview === undefined
      ? "what you're in"
      : preview.hidden === true
        ? `${preview.app}, title hidden`
        : screenLabel(preview);
  return (
    <span
      data-testid="companion-sends"
      className="flex min-w-0 items-center gap-1 px-2 pb-0.5 text-meta text-subtle"
    >
      <span className="min-w-0 truncate">
        {skipped ? "Not sending what you're in this time" : `Sends ${what}`}
      </span>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="h-5 shrink-0 px-1"
        data-testid="companion-sends-skip"
        onClick={onSkip}
      >
        {skipped ? "Send it" : "Not this time"}
      </Button>
    </span>
  );
}

/** Under the composer once the person allowed looks in this thread: how to take that back. */
export function AllowedLine({ onStop }: { onStop: () => void }) {
  return (
    <span
      data-testid="companion-look-allowed"
      className="flex items-center gap-1 px-2 pb-0.5 text-meta text-subtle"
    >
      Looks allowed in this thread
      <Button type="button" size="xs" variant="ghost" className="h-5 px-1" onClick={onStop}>
        Stop
      </Button>
    </span>
  );
}
