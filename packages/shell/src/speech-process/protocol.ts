import type { SpeechModelAnswer, SpeechOpenResult } from "@gram/contracts";

/** An installed model as main resolved it: absolute paths of its files, and its streaming chunk. */
export interface SpeechModelPaths {
  readonly encoder: string;
  readonly decoder: string;
  readonly joiner: string;
  readonly tokens: string;
  /** The variant's chunk, from `verified.json`; the flush on `stop` has to cover one. */
  readonly chunkMs: number;
}

/** What a session in `accurate` mode needs beyond its streaming model. */
export interface SpeechAccuratePaths {
  readonly encoder: string;
  readonly decoder: string;
  readonly joiner: string;
  readonly tokens: string;
  /** The voice activity detector's model. */
  readonly vad: string;
}

/**
 * What one session may take, for a shell whose page comes from a server rather than with the app.
 * Such a page is told that the engine failed, never the engine's own words, which may name a file.
 * Absent, a session is bounded by its page alone.
 */
export interface SpeechSessionLimits {
  /** How long it listens at most; then it stops as if the page had asked, keeping what was heard. */
  readonly maxMs: number;
  /** How far audio may run ahead of the clock. Faster than that isn't a microphone: the session ends. */
  readonly aheadMs: number;
}

/** Which engine a session on the speech process runs: the local recogniser. */
export type SpeechSessionKind = "local";

/**
 * Main → speech process, on its `parentPort`. `open` carries the
 * session's port in `ports[0]`.
 */
export type SpeechHostMessage =
  | { readonly type: "probe"; readonly requestId: number }
  | {
      readonly type: "shutdown";
      /** What an open session's page is told; that voice input was turned off when absent. */
      readonly why?: string | undefined;
    }
  | { readonly type: "release" }
  | {
      readonly type: "prewarm";
      readonly requestId: number;
      readonly model: SpeechModelPaths;
      readonly threads: number;
      /** Starts loading `accurate` mode's models as well, without waiting for them. */
      readonly accurate?: SpeechAccuratePaths | undefined;
    }
  | {
      readonly type: "open";
      readonly sessionId: string;
      readonly model: SpeechModelPaths;
      readonly threads: number;
      readonly language?: string | undefined;
      /** Present in `accurate` mode: commit the offline model's text instead of the stream's. */
      readonly accurate?: SpeechAccuratePaths | undefined;
      readonly limits?: SpeechSessionLimits | undefined;
    };

/** Speech process → main. */
export type SpeechProcessMessage =
  | { readonly type: "prewarmed"; readonly requestId: number; readonly result: SpeechOpenResult }
  | { readonly type: "ended"; readonly sessionId: string };

/** IPC payload main sends the preload with a session's port. */
export interface SpeechPortPayload {
  readonly sessionId: string;
  /** Absent for local dictation, which every shell had first. */
  readonly kind?: SpeechSessionKind | undefined;
}

/** IPC payload main sends the preload when the speech process died under a session. */
export interface SpeechCrashPayload {
  readonly sessionId: string;
  readonly kind?: SpeechSessionKind | undefined;
  readonly message: string;
}

/** IPC payload the preload sends to start or stop one `models.watch`. */
export interface SpeechModelWatchPayload {
  /** Chosen by the preload, one per `watch` call. */
  readonly watchId: string;
  readonly model?: string | undefined;
}

/** IPC payload main sends the preload with a watched model's new status. */
export interface SpeechModelChangedPayload {
  readonly watchId: string;
  readonly answer: SpeechModelAnswer;
}
