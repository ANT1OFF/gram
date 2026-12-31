import {
  DEFAULT_SPEECH_MODE,
  dictationCleanupOf,
  dictationSoundVolumeOf,
  isSpeechPerformance,
  keepMicrophoneReadyOf,
  microphoneOpensUnasked,
  openSpeechSession,
  SPEECH_MODEL_FOR_STOP,
  speechModeOf,
  speechPerformanceOf,
  SpeechRefused,
  voiceInputOn,
  type SpeechModelId,
  type SpeechPerformance,
  type ThreadId,
} from "@gram/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { useApi } from "@/api/context";
import { useServerSettings } from "@/settings-sync/store";

import { microphone } from "./capture";
import { accurateStalled, type SpeechFetch } from "./fetch-state";
import { lifecycleMark, lifecyclePending, lifecycleUnchanged } from "./lifecycle";
import { postprocess, type PostprocessOptions } from "./postprocess";
import { playTone } from "./sounds";
import { hearLetGo, onHostedSpeech, speechBridge } from "./speech-place";
import { useVocabularyIndex } from "./use-vocabulary";
import { applyVocabulary } from "./vocabulary";
import type { Api } from "@/api/types";

import {
  createDictation,
  type Dictation,
  type DictationState,
  type DictationTarget,
  type Preflight,
} from "./session";

/**
 * Stops the speech process now rather than at its idle timeout, ending any session, for when voice
 * input is turned off. An older shell without `shutdown` lets its idle timeout do it.
 */
export const stopSpeechProcess = async (): Promise<void> => {
  microphone.keepReady(false);
  await speechBridge()?.shutdown?.();
};

export interface DictationControls {
  /** Voice input is turned on and this window can reach a speech process. */
  readonly available: boolean;
  readonly state: DictationState;
  /**
   * The speech models being fetched because dictation was used before they were here, or that
   * they just arrived; `undefined` otherwise. Each start with the model missing begins it.
   */
  readonly fetch: SpeechFetch | undefined;
  /** Stops the fetch, keeping what arrived for the next start to resume from. */
  stopFetch(): void;
  /** Words heard and not yet in the draft. */
  readonly partial: string;
  /** Listening, or about to, or finishing: the composer shows the partial and Escape cancels. */
  readonly active: boolean;
  /** How loud the microphone is now, from 0 to 1; read by the listening bars on each clock step. */
  level(): number;
  toggle(): void;
  /**
   * Starts dictation for a press that may turn out to be a tap or part of a shortcut, so it makes
   * no sound until `confirm`.
   */
  startProvisionally(): void;
  /** The provisional start is a real one: the start tone plays once listening. */
  confirm(): void;
  /** Gets everything ready ahead of a start, the model above all; for the field's focus. */
  prewarm(): void;
  stop(): void;
  cancel(): void;
}

const STOPS = Object.keys(SPEECH_MODEL_FOR_STOP).filter(isSpeechPerformance);

const STOPPED = {
  ok: false,
  code: "stopped",
  message: "Voice input is being changed in Settings.",
} as const;

/**
 * The slider's stop if its model is installed; otherwise an installed variant at its own stop, so
 * dictation keeps working while a new stop's model downloads. An app older than a hosted page may
 * know none of the page's models: its own words then say what to do.
 */
export const installedTarget = async (
  api: Pick<Api, "speechStatus">,
  performance: SpeechPerformance,
): Promise<Preflight> => {
  let unknown: SpeechRefused | undefined;
  for (const stop of [performance, ...STOPS.filter((other) => other !== performance)]) {
    const modelId = SPEECH_MODEL_FOR_STOP[stop];
    try {
      if ((await api.speechStatus(modelId)).installed !== undefined)
        return { ok: true, target: { modelId, performance: stop } };
    } catch (error) {
      if (!(error instanceof SpeechRefused) || error.reason !== "unknown-model") throw error;
      if (stop === performance) unknown = error;
    }
  }
  if (unknown !== undefined) return { ok: false, code: "unavailable", message: unknown.message };
  return {
    ok: false,
    code: "model-missing",
    message: "The speech model isn't here yet: it is fetched when you first dictate.",
  };
};

interface Tones {
  confirmed: boolean;
  live: boolean;
  started: boolean;
}

const startTone = (tones: Tones, volume: number) => {
  if (tones.started || !tones.live || !tones.confirmed) return;
  tones.started = true;
  playTone("start", volume);
};

/**
 * `installedTarget` that remembers a yes, so a press doesn't wait on the lookups. Only for the
 * slider's own model, and only until Settings changes what's installed: a fallback has to give way
 * as soon as the slider's model lands. `forget` is for when the speech process says it's gone.
 */
export const rememberedTarget = (api: Pick<Api, "speechStatus">) => {
  let known:
    | { readonly mark: number; readonly stop: SpeechPerformance; ready: Preflight }
    | undefined;
  return {
    check: async (performance: SpeechPerformance): Promise<Preflight> => {
      const mark = lifecycleMark();
      if (known?.mark === mark && known.stop === performance) return known.ready;
      const ready = await installedTarget(api, performance);
      if (ready.ok && ready.target?.performance === performance && lifecycleUnchanged(mark))
        known = { mark, stop: performance, ready };
      return ready;
    },
    forget: () => {
      known = undefined;
    },
  };
};

/**
 * Each finished utterance as it goes into the draft: cleaned up as Settings says, after the shell's
 * Accurate pass and never the live partial. `undefined` when nothing is left, such as a lone "um".
 */
export const committedText = (text: string, cleanup: PostprocessOptions): string | undefined => {
  const cleaned = postprocess(text, cleanup);
  return cleaned.trim() === "" && !cleaned.includes("\n") ? undefined : cleaned;
};

/**
 * Local dictation into one composer: `onCommit` puts each finished utterance into the draft, with
 * the names of `threadId`'s project and the user's own words spelled their way.
 */
export function useDictation(
  onCommit: (text: string) => void,
  threadId?: ThreadId | undefined,
): DictationControls {
  const api = useApi();
  const settings = useServerSettings((s) => s.settings);
  const on = settings !== undefined && voiceInputOn(settings);
  const performance = settings === undefined ? undefined : speechPerformanceOf(settings);
  const keepReady = settings !== undefined && on && keepMicrophoneReadyOf(settings);
  const mode = settings === undefined ? undefined : speechModeOf(settings);
  const bridge = on ? speechBridge() : undefined;
  const [state, setState] = useState<DictationState>({ phase: "idle" });
  const [partial, setPartial] = useState("");
  const soundVolume = settings === undefined ? 0 : dictationSoundVolumeOf(settings);
  const volume = useRef(soundVolume);
  useEffect(() => {
    volume.current = soundVolume;
  }, [soundVolume]);
  const tones = useRef<Tones>({ confirmed: true, live: false, started: false });
  const commit = useRef(onCommit);
  useEffect(() => {
    commit.current = onCommit;
  });
  const cleanup = useRef<PostprocessOptions>({ fillers: true, formatting: true, symbols: true });
  useEffect(() => {
    if (settings !== undefined) cleanup.current = dictationCleanupOf(settings);
  }, [settings]);
  const [vocabularyWanted, setVocabularyWanted] = useState(false);
  const vocabulary = useVocabularyIndex(threadId, on && vocabularyWanted);
  const spelling = useRef(vocabulary);
  useEffect(() => {
    spelling.current = vocabulary;
  });

  useEffect(() => microphone.keepReady(keepReady), [keepReady]);

  const target = useRef(rememberedTarget(api));
  const dictation = useRef<Dictation | undefined>(undefined);
  const pressedBeforeItWasMade = useRef<DictationTarget | undefined>(undefined);
  const [fetch, setFetch] = useState<SpeechFetch>();
  const fetching = useRef<
    { readonly abort: AbortController; models: readonly SpeechModelId[] } | undefined
  >(undefined);
  const fetchAwaitingConfirm = useRef<
    { readonly run: () => void; readonly holdsStart: boolean } | undefined
  >(undefined);
  const lastFetch = useRef<SpeechFetch | undefined>(undefined);
  const startGenerationForLatePreflights = useRef(0);
  const showFetch = useCallback((next: SpeechFetch | undefined) => {
    lastFetch.current = next;
    setFetch(next);
  }, []);
  useEffect(() => {
    if (bridge === undefined) return;
    target.current = rememberedTarget(api);
    hearLetGo(bridge);
    let allowed = false;
    const fetchMissingModels = (wanted: DictationTarget) => {
      if (fetching.current !== undefined || lifecyclePending()) return;
      const abort = new AbortController();
      const mine = { abort, models: [] as readonly SpeechModelId[] };
      fetching.current = mine;
      const report = (next: SpeechFetch) => {
        if (abort.signal.aborted) return;
        if (next.stage !== "ready") mine.models = next.models;
        showFetch(next);
      };
      const model = SPEECH_MODEL_FOR_STOP[wanted.performance ?? "balanced"];
      void import("./model-fetch")
        .then(async ({ fetchForFirstUse, firstUseModels }) =>
          fetchForFirstUse(
            api,
            await firstUseModels(api, model, wanted.mode ?? DEFAULT_SPEECH_MODE),
            abort.signal,
            report,
            () => {
              const latest = useServerSettings.getState().settings;
              return latest !== undefined && voiceInputOn(latest);
            },
          ),
        )
        .catch((error: unknown) => {
          console.warn("dictation: fetching the speech model", error);
          report({
            stage: "model",
            progress: {
              kind: "failed",
              reason: "network",
              message: "Couldn't start fetching the speech model. Try again.",
              resumable: false,
            },
            models: [],
          });
        })
        .finally(() => {
          if (fetching.current === mine) fetching.current = undefined;
          target.current.forget();
        });
    };
    let gone = false;
    const askThenFetch = (wanted: DictationTarget) => {
      const ask = bridge.models?.ask;
      if (ask === undefined) return fetchMissingModels(wanted);
      const model = SPEECH_MODEL_FOR_STOP[wanted.performance ?? "balanced"];
      void import("./model-fetch")
        .then(({ askFirst }) => askFirst(api, ask, model, wanted.mode ?? DEFAULT_SPEECH_MODE))
        .then((agreed) => {
          if (!gone && agreed !== undefined) fetchMissingModels({ ...wanted, mode: agreed });
        })
        .catch((error: unknown) => console.warn("dictation", error));
    };
    const created = createDictation(
      {
        preflight: async (wanted) => {
          const mine = startGenerationForLatePreflights.current;
          const ready = await target.current.check(wanted.performance ?? "balanced");
          if (mine !== startGenerationForLatePreflights.current) return ready;
          const missing = !ready.ok && ready.code === "model-missing";
          if (missing || (ready.ok && accurateStalled(lastFetch.current))) {
            const fetchThem = missing ? askThenFetch : fetchMissingModels;
            if (tones.current.confirmed) fetchThem(wanted);
            else
              fetchAwaitingConfirm.current = {
                run: () => fetchThem(wanted),
                holdsStart: missing,
              };
          }
          return ready;
        },
        open: (request) =>
          lifecyclePending()
            ? Promise.resolve(STOPPED)
            : openSpeechSession(bridge, request, window),
        requestMicrophone: async () => {
          if (allowed) return "granted";
          if (lifecyclePending()) return "unknown";
          const access = await bridge.requestMicrophoneAccess();
          allowed = access === "granted";
          return access;
        },
        startCapture: microphone.start,
        newSessionId: () => crypto.randomUUID(),
      },
      {
        onState: (next) => {
          const missing = next.phase === "error" && next.code === "model-missing";
          if (missing) target.current.forget();
          const t = tones.current;
          if (next.phase === "listening") {
            t.live = true;
            startTone(t, volume.current);
          } else if (next.phase === "stopping") {
            if (t.started) playTone("stop", volume.current);
            t.live = false;
            t.started = false;
          } else if (next.phase !== "starting") {
            t.live = false;
            t.started = false;
          }
          const awaitingConfirm = missing && fetchAwaitingConfirm.current?.holdsStart === true;
          setState(awaitingConfirm ? { phase: "starting" } : missing ? { phase: "idle" } : next);
        },
        onPartial: setPartial,
        onCommit: (text) => {
          const cleaned = committedText(text, cleanup.current);
          if (cleaned !== undefined) commit.current(applyVocabulary(cleaned, spelling.current));
        },
      },
    );
    dictation.current = created;
    const pressed = pressedBeforeItWasMade.current;
    pressedBeforeItWasMade.current = undefined;
    if (pressed !== undefined) void created.start(pressed);
    return () => {
      gone = true;
      startGenerationForLatePreflights.current += 1;
      fetchAwaitingConfirm.current = undefined;
      created.cancel();
      dictation.current = undefined;
      fetching.current?.abort.abort();
      fetching.current = undefined;
      showFetch(undefined);
    };
  }, [api, bridge, showFetch]);

  const active =
    state.phase === "starting" || state.phase === "listening" || state.phase === "stopping";
  const begin = (confirmed: boolean) => {
    if (lifecyclePending()) return;
    if (performance === undefined) return;
    if (fetch?.stage === "ready") showFetch(undefined);
    setVocabularyWanted(true);
    startGenerationForLatePreflights.current += 1;
    tones.current = { confirmed, live: false, started: false };
    fetchAwaitingConfirm.current = undefined;
    const wanted: DictationTarget = {
      modelId: SPEECH_MODEL_FOR_STOP[performance],
      performance,
      mode,
    };
    if (dictation.current !== undefined) void dictation.current.start(wanted);
    else if (bridge !== undefined) pressedBeforeItWasMade.current = wanted;
  };
  const stop = () => {
    startGenerationForLatePreflights.current += 1;
    pressedBeforeItWasMade.current = undefined;
    const holding = fetchAwaitingConfirm.current?.holdsStart === true;
    fetchAwaitingConfirm.current = undefined;
    if (!holding) return dictation.current?.stop();
    setState({ phase: "idle" });
  };
  return {
    available: bridge !== undefined,
    state,
    fetch,
    stopFetch: () => {
      const under = fetching.current;
      if (under === undefined) return showFetch(undefined);
      under.abort.abort();
      fetching.current = undefined;
      showFetch(undefined);
      import("./model-fetch")
        .then(({ stopFetch }) => stopFetch(api, under.models))
        .catch((error: unknown) => console.warn("dictation: stopping the fetch", error));
    },
    partial,
    active,
    toggle: () => {
      if (active) return stop();
      begin(true);
    },
    startProvisionally: () => {
      if (!active) begin(false);
    },
    confirm: () => {
      const fetchNow = fetchAwaitingConfirm.current;
      fetchAwaitingConfirm.current = undefined;
      fetchNow?.run();
      if (fetchNow?.holdsStart === true) setState({ phase: "idle" });
      tones.current.confirmed = true;
      startTone(tones.current, volume.current);
    },
    prewarm: () => {
      if (bridge === undefined || performance === undefined || active || lifecyclePending()) return;
      setVocabularyWanted(true);
      const mark = lifecycleMark();
      microphone.warm();
      void target.current
        .check(performance)
        .then((ready) =>
          ready.ok && ready.target !== undefined && lifecycleUnchanged(mark)
            ? bridge.prewarm(ready.target.modelId, ready.target.performance, mode)
            : undefined,
        )
        .catch((error: unknown) => console.warn("dictation", error));
      if (keepReady && !onHostedSpeech())
        void bridge
          .microphoneAccess()
          .then((access) => {
            if (microphoneOpensUnasked(access, window.gram?.platform) && lifecycleUnchanged(mark))
              microphone.ready();
          })
          .catch((error: unknown) => console.warn("dictation", error));
    },
    level: () => dictation.current?.level() ?? 0,
    stop,
    cancel: () => {
      startGenerationForLatePreflights.current += 1;
      pressedBeforeItWasMade.current = undefined;
      fetchAwaitingConfirm.current = undefined;
      dictation.current?.cancel();
    },
  };
}
