import { Button } from "@/components/ui/button";

import { excerpt } from "./companion-model";
import { AWAY_LINES, type AwaySummary } from "./companion-nudges";

const clock = (at: number): string => {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};

const TONE_WORDS = {
  needs: "Needs you",
  failed: "Failed",
  done: "Done",
  reply: "Replied",
} as const;

/**
 * What changed while the person was away, as one card out of the icon: asks first, then what
 * failed, finished or replied, each with its workspace when it follows several.
 */
export function AwayCard({
  away,
  onDismiss,
  onAnswer,
  onOpen,
}: {
  away: AwaySummary;
  onDismiss: () => void;
  onAnswer: (key: string) => void;
  onOpen: () => void;
}) {
  const shown = away.lines.slice(0, AWAY_LINES);
  const more = away.lines.length - shown.length;
  const ask = away.lines.find((line) => line.tone === "needs");
  return (
    <section
      data-testid="companion-away"
      aria-label="While you were away"
      className="companion-glass companion-drop flex w-75 max-w-full flex-col gap-2 px-3 py-2.5 text-body"
    >
      <header className="flex items-baseline gap-2 text-meta font-semibold text-muted-foreground">
        <span>While you were away</span>
        <span className="ml-auto font-normal text-subtle tabular-nums">
          {clock(away.since)}–{clock(away.until)}
        </span>
      </header>
      <ul className="flex flex-col gap-1">
        {shown.map((line) => (
          <li
            key={line.key}
            data-testid="companion-away-line"
            data-tone={line.tone}
            className="flex items-baseline gap-2 text-meta leading-snug"
          >
            <span
              aria-hidden
              data-tone={line.tone}
              className="companion-away-dot size-1.75 shrink-0 translate-y-[-1px] rounded-full"
            />
            <span className="sr-only">{TONE_WORDS[line.tone]}:</span>
            {line.workspace !== undefined && (
              <span className="w-16 shrink-0 truncate text-subtle">{line.workspace}</span>
            )}
            <span className="min-w-0">{excerpt(line.text, 90)}</span>
          </li>
        ))}
        {more > 0 && <li className="text-meta text-subtle">and {more} more</li>}
      </ul>
      <div className="flex gap-1.5">
        {ask !== undefined ? (
          <Button size="xs" data-testid="companion-away-answer" onClick={() => onAnswer(ask.key)}>
            Answer the ask
          </Button>
        ) : (
          <Button size="xs" data-testid="companion-away-open" onClick={onOpen}>
            Open
          </Button>
        )}
        <Button
          size="xs"
          variant="outline"
          data-testid="companion-away-dismiss"
          onClick={onDismiss}
        >
          Dismiss
        </Button>
      </div>
    </section>
  );
}
