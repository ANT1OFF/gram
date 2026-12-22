import { speakRepliesOn, type ThreadId } from "@gram/contracts";
import { useRef, type DragEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";

import { useExternalSync, useLatest } from "@/lib/effects";
import { onClock } from "@/motion/spin";
import { useServerSettings } from "@/settings-sync/store";

import type { AvatarState } from "./companion-model";
import type { QuietReason } from "./companion-nudges";
import { useCompanion } from "./companion-store";
import { hush, speak, spokenReply, useCompanionMic } from "./companion-voice";

const STATE_WORDS: Record<AvatarState, string> = {
  idle: "Gram",
  working: "Gram is working",
  needs: "Gram is waiting for you",
  reply: "Gram replied",
  error: "Gram: something failed",
};

const QUIET_WORDS: Record<QuietReason, string> = {
  dnd: "do not disturb",
  sharing: "quiet while sharing",
  meeting: "quiet during meeting",
  fullscreen: "quiet",
  unknown: "quiet",
};

/** Counts surfaced aloud on the companion button so visible badges and unread results match screen readers. */
export interface AvatarCountSummary {
  readonly asking: number;
  readonly stuck: number;
  readonly waiting: number;
  readonly unreadReplies: number;
  readonly unreadDone: number;
}

const EMPTY_COUNTS: AvatarCountSummary = {
  asking: 0,
  stuck: 0,
  waiting: 0,
  unreadReplies: 0,
  unreadDone: 0,
};

/** Human-readable count of unread completions, used by the button label, hover hint and top line. */
export function unreadCountPhrase(unreadReplies: number, unreadDone: number): string | undefined {
  const total = unreadReplies + unreadDone;
  if (total === 0) return undefined;
  if (unreadDone === 0) return total === 1 ? "1 reply ready" : `${total} replies ready`;
  return total === 1 ? "1 result ready" : `${total} results ready`;
}

/**
 * Accessible name for the companion button: preserves approval priority while also naming unread
 * completions, and replaces private tool or status wording with generic text while quiet or sharing.
 */
export function avatarAccessibleLabel({
  state,
  asks,
  label,
  open,
  counts = EMPTY_COUNTS,
  quiet,
}: {
  readonly state: AvatarState;
  readonly asks: boolean;
  readonly label: string | undefined;
  readonly open: boolean;
  readonly counts?: AvatarCountSummary | undefined;
  readonly quiet?: QuietReason | undefined;
}): string {
  const parts: string[] = [];
  if (quiet !== undefined) {
    parts.push("Gram", QUIET_WORDS[quiet]);
    if (counts.asking > 0) {
      parts.push(counts.asking === 1 ? "1 ask waiting" : `${counts.asking} asks waiting`);
    } else if (counts.waiting > 0) {
      parts.push(`${counts.waiting} waiting`);
    }
    if (counts.stuck > 0) parts.push(`${counts.stuck} failed`);
  } else {
    parts.push(label ?? STATE_WORDS[state]);
    if (counts.asking > 0) {
      parts.push(counts.asking === 1 ? "1 ask waiting" : `${counts.asking} asks waiting`);
    } else if (asks) {
      parts.push("something needs you");
    }
    if (counts.stuck > 0) parts.push(`${counts.stuck} failed`);
    else if (counts.waiting > 0) parts.push(`${counts.waiting} waiting`);
  }
  const unread = unreadCountPhrase(counts.unreadReplies, counts.unreadDone);
  if (unread !== undefined) parts.push(unread);
  return `${parts.join(", ")}. ${open ? "Close" : "Open"} the companion`;
}

/** The icon itself: a button that opens the companion, drags it, and takes dropped files. */
export function Avatar({
  state,
  asks,
  figure,
  open,
  lifted,
  nativeHint,
  label,
  counts,
  quiet,
  onClick,
  onHover,
  onPointerDown,
  onPointerMove,
  onDoubleClick,
  onLostCapture,
  fileOver,
  files,
}: {
  fileOver: boolean;
  files: {
    onDragEnter: (event: DragEvent<HTMLButtonElement>) => void;
    onDragOver: (event: DragEvent<HTMLButtonElement>) => void;
    onDragLeave: () => void;
    onDrop: (event: DragEvent<HTMLButtonElement>) => void;
  };
  state: AvatarState;
  asks: boolean;
  figure: ReactNode;
  open: boolean;
  lifted: boolean;
  nativeHint: boolean;
  label: string | undefined;
  counts?: AvatarCountSummary | undefined;
  quiet?: QuietReason | undefined;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  onHover: (hovered: boolean, keyboard?: boolean) => void;
  onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void;
  onDoubleClick: () => void;
  onLostCapture: (event: PointerEvent<HTMLButtonElement>) => void;
}) {
  const customizing = useCompanion((s) => s.customizing);
  const customize = useCompanion((s) => s.setCustomizing);
  return (
    <button
      type="button"
      data-testid="companion-avatar"
      data-state={state}
      data-asks={asks || undefined}
      data-lifted={lifted || undefined}
      data-file-over={fileOver || undefined}
      aria-expanded={open}
      aria-label={avatarAccessibleLabel({ state, asks, label, open, counts, quiet })}
      title={
        nativeHint
          ? avatarAccessibleLabel({ state, asks, label: undefined, open, counts, quiet })
          : undefined
      }
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={(event) => {
        event.preventDefault();
        customize(!customizing);
      }}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      onFocus={(event) => onHover(true, event.currentTarget.matches(":focus-visible"))}
      onBlur={() => onHover(false)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onLostPointerCapture={onLostCapture}
      {...files}
      className="companion-pebble relative grid shrink-0 cursor-grab touch-none place-items-center outline-none select-none focus-visible:focus-ring"
    >
      {figure}
    </button>
  );
}

const micLevels = new WeakMap<Element, () => number>();

const followMic = onClock({
  step: (element) => {
    const level = Math.min(1, Math.max(0, micLevels.get(element)?.() ?? 0));
    element.style.setProperty("--mic-level", level.toFixed(2));
  },
  rest: (element) => element.style.removeProperty("--mic-level"),
});

/** A ring round the icon that follows the microphone while dictation listens. */
export function MicRing() {
  const phase = useCompanionMic((s) => s.phase);
  const level = useCompanionMic((s) => s.level);
  if (phase === "off") return null;
  return (
    <span
      ref={(element) => {
        if (element === null || phase !== "listening") return;
        micLevels.set(element, level);
        const detach = followMic(element);
        return () => {
          detach?.();
          micLevels.delete(element);
        };
      }}
      aria-hidden
      data-testid="companion-mic"
      data-phase={phase}
      className="companion-mic"
    />
  );
}

const SPEECH_SEEN_KEEP = 400;

/**
 * Tracks spoken replies across threads so historical replies on load or thread switch never speak,
 * quiet or sharing suppresses and hushes speech, and suppressed replies never replay later.
 */
export interface SpeechTracker {
  readonly loadedScopes: readonly string[];
  readonly seenKeys: readonly string[];
}

export const EMPTY_SPEECH_TRACKER: SpeechTracker = {
  loadedScopes: [],
  seenKeys: [],
};

/** Pure decision for whether a settled reply should be spoken aloud now. */
export function stepSpokenReply(
  tracker: SpeechTracker,
  input: {
    readonly reply:
      | {
          readonly id: string;
          readonly text: string;
          readonly settled: boolean;
          readonly threadId?: ThreadId | undefined;
          readonly workspaceId?: string | undefined;
        }
      | undefined;
    readonly loaded: boolean;
    readonly enabled: boolean;
    readonly quiet: boolean;
  },
): { readonly tracker: SpeechTracker; readonly say?: string } {
  if (!input.loaded) return { tracker };
  const reply = input.reply;
  const scopeKey =
    reply === undefined ? undefined : `${reply.workspaceId ?? ""}:${reply.threadId ?? ""}`;
  if (reply === undefined || scopeKey === undefined) return { tracker };

  const eventKey = `${scopeKey}:${reply.id}`;
  const wasLoaded = tracker.loadedScopes.includes(scopeKey);
  if (!wasLoaded) {
    const loadedScopes = [...tracker.loadedScopes, scopeKey];
    const seenKeys =
      reply.settled && !tracker.seenKeys.includes(eventKey)
        ? [...tracker.seenKeys, eventKey].slice(-SPEECH_SEEN_KEEP)
        : tracker.seenKeys;
    return { tracker: { loadedScopes, seenKeys } };
  }

  if (!reply.settled || tracker.seenKeys.includes(eventKey)) return { tracker };
  const seenKeys = [...tracker.seenKeys, eventKey].slice(-SPEECH_SEEN_KEEP);
  const next = { loadedScopes: tracker.loadedScopes, seenKeys };
  if (input.quiet || !input.enabled) return { tracker: next };
  const short = spokenReply(reply.text);
  return short === undefined ? { tracker: next } : { tracker: next, say: short };
}

/**
 * Reads a settled reply aloud when the person turned spoken replies on; never the first one seen
 * on a thread, never while quiet or sharing, and never replayed after quiet ends.
 */
export function useSpokenReplies(
  reply:
    | {
        readonly id: string;
        readonly text: string;
        readonly settled: boolean;
        readonly threadId?: ThreadId | undefined;
        readonly workspaceId?: string | undefined;
      }
    | undefined,
  options: {
    readonly loaded?: boolean;
    readonly quiet?: boolean;
  } = {},
) {
  const on = useServerSettings((s) => s.settings !== undefined && speakRepliesOn(s.settings));
  const quiet = options.quiet === true;
  const loaded = options.loaded !== false;
  const trackerRef = useRef<SpeechTracker>(EMPTY_SPEECH_TRACKER);
  const replyId = reply?.id;
  const threadId = reply?.threadId;
  const workspaceId = reply?.workspaceId;
  const settled = reply?.settled === true;
  const words = useLatest(reply?.text);

  useExternalSync(() => {
    if (quiet) hush();
    return undefined;
  }, [quiet]);

  useExternalSync(() => {
    const current =
      replyId === undefined || words.current === undefined
        ? undefined
        : {
            id: replyId,
            text: words.current,
            settled,
            ...(threadId === undefined ? {} : { threadId }),
            ...(workspaceId === undefined ? {} : { workspaceId }),
          };
    const stepped = stepSpokenReply(trackerRef.current, {
      reply: current,
      loaded,
      enabled: on,
      quiet,
    });
    trackerRef.current = stepped.tracker;
    if (stepped.say !== undefined) speak(stepped.say);
    return undefined;
  }, [replyId, threadId, workspaceId, settled, loaded, on, quiet, words]);
}
