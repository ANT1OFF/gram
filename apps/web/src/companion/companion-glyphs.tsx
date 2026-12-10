import type { Ref } from "react";

import { Hint } from "@/components/hint";
import { cn } from "@/lib/utils";

/** What the companion can show beside its top line, each only while it is relevant. */
export type CompanionGlyphKind =
  | "activity"
  | "focus"
  | "nudge"
  | "capture"
  | "ask"
  | "approval"
  | "attach"
  | "panel"
  | "reply"
  | "screen"
  | "working";

/** A glyph's mark: `needs` is the amber needs-you dot, `new` a neutral one for something unseen. */
export type CompanionGlyphMark = "needs" | "new";

const GRID: Record<CompanionGlyphKind, readonly string[]> = {
  activity: ["...#.", ".#.#.", ".###.", "#####", "#####"],
  focus: [".###.", "#...#", "#.#.#", "#...#", ".###."],
  nudge: ["..#..", "..#..", "##.##", "..#..", "..#.."],
  capture: ["##.##", "#...#", "..#..", "#...#", "##.##"],
  ask: [".###.", "....#", "..##.", ".....", "..#.."],
  approval: [".....", "....#", "...#.", "#.#..", ".#..."],
  attach: ["...##", "..#.#", ".#.#.", "#.#..", "##..."],
  panel: ["#####", "#..##", "#..##", "#..##", "#####"],
  reply: [".###.", "#...#", "#...#", ".###.", "#...."],
  screen: [".....", ".###.", "#.#.#", ".###.", "....."],
  working: [".###.", "#...#", "#...#", "#...#", ".###."],
};

const BREATH_MS = 1200;

const DELAY: Partial<Record<CompanionGlyphKind, (x: number, y: number) => number>> = {
  working: (x, y) => Math.round(((Math.atan2(y - 2, x - 2) + Math.PI) / (2 * Math.PI)) * BREATH_MS),
};

const PITCH = 3;
const EDGE = 2;
const MARK_CELL = 4;

/**
 * One of the companion's glyphs: lit dots on a 5×5 grid whose unlit dots stay as a faint ghost.
 * With a mark the grid's top-right dot becomes the badge; `live` lets Activity's columns breathe
 * and Working's ring fade round in turn, opacity only and only where motion is on.
 */
export function CompanionGlyph({
  kind,
  mark,
  live = false,
  className,
}: {
  kind: CompanionGlyphKind;
  mark?: CompanionGlyphMark | undefined;
  live?: boolean | undefined;
  className?: string | undefined;
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden
      data-kind={kind}
      data-live={live || undefined}
      data-mark={mark}
      className={cn("companion-glyph size-4 shrink-0 overflow-visible", className)}
    >
      {GRID[kind].flatMap((row, y) =>
        [...row].map((cell, x) => {
          const cx = EDGE + x * PITCH;
          const cy = EDGE + y * PITCH;
          if (mark !== undefined && y === 0 && x === MARK_CELL)
            return (
              <circle key={`${x}${y}`} className="companion-glyph-mark" cx={cx} cy={cy} r={1.5} />
            );
          return cell === "#" ? (
            <circle
              key={`${x}${y}`}
              className="companion-glyph-on"
              style={
                live
                  ? { animationDelay: `${DELAY[kind]?.(x, y) ?? x * 140 - y * 60}ms` }
                  : undefined
              }
              cx={cx}
              cy={cy}
              r={1}
            />
          ) : (
            <circle key={`${x}${y}`} className="companion-glyph-ghost" cx={cx} cy={cy} r={0.75} />
          );
        }),
      )}
    </svg>
  );
}

/**
 * A companion glyph as a button with its words on hover: the shape for the icons that appear in
 * the top line only while they have something to show.
 */
export function CompanionIcon({
  kind,
  label,
  mark,
  live,
  pressed,
  onClick,
  testId,
  ref,
  className,
}: {
  kind: CompanionGlyphKind;
  /** Its accessible name and hover words, as "2 asks" or "Show activity". */
  label: string;
  mark?: CompanionGlyphMark | undefined;
  live?: boolean | undefined;
  /** For an icon that opens a panel: whether that panel is open now. */
  pressed?: boolean | undefined;
  onClick: () => void;
  testId?: string;
  ref?: Ref<HTMLButtonElement>;
  className?: string;
}) {
  return (
    <Hint
      label={label}
      side="bottom"
      render={
        <button
          ref={ref}
          type="button"
          aria-label={label}
          aria-pressed={pressed}
          data-testid={testId}
          data-mark={mark}
          data-live={live === true || undefined}
          onClick={onClick}
          className={cn(
            "companion-icon grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-surface-2 hover:text-foreground focus-visible:focus-ring aria-pressed:bg-surface-2 aria-pressed:text-foreground data-[mark]:text-foreground",
            className,
          )}
        />
      }
    >
      <CompanionGlyph kind={kind} mark={mark} live={live === true} />
    </Hint>
  );
}
