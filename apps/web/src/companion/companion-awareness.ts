import {
  companionAmbientOn,
  companionHiddenAppsOf,
  companionLookModeOf,
  type CompanionLook,
  type CompanionLookMode,
  type ScreenContext,
} from "@gram/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { useServerSettings } from "@/settings-sync/store";

import { desktopCompanion } from "./desktop-companion";

const ALLOWED_MAX = 200;

export interface AwarenessState {
  /** Threads the person allowed "look at this" in, from its card. Kept. */
  readonly allowed: readonly string[];
  /** A capture is under way: the icon and the header show it. Not kept. */
  readonly looking: boolean;
  /** Bumped by the header's "Look at this"; the composer answers it. Not kept. */
  readonly asked: number;
  allow(threadId: string): void;
  setLooking(looking: boolean): void;
  ask(): void;
}

export const useAwareness = create<AwarenessState>()(
  persist(
    (set) => ({
      allowed: [],
      looking: false,
      asked: 0,
      allow: (threadId) =>
        set((s) => ({
          allowed: [...s.allowed.filter((each) => each !== threadId), threadId].slice(-ALLOWED_MAX),
        })),
      setLooking: (looking) => set({ looking }),
      ask: () => set((s) => ({ asked: s.asked + 1 })),
    }),
    {
      name: "gram.companion.look",
      version: 1,
      storage: createJSONStorage(() => globalThis.localStorage),
      partialize: ({ allowed }) => ({ allowed }),
    },
  ),
);

/** The person's awareness settings, read the way the server defaults them. */
export function useAwarenessSettings(): {
  readonly ambient: boolean;
  readonly look: CompanionLookMode;
  readonly hidden: readonly string[];
} {
  const settings = useServerSettings((s) => s.settings);
  return settings === undefined
    ? { ambient: false, look: "off", hidden: [] }
    : {
        ambient: companionAmbientOn(settings),
        look: companionLookModeOf(settings),
        hidden: companionHiddenAppsOf(settings),
      };
}

/** What a press of "look at this" does: nothing, ask with a card, or capture now. */
export const lookDecision = (
  mode: CompanionLookMode,
  allowedHere: boolean,
): "off" | "ask" | "go" =>
  mode === "off" ? "off" : mode === "allow" || allowedHere ? "go" : "ask";

/** The person's words ask the companion to look at their screen. */
export const asksToLook = (text: string): boolean =>
  /\b(look at (this|that|my screen|the screen|what i'?m (doing|looking at|in))|see my screen|what am i looking at)\b/iu.test(
    text,
  );

/** This shell can tell the companion what the person is in, and capture it when asked. */
export const canSee = (): boolean => desktopCompanion()?.focused !== undefined;
export const canLook = (): boolean => desktopCompanion()?.look !== undefined;

/** What the person is in now, for the message they are sending; nothing when it can't tell. */
export async function screenNow(hidden: readonly string[]): Promise<ScreenContext | undefined> {
  const focused = desktopCompanion()?.focused;
  if (focused === undefined) return undefined;
  try {
    return await focused(hidden);
  } catch (error) {
    console.error("companion: focused", error);
    return undefined;
  }
}

/** One picture, with the looking mark shown for as long as it takes. */
export async function lookNow(hidden: readonly string[]): Promise<CompanionLook> {
  const look = desktopCompanion()?.look;
  if (look === undefined) return { ok: false, reason: "unsupported" };
  useAwareness.getState().setLooking(true);
  try {
    return await look({ hidden: [...hidden] });
  } catch (error) {
    console.error("companion: look", error);
    return { ok: false, reason: "failed" };
  } finally {
    useAwareness.getState().setLooking(false);
  }
}

const NOT_LOOKING: Record<Exclude<CompanionLook, { ok: true }>["reason"], string> = {
  none: "No window to look at.",
  hidden: "That app is on your hidden list, so no picture was taken.",
  offscreen: "That window isn't on screen.",
  permission: "Gram needs Screen Recording permission in System Settings to look.",
  unsupported: "Looking isn't available on this desktop yet.",
  failed: "Couldn't take the picture.",
};

/** Why there is no picture, in words. */
export const notLookingWords = (look: Exclude<CompanionLook, { ok: true }>): string =>
  NOT_LOOKING[look.reason];

/** A capture as a file to attach, named after what it shows. */
export const captureFile = (look: Extract<CompanionLook, { ok: true }>): File => {
  const label = (look.title === undefined ? look.app : `${look.app} — ${look.title}`)
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return new File([look.png.slice()], `${label === "" ? "Screen" : label}.png`, {
    type: "image/png",
  });
};
