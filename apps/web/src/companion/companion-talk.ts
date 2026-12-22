import type { ThreadId } from "@gram/contracts";
import { useRef, type RefObject } from "react";

import { useComposerDictation, type ComposerDictation } from "@/dictation/composer-dictation";
import { HOLD_MS } from "@/dictation/push-to-talk";
import { useExternalSync, useLatest, useMountEffect } from "@/lib/effects";

import { hush, takeTalk, useCompanionMic, type MicPhase } from "./companion-voice";

/**
 * Dictation in a companion's box: from the window's hold key, its button, or a push-to-talk key
 * outside Gram. Letting go of a key sends what was heard, by submitting `form`.
 */
export function useTalk({
  input,
  form,
  text,
  setText,
  threadId,
}: {
  input: RefObject<HTMLTextAreaElement | null>;
  form: RefObject<HTMLFormElement | null>;
  text: string;
  setText: (value: string) => void;
  threadId?: ThreadId | undefined;
}): ComposerDictation {
  const inserting = useRef(false);
  const sendWhenHeard = useRef(false);
  const dictation = useComposerDictation({
    fieldRef: input,
    text,
    setText,
    insertingRef: inserting,
    enabled: true,
    threadId,
    onHoldEnd: () => {
      sendWhenHeard.current = true;
    },
  });
  const voice = useLatest(dictation);
  const phase = dictation.state.phase;
  const mic: MicPhase =
    phase === "starting" || phase === "listening"
      ? "listening"
      : phase === "stopping"
        ? "finishing"
        : "off";
  useExternalSync(() => {
    useCompanionMic.getState().set(mic, () => voice.current.level());
    if (mic === "listening") hush();
    if (mic !== "off") return undefined;
    const send = sendWhenHeard.current;
    sendWhenHeard.current = false;
    if (send && phase === "idle") form.current?.requestSubmit();
    return undefined;
  }, [mic, phase, voice, form]);
  useMountEffect(() => () => useCompanionMic.getState().set("off"));
  useMountEffect(() => {
    let release: (() => void) | undefined;
    const stopAndSend = () => {
      release?.();
      release = undefined;
      if (!voice.current.active) return;
      sendWhenHeard.current = true;
      voice.current.stop();
    };
    const untilKeyUp = () => {
      const at = performance.now();
      const up = () => {
        if (performance.now() - at >= HOLD_MS) stopAndSend();
        else release = undefined;
      };
      window.addEventListener("keyup", up, { capture: true, once: true });
      release = () => window.removeEventListener("keyup", up, { capture: true });
    };
    const stopTaking = takeTalk((request) => {
      input.current?.focus({ preventScroll: true });
      const active = voice.current.active;
      if (request === "stop" || (request === "toggle" && active)) return stopAndSend();
      if (active) return;
      sendWhenHeard.current = false;
      voice.current.toggle();
      if (request === "toggle") untilKeyUp();
    });
    return () => {
      release?.();
      stopTaking();
    };
  });
  return dictation;
}
