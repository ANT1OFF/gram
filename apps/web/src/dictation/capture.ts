import { SPEECH_SAMPLE_RATE } from "@gram/contracts";

import type { Capture } from "./session";

/** How long a flush waits for the audio thread, which a lost device can stop answering. */
export const FLUSH_TIMEOUT_MS = 100;

/** How long "Keep microphone ready" holds the microphone after the last sign of dictating. */
export const KEEP_READY_MS = 2 * 60_000;

/**
 * The whole frames a ready microphone keeps. With the part-frame the worklet holds, a press gets
 * the 400–500 ms before it, about Hex's 450 ms.
 */
export const PRE_ROLL_FRAMES = 4;

export interface Microphone {
  /** Builds the audio graph ahead of a start, which leaves the microphone itself alone. */
  warm(): void;
  /** Turns "Keep microphone ready" on or off; off lets go of a held microphone at once. */
  keepReady(on: boolean): void;
  /** With `keepReady` on, opens the microphone, or holds it for longer, for `KEEP_READY_MS`. */
  ready(): void;
  /** Closes the microphone at once, held or in use. The next `start` opens it again. */
  letGo(): void;
  /**
   * Calls `onFrame` with each 100 ms of mono audio at 16 kHz, a ready microphone's pre-roll first.
   * Rejects with the `getUserMedia` error. `onLost` says the device went away during the capture,
   * which hears only silence from then on and is still the caller's to stop.
   */
  start(onFrame: (samples: Float32Array) => void, onLost?: () => void): Promise<Capture>;
}

interface Graph {
  readonly context: AudioContext;
  readonly node: AudioWorkletNode;
  flush(): Promise<void>;
}

interface Open {
  readonly stream: MediaStream;
  readonly source: MediaStreamAudioSourceNode;
  readonly graph: Graph;
}

const isLive = (stream: MediaStream): boolean =>
  stream.getAudioTracks().some((track) => track.readyState === "live");

const tell = (node: AudioWorkletNode, message: "start" | "stop" | "flush") =>
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a MessagePort has no origin
  node.port.postMessage(message);

/**
 * The window's microphone. Echo cancellation and noise suppression stay on: dictation happens
 * beside speakers and keyboards.
 *
 * The audio graph stays built between dictations, suspended so no audio device stays open. The
 * microphone is opened on a press and let go with its stop, unless "Keep microphone ready" holds
 * it open, for `KEEP_READY_MS` after the last sign of dictating. While held, the newest frames sit
 * in memory, replaced as they age, and go nowhere unless a press takes them as its pre-roll.
 */
export function createMicrophone(): Microphone {
  let built: Promise<Graph> | undefined;
  let opened: Promise<Open> | undefined;
  let sink: ((samples: Float32Array) => void) | undefined;
  let onLost: (() => void) | undefined;
  let preRoll: Float32Array[] = [];
  let keeping = false;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;

  const onFrame = (samples: Float32Array) => {
    if (sink !== undefined) return sink(samples);
    if (opened === undefined) return;
    preRoll.push(samples);
    if (preRoll.length > PRE_ROLL_FRAMES) preRoll.shift();
  };

  const build = async (): Promise<Graph> => {
    const context = new AudioContext({
      sampleRate: SPEECH_SAMPLE_RATE,
      latencyHint: "interactive",
    });
    try {
      const { default: workletUrl } = await import("./capture-worklet?worker&url");
      await context.audioWorklet.addModule(workletUrl);
      const node = new AudioWorkletNode(context, "gram-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 0,
      });
      let flushed: (() => void) | undefined;
      node.port.addEventListener("message", (event: MessageEvent<Float32Array | "flushed">) => {
        if (event.data === "flushed") flushed?.();
        else onFrame(event.data);
      });
      node.port.start();
      if (opened === undefined) await context.suspend();
      return {
        context,
        node,
        flush: () =>
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, FLUSH_TIMEOUT_MS);
            flushed = () => {
              clearTimeout(timer);
              resolve();
            };
            tell(node, "flush");
          }),
      };
    } catch (error) {
      void context.close();
      throw error;
    }
  };

  const graph = (): Promise<Graph> => {
    built ??= build().catch((error: unknown) => {
      built = undefined;
      throw error;
    });
    return built;
  };

  const open = async (): Promise<Open> => {
    const [stream, audio] = await Promise.allSettled([
      navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      }),
      graph(),
    ]);
    if (stream.status === "rejected") throw stream.reason;
    if (audio.status === "rejected") {
      for (const track of stream.value.getTracks()) track.stop();
      throw audio.reason;
    }
    const { context, node } = audio.value;
    const source = context.createMediaStreamSource(stream.value);
    source.connect(node);
    tell(node, "start");
    void context.resume();
    for (const track of stream.value.getAudioTracks()) track.addEventListener("ended", deviceGone);
    return { stream: stream.value, source, graph: audio.value };
  };

  const close = ({ stream, source, graph: { context, node } }: Open) => {
    source.disconnect();
    for (const track of stream.getTracks()) track.stop();
    if (opened !== undefined) return;
    tell(node, "stop");
    void context.suspend();
  };

  const letGo = () => {
    clearTimeout(holdTimer);
    holdTimer = undefined;
    preRoll = [];
    const closing = opened;
    opened = undefined;
    void closing?.then(close, () => undefined);
  };

  const deviceGone = () => {
    if (sink === undefined) letGo();
    else onLost?.();
  };

  const acquire = (): Promise<Open> => {
    const opening = (opened ??= open());
    void opening.catch(() => {
      if (opened === opening) opened = undefined;
    });
    return opening;
  };

  const hold = () => {
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => {
      if (sink === undefined) letGo();
    }, KEEP_READY_MS);
  };

  const live = async (): Promise<boolean> => {
    const stream = (await opened?.catch(() => undefined))?.stream;
    return stream !== undefined && isLive(stream);
  };

  return {
    warm: () => void graph().catch((error: unknown) => console.warn("dictation", error)),
    keepReady: (on) => {
      keeping = on;
      if (!on && sink === undefined) letGo();
    },
    ready: () => {
      if (!keeping || sink !== undefined) return;
      hold();
      acquire().catch((error: unknown) => console.warn("dictation", error));
    },
    letGo: () => {
      sink = undefined;
      letGo();
    },
    start: async (deliver, lost) => {
      clearTimeout(holdTimer);
      if (opened !== undefined && sink === undefined && !(await live())) letGo();
      const held = preRoll;
      preRoll = [];
      for (const frame of held) deliver(frame);
      sink = deliver;
      onLost = lost;
      let audio: Open;
      try {
        audio = await acquire();
      } catch (error) {
        if (sink === deliver) sink = undefined;
        throw error;
      }
      return {
        flush: () => (sink === deliver ? audio.graph.flush() : Promise.resolve()),
        stop: () => {
          if (sink !== deliver) return;
          sink = undefined;
          preRoll = [];
          if (keeping && isLive(audio.stream)) hold();
          else letGo();
        },
      };
    },
  };
}

/** The one microphone a window dictates from, whichever composer has it. */
export const microphone = createMicrophone();
