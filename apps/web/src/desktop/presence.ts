import { useSyncExternalStore } from "react";

import { sleep } from "@/lib/sleep";

/** No input in a focused window for this long counts as away. */
export const IDLE_AFTER_MS = 3 * 60_000;

const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

export interface PresenceSignals {
  /** The document isn't hidden: not minimised, on another Space or covered. */
  readonly visible: boolean;
  readonly focused: boolean;
  /** Since the last input in the window, or since it gained focus. */
  readonly idleMs: number;
  /** What the operating system says; `null` where it can't say, as in a browser. */
  readonly system: boolean | null;
}

/**
 * The person is in this window: it is on screen and focused, they touched it within
 * `IDLE_AFTER_MS`, and the operating system doesn't say they're away (asleep, locked, switched
 * out). Focus alone isn't presence: a window left in front of an empty desk keeps it.
 */
export const isPresent = ({ visible, focused, idleMs, system }: PresenceSignals): boolean =>
  visible && focused && idleMs < IDLE_AFTER_MS && system !== false;

interface InputEvent {
  readonly isTrusted: boolean;
}

export interface PresenceHost {
  readonly window: {
    addEventListener(type: string, listener: (event: InputEvent) => void, options?: object): void;
  };
  readonly document: {
    readonly visibilityState: DocumentVisibilityState;
    hasFocus(): boolean;
    addEventListener(type: string, listener: () => void): void;
  };
  readonly now: () => number;
  /** Resolves after `ms`. */
  readonly sleep: (ms: number) => Promise<void>;
  readonly system?: {
    get(): Promise<boolean | null>;
    onChange(callback: (present: boolean | null) => void): () => void;
  };
}

export interface Presence {
  readonly present: () => boolean;
  /** When the person last touched the window, on `now`'s clock. */
  readonly lastInputAt: () => number;
  /** Since the last input; how long ago they left a window that is still focused. */
  readonly idleMs: () => number;
  /**
   * How many times the person has come back after being away `IDLE_AFTER_MS` or more: what was
   * decided as a view opened ("Since you left", the "New" line) is decided again then.
   */
  readonly returns: () => number;
  /** Calls `listener` whenever `present()` changes; returns the unsubscribe. */
  readonly subscribe: (listener: () => void) => () => void;
}

/**
 * Watches one window for the person: input they made (never a script's), focus, visibility and,
 * in the desktop shell, the operating system's word. Starts as if they just touched it, since
 * opening the window is their doing.
 */
export const watchPresence = (host: PresenceHost): Presence => {
  let lastInput = host.now();
  let system: boolean | null = null;
  let timer = false;
  const listeners = new Set<() => void>();
  const signals = (): PresenceSignals => ({
    visible: host.document.visibilityState !== "hidden",
    focused: host.document.hasFocus(),
    idleMs: host.now() - lastInput,
    system,
  });
  const present = () => isPresent(signals());
  let was = present();
  let leftAt = lastInput;
  let returns = 0;
  const publish = () => {
    const now = present();
    if (now && !timer) {
      timer = true;
      void host.sleep(Math.max(0, lastInput + IDLE_AFTER_MS - host.now())).then(() => {
        timer = false;
        publish();
      });
    }
    if (now === was) return;
    was = now;
    if (!now) leftAt = lastInput;
    else if (host.now() - leftAt >= IDLE_AFTER_MS) returns += 1;
    for (const listener of listeners) listener();
  };
  const touched = (event: InputEvent) => {
    if (!event.isTrusted) return;
    lastInput = host.now();
    publish();
  };
  for (const type of INPUT_EVENTS)
    host.window.addEventListener(type, touched, { capture: true, passive: true });
  host.window.addEventListener("focus", () => {
    lastInput = host.now();
    publish();
  });
  host.window.addEventListener("blur", publish);
  host.document.addEventListener("visibilitychange", publish);
  const told = (said: boolean | null) => {
    system = said;
    publish();
  };
  host.system?.onChange(told);
  host.system
    ?.get()
    .then(told)
    .catch(() => undefined);
  publish();
  return {
    present,
    lastInputAt: () => lastInput,
    idleMs: () => host.now() - lastInput,
    returns: () => returns,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};

let shared: Presence | undefined;

/** This window's presence, watched from the first call on. */
export const presence = (): Presence => {
  shared ??= watchPresence({
    window,
    document,
    now: () => performance.now(),
    sleep,
    ...(window.gram?.systemPresence === undefined ? {} : { system: window.gram.systemPresence }),
  });
  return shared;
};

/** Whether the person is in this window now (see `isPresent`), as `watched` tells it. */
export const usePresent = (watched: Presence = presence()): boolean =>
  useSyncExternalStore(watched.subscribe, watched.present);

const subscribe = (listener: () => void) => presence().subscribe(listener);

const returns = () => presence().returns();

/** `Presence.returns`, for a key that re-decides a view when the person comes back. */
export const useReturns = (): number => useSyncExternalStore(subscribe, returns);
