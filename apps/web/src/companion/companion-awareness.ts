import {
  companionAmbientOn,
  companionHiddenAppsOf,
  companionKeepsCaptures,
  companionLookModeOf,
  MAX_ATTACHMENT_BYTES,
  type Attachment,
  type CompanionLook,
  type CompanionLookMode,
  type ScreenContext,
  type ThreadId,
} from "@gram/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import type { Api } from "@/api/types";
import { toBase64 } from "@/composer/attachments";
import { useMountEffect } from "@/lib/effects";
import { useServerSettings } from "@/settings-sync/store";

import { desktopCompanion } from "./desktop-companion";

const ALLOWED_MAX = 200;

export interface AwarenessState {
  /** Threads the person allowed "look at this" in, from its card. Kept. */
  readonly allowed: readonly string[];
  /** A capture is under way: the avatar and the top row show it. Not kept. */
  readonly looking: boolean;
  /** Bumped by the top row's look icon; the composer answers it. Not kept. */
  readonly asked: number;
  /** What the person was in when the composer last asked, which the look icon shows for. Not kept. */
  readonly seen: ScreenContext | undefined;
  allow(threadId: string): void;
  /** Takes back the allow given in `threadId`, or in every thread. */
  forget(threadId?: string): void;
  setLooking(looking: boolean): void;
  ask(): void;
  setSeen(seen: ScreenContext | undefined): void;
}

export const useAwareness = create<AwarenessState>()(
  persist(
    (set) => ({
      allowed: [],
      looking: false,
      asked: 0,
      seen: undefined,
      allow: (threadId) =>
        set((s) => ({
          allowed: [...s.allowed.filter((each) => each !== threadId), threadId].slice(-ALLOWED_MAX),
        })),
      forget: (threadId) =>
        set((s) => ({
          allowed: threadId === undefined ? [] : s.allowed.filter((each) => each !== threadId),
        })),
      setLooking: (looking) => set({ looking }),
      ask: () => set((s) => ({ asked: s.asked + 1 })),
      setSeen: (seen) => set({ seen }),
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
  readonly keep: boolean;
} {
  const settings = useServerSettings((s) => s.settings);
  return settings === undefined
    ? { ambient: false, look: "off", hidden: [], keep: false }
    : {
        ambient: companionAmbientOn(settings),
        look: companionLookModeOf(settings),
        hidden: companionHiddenAppsOf(settings),
        keep: companionKeepsCaptures(settings),
      };
}

const told = (settings: ReturnType<typeof useServerSettings.getState>["settings"]) =>
  settings === undefined
    ? undefined
    : {
        ambient: companionAmbientOn(settings),
        look: companionLookModeOf(settings),
        hidden: [...companionHiddenAppsOf(settings)],
      };

/**
 * Tells the shell the person's awareness settings as they load and change, which it holds and
 * applies, and takes back every thread's allow when the look mode changes.
 */
export function useAwarenessSync() {
  useMountEffect(() => {
    const tell = (settings: ReturnType<typeof useServerSettings.getState>["settings"]) => {
      const now = told(settings);
      const companion = desktopCompanion();
      if (now !== undefined && companion?.isWindow === true) companion.setAwareness?.(now);
    };
    tell(useServerSettings.getState().settings);
    return useServerSettings.subscribe((state, before) => {
      if (state.settings === before.settings) return;
      tell(state.settings);
      const mode = state.settings === undefined ? undefined : companionLookModeOf(state.settings);
      const was = before.settings === undefined ? undefined : companionLookModeOf(before.settings);
      if (was !== undefined && mode !== was) useAwareness.getState().forget();
    });
  });
}

/** What a press of "look at this" does: nothing, ask with a card, or capture now. */
export const lookDecision = (
  mode: CompanionLookMode,
  allowedHere: boolean,
): "off" | "ask" | "go" =>
  mode === "off" ? "off" : mode === "allow" || allowedHere ? "go" : "ask";

const LOOK_ASK =
  /^(?:(?:hey|ok|okay)[,\s]+)?(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?(?:take\s+a\s+)?(?:look\s+at|see|check(?:\s+out)?)\s+(?:this|that|my\s+screen|the\s+screen|what\s+i'?m\s+(?:looking\s+at|doing|in))(?:\s*,?\s*please)?[\s.!?]*$/iu;
const WHAT_AM_I = /^what\s+am\s+i\s+looking\s+at[\s.!?]*$/iu;

/**
 * The person's whole message is a request to look at their screen ("can you look at this?"), not
 * a sentence that only contains the words ("look at this error: …").
 */
export const asksToLook = (text: string): boolean => {
  const words = text.trim().replace(/[’`]/g, "'");
  return LOOK_ASK.test(words) || WHAT_AM_I.test(words);
};

/** This shell can tell the companion what the person is in, and capture it when asked. */
export const canSee = (): boolean => {
  const companion = desktopCompanion();
  return companion?.isWindow === true && companion.focused !== undefined;
};
export const canLook = (): boolean => {
  const companion = desktopCompanion();
  return companion?.isWindow === true && companion.look !== undefined;
};

/**
 * What the person is in now, for the message they are sending or (`forLook`) the card asking to
 * look at it; nothing when it can't tell.
 */
export async function screenNow(forLook = false): Promise<ScreenContext | undefined> {
  const companion = desktopCompanion();
  if (companion?.isWindow !== true || companion.focused === undefined) return undefined;
  try {
    return await companion.focused(forLook ? { forLook } : undefined);
  } catch (error) {
    console.error("companion: focused", error);
    return undefined;
  }
}

/** One picture, asked for by `trigger`, with the looking mark shown for as long as it takes. */
export async function lookNow(
  trigger: "control" | "message",
  expect?: string,
  unasked = false,
): Promise<CompanionLook> {
  const look = desktopCompanion()?.look;
  if (look === undefined || !canLook()) return { ok: false, reason: "unsupported" };
  useAwareness.getState().setLooking(true);
  try {
    return await look({
      trigger,
      ...(expect === undefined ? {} : { expect }),
      ...(unasked ? { unasked: true as const } : {}),
    });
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
  off: "Look at this is off in Settings.",
  unasked: "Press Look at this to take a picture.",
  ask: "Look at this asks first in each thread.",
  changed: "You switched windows, so no picture was taken. Ask again.",
  failed: "Couldn't take the picture.",
};

/** Why there is no picture, in words. */
export const notLookingWords = (look: Exclude<CompanionLook, { ok: true }>): string =>
  NOT_LOOKING[look.reason];

const CAPTURE_MAX_BYTES = Math.floor(MAX_ATTACHMENT_BYTES * 0.9);

const smaller = async (png: Uint8Array, bytes: number): Promise<Blob> => {
  const original = new Blob([png.slice()], { type: "image/png" });
  if (bytes <= CAPTURE_MAX_BYTES) return original;
  const bitmap = await createImageBitmap(original);
  const factor = Math.sqrt(CAPTURE_MAX_BYTES / bytes) * 0.9;
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.floor(bitmap.width * factor)),
    Math.max(1, Math.floor(bitmap.height * factor)),
  );
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.convertToBlob({ type: "image/png" });
};

/** A capture as a file to attach, named after what it shows, made smaller when it is too large. */
export const captureFile = async (look: Extract<CompanionLook, { ok: true }>): Promise<File> => {
  const label = (look.title === undefined ? look.app : `${look.app} — ${look.title}`)
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  const blob = await smaller(look.png, look.png.byteLength);
  return new File([blob], `${label === "" ? "Screen" : label}.png`, { type: "image/png" });
};

/** Uploads a capture as one, which the server keeps apart and deletes after its turn. */
export const attachCapture = async (
  api: Pick<Api, "uploadAttachment">,
  threadId: ThreadId,
  file: File,
): Promise<Attachment> =>
  api.uploadAttachment(
    { threadId },
    {
      name: file.name,
      mediaType: file.type,
      data: toBase64(new Uint8Array(await file.arrayBuffer())),
      capture: true,
    },
  );
