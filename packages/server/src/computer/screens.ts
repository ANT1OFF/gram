import type { ComputerViewEvent, ThreadId } from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { hyprlandScreenDriver, type LiveScreen, type ScreenDriver } from "./private-screen.ts";

type ScreenEvent = Extract<ComputerViewEvent, { type: "screen" }>;
type FrameEvent = Extract<ComputerViewEvent, { type: "frame" }>;

export interface ComputerScreensShape {
  /** Why this server can run no private screen; `undefined` when it can. */
  unavailable(): string | undefined;
  /** The thread whose screen is up or starting. A screen is one thread's, never shared. */
  owner(): ThreadId | undefined;
  /** Whether the screen that is up or starting is `threadId`'s own. */
  uses(threadId: ThreadId): boolean;
  /**
   * `threadId`'s screen, started if it has none. Another thread's screen is ended first, with
   * everything on it, so no thread ever sees or drives what another started.
   */
  screenFor(threadId: ThreadId): Promise<LiveScreen>;
  /** Says what was just done on the screen, to whoever watches. */
  acted(threadId: ThreadId, summary: string): void;
  /** The screen now and its newest picture, to whoever watches; the JPEG is returned. */
  look(): Promise<Buffer | undefined>;
  /**
   * Watches the screen: what it is now at once, then each change and, unless `frames` is false,
   * each frame. The screen is captured only while someone watches its frames. Returns the end.
   */
  watch(listener: (event: ComputerViewEvent) => void, frames?: boolean): () => void;
  /**
   * Ends the screen and everything on it. With `threadId`, only when the screen is that thread's;
   * says whether it ended one.
   */
  stop(threadId?: ThreadId): Promise<boolean>;
}

const FRAME_MS = 400;
const ACTION_MAX = 200;
/** A screen nobody has acted on for this long is ended, so no output is left parked. */
export const IDLE_STOP_MS = 15 * 60_000;

const NO_SCREEN: ScreenEvent = { type: "screen", screen: null };

export const createComputerScreens = (
  driver: ScreenDriver,
  options: { readonly frameMs?: number; readonly idleStopMs?: number } = {},
): ComputerScreensShape => {
  const frameMs = options.frameMs ?? FRAME_MS;
  const idleStopMs = options.idleStopMs ?? IDLE_STOP_MS;
  const listeners = new Set<(event: ComputerViewEvent) => void>();
  const viewers = new Set<(event: ComputerViewEvent) => void>();
  let live: LiveScreen | undefined;
  let owner: ThreadId | undefined;
  let starting: Promise<LiveScreen> | undefined;
  let state: ScreenEvent = NO_SCREEN;
  let frame: FrameEvent | undefined;
  let lastJpeg: Buffer | undefined;
  let frames: ReturnType<typeof setInterval> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let looking = false;

  const tell = (event: ComputerViewEvent) => {
    for (const listener of Array.from(event.type === "frame" ? viewers : listeners))
      listener(event);
  };
  const say = (next: ScreenEvent) => {
    state = next;
    tell(next);
  };
  const forget = () => {
    live = undefined;
    owner = undefined;
    starting = undefined;
    frame = undefined;
    lastJpeg = undefined;
    clearInterval(frames);
    frames = undefined;
    clearTimeout(idle);
    idle = undefined;
  };
  const look = async (): Promise<Buffer | undefined> => {
    const screen = live;
    if (screen === undefined) return undefined;
    const jpeg = await screen.capture();
    if (live !== screen) return undefined;
    if (lastJpeg === undefined || !lastJpeg.equals(jpeg)) {
      lastJpeg = jpeg;
      frame = {
        type: "frame",
        jpeg: jpeg.toString("base64"),
        width: screen.width,
        height: screen.height,
      };
      tell(frame);
    }
    return jpeg;
  };
  const tick = () => {
    if (looking || viewers.size === 0) return;
    looking = true;
    void look()
      .catch(() => undefined)
      .finally(() => {
        looking = false;
      });
  };
  const stop = async (threadId?: ThreadId) => {
    if (threadId !== undefined && owner !== threadId) return false;
    const had = owner !== undefined;
    const screen = live ?? (await starting?.catch(() => undefined));
    forget();
    say(NO_SCREEN);
    await screen?.stop();
    return had;
  };
  const restIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(() => void stop(), idleStopMs);
    idle.unref();
  };

  return {
    unavailable: () => driver.unavailable(),
    owner: () => owner,
    uses: (threadId) => owner === threadId,
    screenFor: async (threadId) => {
      if (owner !== undefined && owner !== threadId) await stop();
      if (live === undefined) {
        if (starting === undefined) {
          owner = threadId;
          say({ type: "screen", screen: null, status: { kind: "starting" } });
          starting = driver.start().then(
            (screen) => {
              live = screen;
              starting = undefined;
              screen.onEnded(() => {
                if (live !== screen) return;
                forget();
                say(NO_SCREEN);
              });
              frames = setInterval(tick, frameMs);
              frames.unref();
              return screen;
            },
            (error: unknown) => {
              starting = undefined;
              owner = undefined;
              say({
                type: "screen",
                screen: null,
                status: {
                  kind: "failed",
                  message: error instanceof Error ? error.message : "The screen didn't start.",
                },
              });
              throw error;
            },
          );
        }
        await starting;
      }
      const screen = live;
      if (screen === undefined || owner !== threadId)
        throw new Error("The private screen was stopped.");
      if (state.screen?.threadId !== threadId)
        say({
          type: "screen",
          screen: { width: screen.width, height: screen.height, threadId },
        });
      restIdle();
      return screen;
    },
    acted: (threadId, summary) => {
      const screen = live;
      if (screen === undefined || owner !== threadId) return;
      restIdle();
      say({
        type: "screen",
        screen: {
          width: screen.width,
          height: screen.height,
          threadId,
          action: { summary: summary.slice(0, ACTION_MAX), at: Date.now() },
        },
      });
    },
    look,
    watch: (listener, withFrames = true) => {
      listeners.add(listener);
      listener(state);
      if (withFrames) {
        viewers.add(listener);
        if (frame !== undefined) listener(frame);
        tick();
      }
      return () => {
        listeners.delete(listener);
        viewers.delete(listener);
      };
    },
    stop,
  };
};

/**
 * What starts a private screen. Unprovided, it is this machine's Hyprland; a test provides one so
 * what a session is given doesn't depend on the machine the test runs on.
 */
export class ScreenDriverChoice extends Context.Service<ScreenDriverChoice, ScreenDriver>()(
  "@gram/server/ScreenDriverChoice",
) {}

/** The private screen this server runs for one thread at a time, and who watches it. */
export class ComputerScreens extends Context.Service<ComputerScreens, ComputerScreensShape>()(
  "@gram/server/ComputerScreens",
) {
  static readonly layer: Layer.Layer<ComputerScreens> = Layer.effect(
    ComputerScreens,
    Effect.acquireRelease(
      Effect.gen(function* () {
        const chosen = yield* Effect.serviceOption(ScreenDriverChoice);
        const driver = Option.getOrElse(chosen, () => hyprlandScreenDriver());
        void driver.reap().catch(() => undefined);
        return createComputerScreens(driver);
      }),
      (screens) => Effect.promise(() => screens.stop().catch(() => undefined)),
    ),
  );
}
