import type { Settings } from "./settings.ts";
import {
  DEFAULT_SPEECH_MODE,
  SPEECH_MODEL_FOR_STOP,
  type SpeechMode,
  type SpeechModelId,
  type SpeechPerformanceStop,
} from "./speech.ts";
import type { VocabularyEntry } from "./vocabulary.ts";

/**
 * Whether local voice input is on: on unless the user turned it off. On says the composer offers
 * dictation; the speech model is fetched the first time it is used.
 */
export const voiceInputOn = (settings: Pick<Settings, "voice">): boolean =>
  settings.voice?.enabled !== false;

/** Whether the companion reads the start of each reply aloud: off unless turned on. */
export const speakRepliesOn = (settings: Pick<Settings, "voice">): boolean =>
  settings.voice?.speakReplies === true;

/** The performance slider's stop: Balanced unless the user moved it. */
export const speechPerformanceOf = (settings: Settings): SpeechPerformanceStop =>
  settings.voice?.performance ?? "balanced";

/** Whether the microphone stays open between dictations: off unless the user turned it on. */
export const keepMicrophoneReadyOf = (settings: Settings): boolean =>
  settings.voice?.keepMicrophoneReady === true;

/** How dictation commits text: Accurate unless the user chose Live. */
export const speechModeOf = (settings: Settings): SpeechMode =>
  settings.voice?.mode ?? DEFAULT_SPEECH_MODE;

/** How loud dictation's start and stop tones play, 0 to 1: 0 when they're off, else half volume. */
export const DEFAULT_DICTATION_SOUND_VOLUME = 0.5;
export const dictationSoundVolumeOf = (settings: Settings): number =>
  settings.voice?.sounds === false
    ? 0
    : (settings.voice?.soundVolume ?? DEFAULT_DICTATION_SOUND_VOLUME);

/** Which clean-up rules run on each committed utterance. */
export interface DictationCleanup {
  readonly fillers: boolean;
  readonly formatting: boolean;
  readonly symbols: boolean;
}

/** The clean-up dictation applies to committed text: each rule on unless turned off. */
export const dictationCleanupOf = (settings: Settings): DictationCleanup => ({
  fillers: settings.voice?.removeFillers !== false,
  formatting: settings.voice?.spokenFormatting !== false,
  symbols: settings.voice?.spokenSymbols !== false,
});

/** The user's dictation word list; empty until they add to it. */
export const voiceVocabularyOf = (settings: Settings): readonly VocabularyEntry[] =>
  settings.voice?.vocabulary ?? [];

/** Whether dictation spells the thread's project's names: on unless the user turned it off. */
export const projectNamesOn = (settings: Settings): boolean =>
  settings.voice?.projectNames !== false;

/** The speech model the slider's stop runs. */
export const speechModelOf = (settings: Settings): SpeechModelId =>
  SPEECH_MODEL_FOR_STOP[speechPerformanceOf(settings)];
