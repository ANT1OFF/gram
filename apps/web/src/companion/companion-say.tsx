import type { ThreadSummary, UserInput } from "@gram/contracts";
import { ArrowUp, Plus } from "lucide-react";
import { useRef, useState, type DragEvent, type FormEvent } from "react";

import { useApi } from "@/api/context";
import { Button } from "@/components/ui/button";
import { AttachmentChips } from "@/composer/attachment-chips";
import { useAttachments } from "@/composer/use-attachments";
import {
  DictationNotes,
  DictationStrip,
  useComposerDictation,
} from "@/dictation/composer-dictation";
import { HOLD_MS } from "@/dictation/push-to-talk";
import { useExternalSync, useLatest, useMountEffect, useSubscription } from "@/lib/effects";

import { useCompanion } from "./companion-store";
import {
  commandEffect,
  hush,
  requestTalk,
  takeTalk,
  useCompanionMic,
  type MicPhase,
} from "./companion-voice";
import { desktopCompanion } from "./desktop-companion";

export interface SayTo {
  readonly current: string;
  readonly choices: readonly { readonly id: string; readonly name: string }[];
}

/**
 * The companion's one input: it sends to the thread, or steers it while a turn runs, and takes
 * dictation, from the window's hold key or a push-to-talk key outside Gram, sending on release.
 */
export function Say({ summary, to }: { summary: ThreadSummary; to?: SayTo | undefined }) {
  const api = useApi();
  const setSendTo = useCompanion((s) => s.setSendTo);
  const [text, setText] = useState("");
  const setListening = useCompanion((s) => s.setListening);
  const input = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const attachments = useAttachments({ threadId: summary.thread.id });
  useMountEffect(() => input.current?.focus({ preventScroll: true }));
  const inserting = useRef(false);
  const sendWhenHeard = useRef(false);
  const dictation = useComposerDictation({
    fieldRef: input,
    text,
    setText,
    insertingRef: inserting,
    enabled: true,
    threadId: summary.thread.id,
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
  }, [mic, phase, voice]);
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
  const ready = attachments.ready;
  const canSend = !attachments.uploading && (text.trim() !== "" || ready.length > 0);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSend) return;
    const message = text.trim();
    const sent: UserInput = {
      text: message,
      ...(ready.length > 0 ? { attachments: ready } : {}),
    };
    setText("");
    setListening(false);
    attachments.clear();
    if (to !== undefined) setSendTo(to.current);
    const going =
      summary.status === "running"
        ? api.steer(summary.thread.id, sent)
        : api.send(summary.thread.id, sent);
    void going.catch((error: unknown) => {
      console.error("companion: send", error);
      setText(message);
      if (sent.attachments !== undefined) attachments.adopt(sent.attachments);
    });
  };
  const onDrop = (event: DragEvent<HTMLFormElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    attachments.add(event.dataTransfer.files);
  };
  return (
    <form
      ref={form}
      onSubmit={submit}
      onKeyDownCapture={dictation.onKeyDownCapture}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={onDrop}
      className="companion-inset flex flex-col gap-1.5 rounded-xl p-1"
    >
      {to !== undefined && (
        <label className="flex items-center gap-1.5 px-2 pt-1 text-meta text-muted-foreground">
          <span>To</span>
          <select
            data-testid="companion-send-to"
            value={to.current}
            onChange={(event) => setSendTo(event.target.value)}
            className="min-w-0 truncate rounded-xs bg-transparent font-medium text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {to.choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <AttachmentChips
        items={attachments.items}
        onRemove={attachments.remove}
        className="px-1 pt-1"
      />
      <div className="flex items-end gap-1">
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          data-testid="companion-file-input"
          onChange={(event) => {
            if (event.target.files !== null) attachments.add(event.target.files);
            event.target.value = "";
          }}
        />

        <label className="sr-only" htmlFor="companion-input">
          Message the orchestrator
        </label>
        <textarea
          id="companion-input"
          ref={input}
          rows={1}
          autoComplete="off"
          aria-label="Message the orchestrator"
          placeholder="Message the orchestrator…"
          value={text}
          onChange={(event) => {
            dictation.typed();
            setText(event.target.value);
            setListening(event.target.value.trim() !== "");
          }}
          onFocus={() => setListening(text.trim() !== "")}
          onBlur={() => setListening(false)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
          onPaste={(event) => {
            if (attachments.add(event.clipboardData.files)) event.preventDefault();
          }}
          className="max-h-24 min-w-0 flex-1 resize-none self-center bg-transparent py-1 text-body leading-snug outline-none [field-sizing:content] placeholder:text-subtle"
        />
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="order-first rounded-full"
          aria-label="Attach files"
          data-testid="companion-attach"
          onClick={() => picker.current?.click()}
        >
          <Plus />
        </Button>
        <Button
          type="submit"
          size="icon-sm"
          className="rounded-full"
          aria-label="Send"
          disabled={!canSend}
        >
          <ArrowUp />
        </Button>
      </div>
      {dictation.partial !== "" && <DictationStrip partial={dictation.partial} />}
      <DictationNotes dictation={dictation} />
    </form>
  );
}

/**
 * In the companion window: a summon or push-to-talk key pressed outside Gram opens the chat with
 * its input focused, or puts it back, and the talk keys listen and send.
 */
export function useCompanionCommands(windowed: boolean) {
  useSubscription(() => {
    const bridge = windowed ? desktopCompanion() : undefined;
    return bridge?.onCommand?.((command) => {
      const companion = useCompanion.getState();
      const effect = commandEffect(command, companion.open && document.hasFocus());
      if (!effect.open) {
        companion.setOpen(false);
        bridge.dismiss?.();
        return;
      }
      if (!companion.open) companion.setOpen(true);
      else document.getElementById("companion-input")?.focus({ preventScroll: true });
      if (effect.talk !== undefined) requestTalk(effect.talk);
    });
  }, [windowed]);
}
