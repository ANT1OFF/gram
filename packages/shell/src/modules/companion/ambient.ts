import type { CompanionPointer, CompanionSurroundings } from "@gram/contracts/desktop-bridge";

import { distanceTo } from "./aside.ts";
import type { Point } from "./follow.ts";
import type { Box } from "./geometry.ts";
import {
  isSurroundingsEvent,
  readActiveWindow,
  recordingIn,
  sameSurroundings,
  screencastOf,
  visibleClasses,
  type ActiveWindow,
} from "./surroundings.ts";

/** The pointer this close to the icon is near it. */
export const NEAR_PX = 48;
/** Resting on the icon this long means it. */
export const REST_MS = 700;
/** Polled this often while the pointer is within `CLOSE_PX`, and `FAR_MS` otherwise. */
export const NEAR_POLL_MS = 100;
export const FAR_POLL_MS = 500;
const CLOSE_PX = 240;
const REFRESH_MS = 120;
/**
 * A look that failed, first or while a share's end waits on one, is tried again this often: until
 * one works the page stays quiet.
 */
export const RETRY_LOOK_MS = 1000;
/** How often the focused window is looked at for one dropped on the icon: a drag sends no events. */
export const ACTIVE_POLL_MS = 1000;

export interface AmbientDeps {
  /** Hyprland's request and event sockets, under Hyprland; absent elsewhere. */
  readonly hyprland?: {
    readonly request: (command: string) => Promise<string>;
    readonly events: (onLine: (line: string) => void) => () => void;
  };
  /** Starts telling idle and active; returns its stop. */
  readonly idle: (handlers: {
    readonly onIdle: (since: number) => void;
    readonly onActive: () => void;
  }) => () => void;
  readonly cursor: () => Promise<Point | undefined>;
  /** Where the icon is now, or nothing while it isn't shown. */
  readonly icon: () => Box | undefined;
  readonly dragging: () => boolean;
  /** The focused window is the companion itself. */
  readonly isSelf: (active: ActiveWindow) => boolean;
  readonly onSurroundings: (surroundings: CompanionSurroundings) => void;
  /**
   * Whether a screen share is going, as followed from before this started: read at the first look,
   * unless a share event came here first.
   */
  readonly sharing?: () => boolean;
  readonly onPointer: (pointer: CompanionPointer) => void;
  /** Told the focused window after each look, for stepping aside from one dropped on the icon. */
  readonly onActive?: (active: ActiveWindow | undefined, clientsJson?: string) => void;
  readonly now?: () => number;
  readonly log?: (message: string, error?: unknown) => void;
}

/**
 * Watches what goes on around the companion: a fullscreen window, a screen share, the windows on
 * show, idle and back, and the pointer against the icon. The surroundings are told once as they
 * are when it starts (under Hyprland after a first look at the desktop that worked; until then
 * nothing is told, so the page stays quiet), then only when they change; a look that comes back
 * after a newer one started is dropped. A share is on while the last share event says so or the
 * last look saw an output being copied; a share's end waits for a look to confirm it, since
 * another share may still be going.
 */
export function watchAmbient(deps: AmbientDeps): () => void {
  const now = deps.now ?? Date.now;
  let stopped = false;
  const watched = deps.hyprland !== undefined;
  let told: CompanionSurroundings | undefined;
  let state: CompanionSurroundings = {
    fullscreen: false,
    sharing: false,
    classes: [],
    watched,
  };
  let looks = 0;
  let looked = !watched;
  let heard = false;
  let shareEvent = false;
  let recorded = false;
  let ending = false;
  const share = () => {
    state = { ...state, sharing: shareEvent || recorded || ending };
  };
  const firstLook = () => {
    looked = true;
    if (!heard && deps.sharing !== undefined) shareEvent = deps.sharing();
  };
  let pointer: CompanionPointer = { near: false, rested: false };
  let restingSince: number | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;

  const tell = () => {
    if (stopped || !looked || (told !== undefined && sameSurroundings(told, state))) return;
    told = state;
    deps.onSurroundings(state);
  };

  const refresh = async () => {
    const hyprland = deps.hyprland;
    if (hyprland === undefined || stopped) return;
    const look = ++looks;
    try {
      const [activeJson, clientsJson, monitorsJson] = await Promise.all([
        hyprland.request("j/activewindow"),
        hyprland.request("j/clients"),
        hyprland.request("j/monitors"),
      ]);
      if (look !== looks) return;
      const seenRecording = recordingIn(monitorsJson);
      if (seenRecording === undefined) throw new Error("Hyprland's monitors were unreadable");
      const active = readActiveWindow(activeJson);
      const fullscreen = active !== undefined && active.fullscreen && !deps.isSelf(active);
      state = { ...state, fullscreen, classes: visibleClasses(clientsJson, monitorsJson) };
      recorded = seenRecording;
      ending = false;
      if (!looked) firstLook();
      share();
      tell();
      deps.onActive?.(active, clientsJson);
    } catch (error) {
      deps.log?.("companion: surroundings", error);
      if (look !== looks || stopped || (looked && !ending)) return;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        void refresh();
      }, RETRY_LOOK_MS);
    }
  };

  const dropLooksReadBeforeThis = () => {
    looks += 1;
  };

  const soon = () => {
    if (refreshTimer !== undefined) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      void refresh();
    }, REFRESH_MS);
  };

  const stopEvents = deps.hyprland?.events((line) => {
    const sharing = screencastOf(line);
    if (sharing !== undefined) {
      heard = true;
      dropLooksReadBeforeThis();
      if (!sharing && state.sharing) ending = true;
      shareEvent = sharing;
      share();
      tell();
      soon();
      return;
    }
    if (isSurroundingsEvent(line)) soon();
  });

  if (watched) void refresh();
  else tell();

  const stopIdle = deps.idle({
    onIdle: (since) => {
      state = { ...state, idleSince: since };
      tell();
    },
    onActive: () => {
      const { idleSince: _gone, ...rest } = state;
      state = rest;
      tell();
    },
  });

  const poll = async () => {
    if (stopped) return;
    let wait = FAR_POLL_MS;
    try {
      const icon = deps.icon();
      const at = icon === undefined ? undefined : await deps.cursor();
      if (icon !== undefined && at !== undefined) {
        const held = deps.dragging();
        const distance = held ? 0 : distanceTo(at, icon);
        const near = distance <= NEAR_PX;
        if (held) restingSince = now() - REST_MS;
        else if (distance !== 0) restingSince = undefined;
        else restingSince ??= now();
        const rested = restingSince !== undefined && now() - restingSince >= REST_MS;
        if (near !== pointer.near || rested !== pointer.rested) {
          pointer = { near, rested };
          deps.onPointer(pointer);
        }
        if (distance <= CLOSE_PX) wait = NEAR_POLL_MS;
      } else if (pointer.near || pointer.rested) {
        pointer = { near: false, rested: false };
        restingSince = undefined;
        deps.onPointer(pointer);
      }
    } catch (error) {
      deps.log?.("companion: pointer", error);
    }
    if (!stopped) pollTimer = setTimeout(() => void poll(), wait);
  };

  const hyprland = deps.hyprland;
  const onActive = deps.onActive;
  const activeTimer =
    hyprland === undefined || onActive === undefined
      ? undefined
      : setInterval(() => {
          if (deps.icon() === undefined) return;
          hyprland.request("j/activewindow").then(
            (json) => {
              if (!stopped) onActive(readActiveWindow(json));
            },
            (error: unknown) => deps.log?.("companion: active window", error),
          );
        }, ACTIVE_POLL_MS);

  void refresh();
  void poll();
  return () => {
    if (activeTimer !== undefined) clearInterval(activeTimer);
    stopped = true;
    stopEvents?.();
    stopIdle();
    if (refreshTimer !== undefined) clearTimeout(refreshTimer);
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    if (pollTimer !== undefined) clearTimeout(pollTimer);
  };
}
