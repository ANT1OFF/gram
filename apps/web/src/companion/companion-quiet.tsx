import type { CompanionPointer, CompanionSurroundings } from "@gram/contracts/desktop-bridge";
import { Check } from "lucide-react";
import { useState } from "react";
import { create } from "zustand";

import { useSubscription } from "@/lib/effects";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

import {
  CALM,
  dndFor,
  dndOn,
  fades,
  quietReason,
  type DndChoice,
  type DoNotDisturb,
  type QuietReason,
} from "./companion-nudges";
import { useQuietStore } from "./companion-quiet-store";
import { useCompanion } from "./companion-store";
import { desktopCompanion } from "./desktop-companion";

const calmAround: CompanionSurroundings = { ...CALM };

/** What the shell last said about the desktop around the companion window; unknown until then. */
export const useAround = create<{ readonly around: CompanionSurroundings | undefined }>()(() => ({
  around: undefined,
}));

/**
 * What the desktop around the companion window is doing, `undefined` while the shell hasn't said
 * yet (the window just opened or reloaded), which reads as quiet; calm where nothing is watched.
 */
export function useSurroundings(windowed: boolean): CompanionSurroundings | undefined {
  const listens = windowed && desktopCompanion()?.onSurroundings !== undefined;
  const around = useAround((s) => s.around);
  useSubscription(() => {
    if (!listens) return undefined;
    useAround.setState({ around: undefined });
    const stop = desktopCompanion()?.onSurroundings?.((next) =>
      useAround.setState({ around: next }),
    );
    return () => {
      stop?.();
      useAround.setState({ around: undefined });
    };
  }, [listens]);
  return listens ? around : calmAround;
}

const DND_TICK_MS = 15_000;

function useDndClock(dnd: DoNotDisturb): number {
  return useNow(dnd !== undefined && dnd.until !== "off", undefined, DND_TICK_MS);
}

/** The hint's words for do not disturb while it is on: "until 15:32". */
export function useDndWords(): string | undefined {
  const dnd = useQuietStore((s) => s.dnd);
  return dndWords(dnd, useDndClock(dnd));
}

/** Why the companion keeps its drops to itself now, or nothing. */
export function useQuiet(around: CompanionSurroundings | undefined): QuietReason | undefined {
  const dnd = useQuietStore((s) => s.dnd);
  const meetingApps = useQuietStore((s) => s.meetingApps);
  const whileSharing = useQuietStore((s) => s.whileSharing);
  const now = useDndClock(dnd);
  const seen = around === undefined || whileSharing ? around : { ...around, sharing: false };
  return quietReason(seen, dnd, meetingApps, now);
}

/** Tells the tray the companion's quiet, and takes the tray's do-not-disturb picks. */
export function useTrayQuiet(windowed: boolean, waiting: number): void {
  const dnd = useQuietStore((s) => s.dnd);
  const now = useDndClock(dnd);
  const on = dndOn(dnd, now);
  const until = on ? dnd?.until : undefined;
  useSubscription(() => {
    if (!windowed) return undefined;
    desktopCompanion()?.setQuiet?.({ dnd: until, waiting });
    return undefined;
  }, [windowed, until, waiting]);
  useSubscription(() => {
    if (!windowed) return undefined;
    return desktopCompanion()?.onDoNotDisturb?.((choice) => pickDnd(choice));
  }, [windowed]);
}

export const pickDnd = (choice: DndChoice): void =>
  useQuietStore.getState().setDnd(dndFor(choice, Date.now()));

/**
 * The icon steps back while the pointer passes near it and nothing is urgent or open: it fades and
 * lets clicks through to the window below, until the pointer rests on it.
 */
export function useFade(
  windowed: boolean,
  urgent: boolean,
  open: boolean,
  hidden = false,
): boolean {
  const [pointer, setPointer] = useState<CompanionPointer>({ near: false, rested: false });
  useSubscription(() => {
    if (!windowed) return undefined;
    return desktopCompanion()?.onPointer?.(setPointer);
  }, [windowed]);
  const faded =
    windowed &&
    fades({ near: pointer.near, restedMs: pointer.rested ? Infinity : 0, urgent, open });
  useSubscription(() => {
    if (!windowed) return undefined;
    desktopCompanion()?.passThrough?.(faded || hidden);
    return undefined;
  }, [windowed, faded, hidden]);
  return faded;
}

const DND_CHOICES: readonly { readonly choice: DndChoice; readonly label: string }[] = [
  { choice: "30m", label: "For 30 minutes" },
  { choice: "1h", label: "For 1 hour" },
  { choice: "morning", label: "Until 08:00 tomorrow" },
  { choice: "off-until-turned-off", label: "Until I turn it off" },
];

const clock = (at: number): string => {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};

/** "until 15:32", "until tomorrow 08:00", "until you turn it off". */
export function dndWords(dnd: DoNotDisturb, now: number): string | undefined {
  if (!dndOn(dnd, now) || dnd === undefined) return undefined;
  if (dnd.until === "off") return "until you turn it off";
  const day = new Date(dnd.until).toDateString() === new Date(now).toDateString();
  return day ? `until ${clock(dnd.until)}` : `until tomorrow ${clock(dnd.until)}`;
}

/** Do not disturb and notifications, at the top of the menu a right-click opens. */
export function QuietControls({ waiting }: { waiting: number }) {
  const dnd = useQuietStore((s) => s.dnd);
  const pings = useCompanion((s) => s.pings);
  const meetingApps = useQuietStore((s) => s.meetingApps);
  const whileSharing = useQuietStore((s) => s.whileSharing);
  const setWhileSharing = useQuietStore((s) => s.setWhileSharing);
  const setMeetingApps = useQuietStore((s) => s.setMeetingApps);
  const watched = useAround((s) => s.around?.watched === true);
  const now = useDndClock(dnd);
  const words = dndWords(dnd, now);
  return (
    <div className="flex flex-col gap-1 text-meta" data-testid="companion-dnd">
      <span id="companion-dnd-label" className="flex items-baseline justify-between gap-2">
        <span>Do not disturb</span>
        {words !== undefined && (
          <span className="text-subtle" data-testid="companion-dnd-until">
            {words}
            {waiting > 0 ? ` · ${waiting} waiting` : ""}
          </span>
        )}
      </span>
      <div role="group" aria-labelledby="companion-dnd-label" className="flex flex-col">
        {DND_CHOICES.map(({ choice, label }) => (
          <button
            key={choice}
            type="button"
            data-testid="companion-dnd-choice"
            data-choice={choice}
            onClick={() => pickDnd(choice)}
            className="flex min-h-7 items-center rounded-xs px-1.5 text-left hover:bg-surface-2"
          >
            {label}
          </button>
        ))}
        {words !== undefined && (
          <button
            type="button"
            data-testid="companion-dnd-end"
            onClick={() => pickDnd("end")}
            className="flex min-h-7 items-center rounded-xs px-1.5 text-left font-medium hover:bg-surface-2"
          >
            Turn off
          </button>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={pings}
        data-testid="companion-pings"
        onClick={() => useCompanion.setState({ pings: !pings })}
        className="flex min-h-7 items-center gap-2 rounded-xs px-1.5 text-left hover:bg-surface-2"
      >
        <Check
          aria-hidden
          className={cn("size-icon-chip shrink-0", pings ? "text-primary" : "invisible")}
        />
        <span>Notify me when something needs me</span>
      </button>
      <button
        type="button"
        role="switch"
        aria-checked={whileSharing}
        data-testid="companion-while-sharing"
        onClick={() => setWhileSharing(!whileSharing)}
        className="flex min-h-7 items-center gap-2 rounded-xs px-1.5 text-left hover:bg-surface-2"
      >
        <Check
          aria-hidden
          className={cn("size-icon-chip shrink-0", whileSharing ? "text-primary" : "invisible")}
        />
        <span>Quiet while the screen is shared</span>
      </button>
      {!watched && (
        <p className="px-1.5 text-subtle" data-testid="companion-quiet-unwatched">
          Gram can't see screen sharing, fullscreen or open apps here, so only Do not disturb keeps
          it quiet.
        </p>
      )}
      <label className="flex flex-col gap-1 px-1.5">
        <span className="text-muted-foreground">Quiet while these apps are open</span>
        <input
          type="text"
          data-testid="companion-meeting-apps"
          defaultValue={meetingApps.join(", ")}
          spellCheck={false}
          onBlur={(event) => setMeetingApps(event.target.value.split(","))}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          className="h-7 rounded-xs border border-edge bg-transparent px-1.5 font-mono text-meta"
        />
      </label>
    </div>
  );
}
