import { useSyncExternalStore, type SyntheticEvent } from "react";

import { DrawnCheck } from "@/motion/drawn-check";
import { useMotionLevel } from "@/motion/level";

let touched: { row: string; at: number } | undefined;

const TOUCH_WINDOW_MS = 5000;

/** How long "Saved" stays. */
export const SAVED_SHOW_MS = 1600;

const FADE_MS = 200;

let saved: { row: string; seq: number } | undefined;
let seq = 0;
const listeners = new Set<() => void>();

/** Marks `row` as the one the next save belongs to. */
export function touchRow(row: string): void {
  touched = { row, at: Date.now() };
}

/**
 * The row a save asked for now belongs to, if one was touched recently; call it as the save starts,
 * then `markSaved` with what it returns once the save succeeds.
 */
export function claimTouchedRow(): string | undefined {
  const row =
    touched !== undefined && Date.now() - touched.at < TOUCH_WINDOW_MS ? touched.row : undefined;
  touched = undefined;
  return row;
}

const notify = () => {
  for (const listener of listeners) listener();
};

/** Says "Saved" beside `row` for `SAVED_SHOW_MS`; nothing for a save no row asked for. */
export function markSaved(row: string | undefined): void {
  if (row === undefined) return;
  const mine = ++seq;
  saved = { row, seq: mine };
  notify();
  setTimeout(() => {
    if (saved?.seq !== mine) return;
    saved = undefined;
    notify();
  }, SAVED_SHOW_MS);
}

/** Says "Saved" beside the row last touched, for a setting stored on this computer at once. */
export function markTouchedSaved(): void {
  markSaved(claimTouchedRow());
}

/** Handlers for a row's element that mark it touched. */
export function touchHandlers(row: string) {
  const touch = (_event: SyntheticEvent) => touchRow(row);
  return {
    onClickCapture: touch,
    onInputCapture: touch,
    onChangeCapture: touch,
    onKeyDownCapture: touch,
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function useSaved(row: string) {
  return useSyncExternalStore(
    subscribe,
    () => (saved?.row === row ? saved : undefined),
    () => undefined,
  );
}

const fadeInAndOut = (mark: HTMLElement | null) => {
  const fade = FADE_MS / SAVED_SHOW_MS;
  mark?.animate?.({ opacity: [0, 1, 1, 0], offset: [0, fade, 1 - fade, 1] }, SAVED_SHOW_MS);
};

/**
 * A brief ✓ Saved beside a setting whose change was just stored. The check draws itself under Full
 * motion, fades in under Reduced and simply shows under Off; it fades out the same way.
 */
export function SavedMark({ row }: { row: string }) {
  const shown = useSaved(row);
  const level = useMotionLevel();
  return (
    <span aria-live="polite" className="inline-flex">
      {shown !== undefined && (
        <span
          key={shown.seq}
          ref={level === "off" ? undefined : fadeInAndOut}
          data-testid="setting-saved"
          className="inline-flex items-center gap-0.5 text-meta text-success-text"
        >
          <DrawnCheck className="size-icon-row" />
          Saved
        </span>
      )}
    </span>
  );
}
