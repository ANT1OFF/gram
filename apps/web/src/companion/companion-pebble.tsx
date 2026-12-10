import { speakRepliesOn } from "@gram/contracts";
import { useRef, type DragEvent, type PointerEvent, type ReactNode } from "react";

import { useExternalSync, useLatest } from "@/lib/effects";
import { onClock } from "@/motion/spin";
import { useServerSettings } from "@/settings-sync/store";

import type { AvatarState } from "./companion-model";
import { useCompanion } from "./companion-store";
import { speak, spokenReply, useCompanionMic } from "./companion-voice";
import { leaveCompanion } from "./desktop-companion";

const STATE_WORDS: Record<AvatarState, string> = {
  idle: "Gram",
  working: "Gram is working",
  needs: "Gram is waiting for you",
  reply: "Gram replied",
  error: "Gram: something failed",
};

/** The icon itself: a button that opens the companion, drags it, and takes dropped files. */
export function Avatar({
  state,
  asks,
  figure,
  open,
  lifted,
  label,
  onClick,
  onHover,
  onPointerDown,
  onPointerMove,
  onPointerUp,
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
  label: string | undefined;
  onClick: () => void;
  onHover: (hovered: boolean) => void;
  onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLButtonElement>) => void;
  onLostCapture: () => void;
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
      aria-label={`${label ?? STATE_WORDS[state]}${asks ? ", something needs you" : ""}. ${open ? "Close" : "Open"} the companion`}
      onClick={onClick}
      onDoubleClick={() => leaveCompanion()}
      onContextMenu={(event) => {
        event.preventDefault();
        customize(!customizing);
      }}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      onFocus={() => onHover(true)}
      onBlur={() => onHover(false)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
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

/** Reads a settled reply aloud when the person turned spoken replies on; never the first one seen. */
export function useSpokenReplies(
  reply: { readonly id: string; readonly text: string; readonly settled: boolean } | undefined,
) {
  const on = useServerSettings((s) => s.settings !== undefined && speakRepliesOn(s.settings));
  const said = useRef<string | undefined>(undefined);
  const seen = useRef(false);
  const replyId = reply?.id;
  const settled = reply?.settled === true;
  const words = useLatest(reply?.text);
  useExternalSync(() => {
    if (replyId === undefined || !settled) return;
    if (!seen.current) {
      seen.current = true;
      said.current = replyId;
      return;
    }
    if (said.current === replyId) return;
    said.current = replyId;
    if (!on || words.current === undefined) return;
    const short = spokenReply(words.current);
    if (short !== undefined) speak(short);
  }, [replyId, settled, on, words]);
}
