import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { DEFAULT_MEETING_APPS, readDnd, type DoNotDisturb } from "./companion-nudges";

/** A meeting-app list as kept: trimmed, lower-cased, each once, at most 30. */
export function readMeetingApps(apps: readonly unknown[]): readonly string[] {
  const kept = apps
    .filter((each): each is string => typeof each === "string")
    .map((each) => each.trim().toLowerCase())
    .filter((each) => each !== "" && each.length <= 80);
  return [...new Set(kept)].slice(0, 30);
}

export interface QuietState {
  /** Do not disturb: no drops and no notifications until it ends; urgent items wait. */
  readonly dnd: DoNotDisturb;
  /** The window classes of the meeting apps the companion keeps quiet for, lower-cased. */
  readonly meetingApps: readonly string[];
  /** Hold drops while the screen is shared or recorded. */
  readonly whileSharing: boolean;
  setWhileSharing(on: boolean): void;
  setDnd(dnd: DoNotDisturb): void;
  setMeetingApps(apps: readonly unknown[]): void;
}

/**
 * The companion's quiet, kept across launches apart from its main store so the app's first paint
 * doesn't carry it: only the companion's own (lazily loaded) code reads it.
 */
export const useQuietStore = create<QuietState>()(
  persist(
    (set) => ({
      dnd: undefined,
      meetingApps: DEFAULT_MEETING_APPS,
      whileSharing: true,
      setWhileSharing: (whileSharing) => set({ whileSharing }),
      setDnd: (dnd) => set({ dnd }),
      setMeetingApps: (apps) => set({ meetingApps: readMeetingApps(apps) }),
    }),
    {
      name: "gram.companion.quiet",
      version: 1,
      storage: createJSONStorage(() => globalThis.localStorage),
      partialize: ({ dnd, meetingApps, whileSharing }) => ({ dnd, meetingApps, whileSharing }),
      merge: (stored, current) => {
        const { dnd, meetingApps, whileSharing } = (stored ?? {}) as {
          dnd?: unknown;
          meetingApps?: unknown;
          whileSharing?: unknown;
        };
        return {
          ...current,
          dnd: readDnd(dnd),
          whileSharing: whileSharing !== false,
          meetingApps: Array.isArray(meetingApps)
            ? readMeetingApps(meetingApps)
            : current.meetingApps,
        };
      },
    },
  ),
);
