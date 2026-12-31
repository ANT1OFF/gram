import {
  SPEECH_FRAME_SAMPLES,
  type MicrophoneAccess,
  type SpeechClientMessage,
  type SpeechErrorCode,
  type SpeechMode,
  type SpeechOpenRequest,
  type SpeechPerformance,
} from "@gram/contracts";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { voiceAppName } from "./speech-place";

type DictationErrorCode =
  | SpeechErrorCode
  | "microphone-denied"
  | "microphone-unavailable"
  | "timeout";

export type DictationState =
  | { readonly phase: "idle" }
  | { readonly phase: "starting" }
  | { readonly phase: "listening" }
  | { readonly phase: "stopping" }
  | { readonly phase: "error"; readonly code: DictationErrorCode; readonly message: string };

const ERROR_CODES: Readonly<Record<DictationErrorCode, true>> = {
  "model-missing": true,
  "model-load-failed": true,
  unavailable: true,
  crashed: true,
  superseded: true,
  "invalid-message": true,
  stopped: true,
  "microphone-denied": true,
  "microphone-unavailable": true,
  timeout: true,
};

const isErrorCode = (code: string): code is DictationErrorCode => Object.hasOwn(ERROR_CODES, code);

const ServerMessage = Schema.Union([
  Schema.Struct({ type: Schema.Literal("ready") }),
  Schema.Struct({ type: Schema.Literal("partial"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("final"), text: Schema.String, reason: Schema.String }),
  Schema.Struct({ type: Schema.Literal("error"), code: Schema.String, message: Schema.String }),
]);
type DictationServerMessage = typeof ServerMessage.Type;
const decodeServerMessage = Schema.decodeUnknownOption(ServerMessage);

/** The page's end of a session's port, as `MessagePort` is. */
export interface DictationPort {
  postMessage(message: SpeechClientMessage): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  start(): void;
  close(): void;
}

type OpenResult =
  | { readonly ok: true; readonly port: DictationPort }
  | { readonly ok: false; readonly code: DictationErrorCode; readonly message: string };

type CaptureResult =
  | { readonly ok: true; readonly started: Capture }
  | { readonly ok: false; readonly error: unknown };

/** A running microphone capture. */
export interface Capture {
  /** Hands `onFrame` everything captured so far, a last short frame included, then resolves. */
  flush(): Promise<void>;
  stop(): void;
}

/**
 * What a session runs: an installed model at the slider's stop.
 */
export interface DictationTarget {
  readonly modelId: string;
  readonly performance?: SpeechPerformance | undefined;
  /** How text commits; the shell runs `accurate` only with its models installed. */
  readonly mode?: SpeechMode | undefined;
}
type DictationOpenRequest = SpeechOpenRequest;

/**
 * Whether a start may go ahead, asked first, inside the start a cancel can overtake; it may answer
 * with another target, an installed variant while the chosen one downloads.
 */
export type Preflight =
  | { readonly ok: true; readonly target?: DictationTarget | undefined }
  | { readonly ok: false; readonly code: DictationErrorCode; readonly message: string };

export interface DictationDeps {
  /** Checks the model is installed, say; a start goes no further when it says no. */
  readonly preflight?: ((target: DictationTarget) => Promise<Preflight>) | undefined;
  readonly open: (request: DictationOpenRequest) => Promise<OpenResult>;
  /** Asks for the microphone where the OS needs asking first; absent where the browser asks. */
  readonly requestMicrophone?: (() => Promise<MicrophoneAccess>) | undefined;
  /**
   * Starts the microphone, at the same time as the session opens; rejects with the `getUserMedia`
   * error. Frames can come before it resolves: they wait for the session. `onLost` says the
   * microphone went away, unplugged say: nothing more is heard.
   */
  readonly startCapture: (
    onFrame: (samples: Float32Array) => void,
    onLost: () => void,
  ) => Promise<Capture>;
  readonly newSessionId: () => string;
  /** How long a stop waits for its last `final`. */
  readonly stopTimeoutMs?: number | undefined;
  /** How long a stop keeps capturing. */
  readonly stopTailMs?: number | undefined;
}

export interface DictationEvents {
  readonly onState: (state: DictationState) => void;
  /** The words heard so far of the utterance not yet committed; `""` once it is. */
  readonly onPartial: (text: string) => void;
  /** Text to put into the draft. Never sends. */
  readonly onCommit: (text: string) => void;
}

/**
 * Silence sent ahead of the first frame: the transducer drops a first word that starts on sample
 * zero, which the study measured as nearly doubling the word error rate.
 */
export const LEAD_SILENCE_FRAMES = 3;

const STOP_TIMEOUT_MS = 5_000;

/**
 * How long capture runs on past a stop: people let go as the last word ends, or a little before.
 * Hex's corpus keeps that word 7 times in 10 on a release 100 ms early with nothing after it, and
 * every time from the release on with this tail.
 */
export const STOP_TAIL_MS = 200;

const captureError = (error: unknown): { code: DictationErrorCode; message: string } => {
  const name = Predicate.isObject(error) ? error["name"] : undefined;
  if (name === "NotAllowedError" || name === "SecurityError")
    return {
      code: "microphone-denied",
      message: `Microphone access is off for ${voiceAppName()}.`,
    };
  return {
    code: "microphone-unavailable",
    message:
      name === "NotFoundError" ? "No microphone was found." : "The microphone couldn't be opened.",
  };
};

const MICROPHONE_LOST: DictationState = {
  phase: "error",
  code: "microphone-unavailable",
  message: "The microphone was disconnected.",
};

const DENIED: ReadonlySet<MicrophoneAccess> = new Set(["denied", "restricted"]);

const LOUDNESS_GAIN = 5;

/** How loud a frame of microphone samples is, from 0 (silence) to 1, for the listening bars. */
export const loudness = (samples: Float32Array): number => {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.min(1, Math.sqrt(sum / samples.length) * LOUDNESS_GAIN);
};

export interface Dictation {
  readonly state: () => DictationState;
  /** How loud the microphone was in its latest frame while listening, from 0 to 1; else 0. */
  readonly level: () => number;
  start(target: DictationTarget): Promise<void>;
  /** Stops listening, after a short tail for the last word; what was heard still commits. */
  stop(): void;
  /** Stops at once and throws away the uncommitted words. */
  cancel(): void;
}

export function createDictation(deps: DictationDeps, events: DictationEvents): Dictation {
  let state: DictationState = { phase: "idle" };
  let port: DictationPort | undefined;
  let capture: Capture | undefined;
  let partial = "";
  let level = 0;
  const listener = (event: MessageEvent) => {
    const message = decodeServerMessage(event.data);
    if (Option.isSome(message)) onMessage(message.value);
  };
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let stateAfterLastWords: DictationState = { phase: "idle" };

  const set = (next: DictationState) => {
    state = next;
    events.onState(next);
  };
  const setPartial = (text: string) => {
    if (text === partial) return;
    partial = text;
    events.onPartial(text);
  };

  const end = (then: DictationState) => {
    generation += 1;
    clearTimeout(stopTimer);
    stopTimer = undefined;
    capture?.stop();
    capture = undefined;
    level = 0;
    if (port !== undefined) {
      port.removeEventListener("message", listener);
      port.close();
      port = undefined;
    }
    setPartial("");
    set(then);
  };

  const commit = (text: string) => {
    const trimmed = text.trim();
    setPartial("");
    if (trimmed !== "") events.onCommit(trimmed);
  };

  const onMessage = (message: DictationServerMessage) => {
    switch (message.type) {
      case "ready":
        return;
      case "partial":
        return setPartial(message.text);
      case "final":
        commit(message.text);
        if (message.reason === "stop") end(stateAfterLastWords);
        return;
      case "error":
        return end({
          phase: "error",
          code: isErrorCode(message.code) ? message.code : "unavailable",
          message: message.message,
        });
    }
  };

  const start = async (wanted: DictationTarget) => {
    if (state.phase === "starting" || state.phase === "listening" || state.phase === "stopping")
      return;
    const mine = ++generation;
    stateAfterLastWords = { phase: "idle" };
    set({ phase: "starting" });

    const ready = await (
      deps.preflight?.(wanted) ?? Promise.resolve<Preflight>({ ok: true })
    ).catch((): Preflight => ({
      ok: false,
      code: "unavailable",
      message: "Voice input isn't available.",
    }));
    if (mine !== generation) return;
    if (!ready.ok) return end({ phase: "error", code: ready.code, message: ready.message });

    const access = await deps.requestMicrophone?.().catch(() => "unknown" as const);
    if (mine !== generation) return;
    if (access !== undefined && DENIED.has(access))
      return end({ phase: "error", ...captureError({ name: "NotAllowedError" }) });

    const target = ready.target ?? wanted;
    const sessionId = deps.newSessionId();
    const request: DictationOpenRequest = {
      sessionId,
      modelId: target.modelId,
      ...(target.performance === undefined ? {} : { performance: target.performance }),
      ...(wanted.mode === undefined ? {} : { mode: wanted.mode }),
    };
    let early: Float32Array[] | undefined = [];
    const onFrame = (samples: Float32Array) => {
      if (mine !== generation) return;
      if (early !== undefined) return void early.push(samples);
      if (state.phase === "listening") level = loudness(samples);
      port?.postMessage({ type: "audio", samples });
    };

    const onLost = () => {
      if (mine === generation) lost();
    };

    const capturing = deps.startCapture(onFrame, onLost).then(
      (started): CaptureResult => {
        if (mine === generation) capture = started;
        else started.stop();
        return { ok: true, started };
      },
      (error: unknown): CaptureResult => ({ ok: false, error }),
    );
    const opening = deps.open(request).then(
      (opened) => {
        if (opened.ok && mine !== generation) opened.port.close();
        else if (opened.ok) {
          port = opened.port;
          port.addEventListener("message", listener);
          port.start();
        }
        return opened;
      },
      (): OpenResult => ({
        ok: false,
        code: "unavailable",
        message: "Couldn't start dictation. Try again; if it keeps failing, send a support bundle.",
      }),
    );
    const [opened, captured] = await Promise.all([opening, capturing]);
    if (mine !== generation) return;
    if (!opened.ok) return end({ phase: "error", code: opened.code, message: opened.message });
    if (!captured.ok) return end({ phase: "error", ...captureError(captured.error) });
    for (let i = 0; i < LEAD_SILENCE_FRAMES; i++)
      port?.postMessage({ type: "audio", samples: new Float32Array(SPEECH_FRAME_SAMPLES) });
    for (const samples of early) port?.postMessage({ type: "audio", samples });
    early = undefined;
    set({ phase: "listening" });
  };

  const finish = async () => {
    const mine = generation;
    await capture?.flush();
    if (mine !== generation) return;
    capture?.stop();
    capture = undefined;
    port?.postMessage({ type: "stop" });
    stopTimer = setTimeout(() => {
      commit(partial);
      end(stateAfterLastWords);
    }, deps.stopTimeoutMs ?? STOP_TIMEOUT_MS);
  };

  const stop = () => {
    if (state.phase === "starting") return cancel();
    if (state.phase !== "listening") return;
    level = 0;
    set({ phase: "stopping" });
    stopTimer = setTimeout(() => void finish(), deps.stopTailMs ?? STOP_TAIL_MS);
  };

  const lost = () => {
    if (state.phase === "starting") {
      port?.postMessage({ type: "cancel" });
      return end(MICROPHONE_LOST);
    }
    if (state.phase !== "listening") return;
    stateAfterLastWords = MICROPHONE_LOST;
    level = 0;
    set({ phase: "stopping" });
    void finish();
  };

  const cancel = () => {
    if (state.phase === "idle" || state.phase === "error") {
      if (state.phase === "error") set({ phase: "idle" });
      return;
    }
    port?.postMessage({ type: "cancel" });
    end({ phase: "idle" });
  };

  return { state: () => state, level: () => level, start, stop, cancel };
}

/**
 * `text` as it should follow `before` in the draft: a space between words, none after a newline,
 * nor before a line break or punctuation that closes what came before, such as a spoken "comma".
 */
export const spacedAfter = (before: string, text: string): string =>
  before === "" || /\s$/.test(before) || /^[\n,;:!?)\]}]/.test(text) ? text : ` ${text}`;
