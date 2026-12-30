import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, Suspense, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { ApiProvider } from "@/api/context";
import type { Api } from "@/api/types";
import {
  DictationNotes,
  dictationStatus,
  DictationStrip,
  useComposerDictation,
} from "@/dictation/composer-dictation";
import { DictationButton } from "@/dictation/dictation-button";
import { onHostedSpeech } from "@/dictation/speech-place";
import { useBindingsStore } from "@/keyboard/bindings-store";
import { installKeyboard } from "@/keyboard/registry";
import { useShortcutHint } from "@/keyboard/use-shortcut-hint";
import { listen, useLatest, useMountEffect, useSubscription } from "@/lib/effects";
import { useServerSettings } from "@/settings-sync/store";
import { VoiceInputSection } from "@/settings/voice-input-section";

import type { PromptDictationProps, ShellVoice } from "./contract";
import { voiceOnDevice } from "./device-voice";
import { useEmbedShell } from "./store";

let device: { readonly api: Api; readonly queries: QueryClient } | undefined;
const onDevice = () => (device ??= { api: voiceOnDevice(), queries: new QueryClient() });

const readIntoTheStoresDictationReads = async (api: Api, wanted: () => boolean): Promise<void> => {
  const [own, keys] = await Promise.all([api.getSettings(), api.getKeybindings()]);
  if (!wanted()) return;
  const { voice: _before, ...known } = useServerSettings.getState().settings ?? own;
  useServerSettings.setState({
    settings: own.voice === undefined ? known : { ...known, voice: own.voice },
  });
  useBindingsStore.getState().apply(keys);
};

const useDeviceVoice = (voice: ShellVoice): boolean => {
  const [read, setRead] = useState(false);
  useSubscription(() => {
    if (useEmbedShell.getState().voice === undefined) useEmbedShell.setState({ voice });
    let shown = true;
    void readIntoTheStoresDictationReads(onDevice().api, () => shown).then(() => {
      if (shown) setRead(true);
    });
    return () => {
      shown = false;
    };
  }, [voice]);
  return read;
};

function OnDevice({ voice, children }: { voice: ShellVoice; children: ReactNode }) {
  const { api, queries } = onDevice();
  if (!useDeviceVoice(voice)) return null;
  return (
    <ApiProvider api={api}>
      <QueryClientProvider client={queries}>{children}</QueryClientProvider>
    </ApiProvider>
  );
}

/**
 * Gram's dictation for a prompt box of the embedding app's own, on a page that hasn't mounted the
 * app: the microphone button where it is put, and under the box, in `under`, the words as they are
 * heard, how a download goes and what went wrong. Nothing where the window has no speech process.
 */
export function PromptDictation({ voice, ...box }: PromptDictationProps) {
  if (!onHostedSpeech()) return null;
  return (
    <OnDevice voice={voice}>
      <Suspense fallback={null}>
        <Dictated {...box} />
      </Suspense>
    </OnDevice>
  );
}

function Dictated({ field, value, onValue, under }: Omit<PromptDictationProps, "voice">) {
  const inserting = useRef(false);
  const [focused, setFocused] = useState(false);
  const dictation = useComposerDictation({
    fieldRef: field,
    text: value,
    setText: onValue,
    insertingRef: inserting,
    enabled: focused,
  });
  const hint = useShortcutHint("composer.dictate");
  const { active, partial, state } = dictation;

  const box = useLatest({
    typed: () => dictation.typed(),
    prewarm: () => dictation.prewarm(),
    keyDown: (event: KeyboardEvent) => {
      if (event.key === "Escape" && (active || state.phase === "error")) dictation.cancel();
      else if (event.key === "Enter" && event.target === field.current && active) dictation.stop();
      else return;
      event.preventDefault();
      event.stopPropagation();
    },
    submit: (event: Event) => {
      if (!active) return;
      event.preventDefault();
      event.stopPropagation();
      dictation.stop();
    },
  });
  useSubscription(() => {
    const input = field.current;
    if (input === null) return undefined;
    const form: HTMLElement = input.form ?? input;
    const focus = () => {
      setFocused(true);
      box.current.prewarm();
    };
    const detach = [
      listen(input, "input", () => box.current.typed()),
      listen(form, "focusin", focus),
      listen(form, "focusout", ({ relatedTarget }) =>
        setFocused(relatedTarget instanceof Node && form.contains(relatedTarget)),
      ),
      listen(form, "keydown", (event) => box.current.keyDown(event), true),
      listen(form, "submit", (event) => box.current.submit(event), true),
    ];
    if (form.contains(document.activeElement)) focus();
    return () => {
      for (const off of detach) off();
    };
  }, [field, box]);
  useMountEffect(() => (useEmbedShell.getState().mounted ? undefined : installKeyboard()));

  return (
    <>
      <DictationButton
        state={state}
        fetch={dictation.fetch}
        hint={hint}
        level={dictation.level}
        onToggle={dictation.toggle}
      />
      {under !== null &&
        createPortal(
          <>
            {partial !== "" && <DictationStrip partial={partial} />}
            {active && (
              <p role="status" className="px-4 pb-1 text-meta text-muted-foreground">
                {dictationStatus(state)}
              </p>
            )}
            <DictationNotes dictation={dictation} />
          </>,
          under,
        )}
    </>
  );
}

/** Settings → Voice, for a page that shows it without the app. */
export function VoiceSettings({ voice }: { voice: ShellVoice }) {
  return (
    <OnDevice voice={voice}>
      <VoiceInputSection />
    </OnDevice>
  );
}
