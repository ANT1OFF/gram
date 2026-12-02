import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

import { appNameOf, isHiddenWindow, screenContextOf, type ScreenContext } from "@gram/contracts";
import type { CompanionLook } from "@gram/contracts/desktop-bridge";

import type { Box } from "./geometry.ts";
import { dispatched, hyprlandRequest } from "./hyprland.ts";

const CAPTURE_MAX_BYTES = 48 * 1024 * 1024;
const CAPTURE_TIMEOUT_MS = 5000;

/** A window as Hyprland lists it, as far as knowing and capturing it needs. */
export interface HyprWindow {
  readonly address: string;
  readonly pid: number;
  readonly cls: string;
  readonly title: string;
  readonly box: Box;
  readonly workspace: number;
  readonly monitor: number;
  readonly focusHistory: number;
  readonly shown: boolean;
}

/** A monitor as Hyprland lists it: its name, box in layout pixels and the workspaces it shows. */
export interface HyprScreen {
  readonly id: number;
  readonly name: string;
  readonly box: Box;
  readonly shows: readonly number[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pair = (value: unknown): readonly [number, number] | undefined =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === "number" &&
  typeof value[1] === "number"
    ? [value[0], value[1]]
    : undefined;

const idOf = (value: unknown): number | undefined =>
  isRecord(value) && typeof value["id"] === "number" ? value["id"] : undefined;

/** `j/clients` as the windows `lastFocused` picks from. */
export function readWindows(json: string): readonly HyprWindow[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown): HyprWindow[] => {
    if (!isRecord(entry)) return [];
    const at = pair(entry["at"]);
    const size = pair(entry["size"]);
    const workspace = idOf(entry["workspace"]);
    const { address, pid, title, focusHistoryID, monitor } = entry;
    const cls = entry["class"];
    if (
      typeof address !== "string" ||
      typeof pid !== "number" ||
      typeof cls !== "string" ||
      typeof title !== "string" ||
      typeof focusHistoryID !== "number" ||
      typeof monitor !== "number" ||
      at === undefined ||
      size === undefined ||
      workspace === undefined
    )
      return [];
    return [
      {
        address,
        pid,
        cls,
        title,
        box: { x: at[0], y: at[1], width: size[0], height: size[1] },
        workspace,
        monitor,
        focusHistory: focusHistoryID,
        shown: entry["mapped"] !== false && entry["hidden"] !== true && entry["visible"] !== false,
      },
    ];
  });
}

/** `j/monitors` as the screens a window may be shown on. */
export function readScreens(json: string): readonly HyprScreen[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown): HyprScreen[] => {
    if (!isRecord(entry)) return [];
    const { id, name, x, y, width, height, scale } = entry;
    if (
      typeof id !== "number" ||
      typeof name !== "string" ||
      typeof x !== "number" ||
      typeof y !== "number" ||
      typeof width !== "number" ||
      typeof height !== "number"
    )
      return [];
    const factor = typeof scale === "number" && scale > 0 ? scale : 1;
    const shows = [idOf(entry["activeWorkspace"]), idOf(entry["specialWorkspace"])].filter(
      (each): each is number => each !== undefined && each !== 0,
    );
    return [
      {
        id,
        name,
        box: { x, y, width: Math.round(width / factor), height: Math.round(height / factor) },
        shows,
      },
    ];
  });
}

/**
 * The window the person was last in that isn't the companion: the one Hyprland focused most
 * recently among those not at `companion`. Clicking the companion focuses it, so the window that
 * was focused just before is the one the person means.
 */
export const lastFocused = (
  windows: readonly HyprWindow[],
  companion: string | undefined,
): HyprWindow | undefined =>
  windows
    .filter((each) => each.address !== companion && each.focusHistory >= 0)
    .toSorted((a, b) => a.focusHistory - b.focusHistory)[0];

/** Whether `window` is on screen now: mapped, not hidden, on a workspace a monitor shows. */
export const onScreen = (window: HyprWindow, screens: readonly HyprScreen[]): boolean =>
  window.shown && screens.some((screen) => screen.shows.includes(window.workspace));

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** `grim`'s `-g` for `box`, in layout pixels. */
export const grimGeometry = (box: Box): string =>
  `${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)}`;

/** What to capture for "look at this": the window's own box, or its whole monitor. */
export const captureTarget = (
  window: HyprWindow,
  screens: readonly HyprScreen[],
  whole: boolean,
): { readonly box: Box; readonly output?: string } | undefined => {
  if (!whole) return { box: window.box };
  const screen = screens.find((each) => each.id === window.monitor);
  return screen === undefined ? undefined : { box: screen.box, output: screen.name };
};

const runGrim = (args: readonly string[], env: NodeJS.ProcessEnv): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    execFile(
      "grim",
      [...args, "-"],
      { env, encoding: "buffer", maxBuffer: CAPTURE_MAX_BYTES, timeout: CAPTURE_TIMEOUT_MS },
      (error, stdout) => {
        if (error !== null) reject(error);
        else resolve(new Uint8Array(stdout));
      },
    );
  });

/**
 * The dispatches that make the window at `address` fully see-through (`hidden`), or opaque again
 * as the companion is drawn otherwise. Hyprland 0.56 takes `opacity`, not `alpha`, and won't unset
 * it, so it goes back to 1 with the overrides lifted.
 */
export const seeThroughDispatches = (address: string, hidden: boolean): readonly string[] => {
  const prop = (name: string, value: string) =>
    `dispatch hl.dsp.window.set_prop({ prop = "${name}", value = "${value}", window = "address:${address}" })`;
  return hidden
    ? [
        prop("opacity", "0"),
        prop("opacity_inactive", "0"),
        prop("opacity_override", "1"),
        prop("opacity_inactive_override", "1"),
      ]
    : [
        prop("opacity", "1"),
        prop("opacity_inactive", "1"),
        prop("opacity_override", "unset"),
        prop("opacity_inactive_override", "unset"),
      ];
};

const seeThrough = async (socket: string, address: string, hidden: boolean): Promise<boolean> => {
  let ok = true;
  for (const command of seeThroughDispatches(address, hidden))
    ok = dispatched(await hyprlandRequest(socket, command)) && ok;
  return ok;
};

/**
 * What the companion knows and captures of the person's own screen under Hyprland. Both read the
 * compositor only when called; nothing here watches or keeps anything.
 */
export function hyprlandAwareness(options: {
  readonly socket: string;
  /** Whether a window is the companion's own, which is never what the person is in. */
  readonly isCompanion: (window: HyprWindow) => boolean;
  readonly env?: NodeJS.ProcessEnv;
  /** Waits for the compositor to draw a frame after the companion went see-through. */
  readonly settleMs?: number;
}) {
  const env = options.env ?? process.env;
  const read = async () => {
    const [clients, monitors] = await Promise.all([
      hyprlandRequest(options.socket, "j/clients"),
      hyprlandRequest(options.socket, "j/monitors"),
    ]);
    const windows = readWindows(clients);
    const companion = windows.find(options.isCompanion);
    return {
      screens: readScreens(monitors),
      companion,
      focused: lastFocused(windows, companion?.address),
    };
  };

  return {
    async focused(hidden: readonly string[]): Promise<ScreenContext | undefined> {
      const { focused } = await read();
      return focused === undefined
        ? undefined
        : screenContextOf({ app: appNameOf(focused.cls), title: focused.title }, hidden);
    },

    /**
     * One picture of the window the person was last in (or its whole monitor), with the companion
     * made fully see-through for that one frame when it overlaps, so it is never in the picture.
     * Refuses a hidden app or a window that isn't on screen.
     */
    async look(hidden: readonly string[], whole: boolean): Promise<CompanionLook> {
      const { focused, screens, companion } = await read();
      if (focused === undefined) return { ok: false, reason: "none" };
      const app = appNameOf(focused.cls);
      if (
        isHiddenWindow({ app, title: focused.title }, hidden) ||
        isHiddenWindow({ app: focused.cls }, hidden)
      )
        return { ok: false, reason: "hidden" };
      if (!onScreen(focused, screens)) return { ok: false, reason: "offscreen" };
      const target = captureTarget(focused, screens, whole);
      if (target === undefined) return { ok: false, reason: "offscreen" };
      const cover = companion !== undefined && overlaps(companion.box, target.box);
      if (cover && companion !== undefined) {
        if (!(await seeThrough(options.socket, companion.address, true))) {
          await seeThrough(options.socket, companion.address, false).catch(() => false);
          return { ok: false, reason: "failed" };
        }
        await sleep(options.settleMs ?? 80);
      }
      try {
        const png = await runGrim(
          target.output === undefined ? ["-g", grimGeometry(target.box)] : ["-o", target.output],
          env,
        );
        const screen = screenContextOf({ app, title: focused.title }, hidden);
        return {
          ok: true,
          png,
          app,
          ...(screen?.title === undefined ? {} : { title: screen.title }),
        };
      } catch {
        return { ok: false, reason: "failed" };
      } finally {
        if (cover && companion !== undefined)
          await seeThrough(options.socket, companion.address, false).catch(() => false);
      }
    },
  };
}

const HIDDEN_MAX = 200;
const HIDDEN_ENTRY_MAX = 120;

/** The hidden list a companion page passed, or `undefined` when it isn't one. */
export const readHidden = (input: unknown): readonly string[] | undefined => {
  if (!Array.isArray(input) || input.length > HIDDEN_MAX) return undefined;
  const entries = input.filter(
    (each): each is string => typeof each === "string" && each.length <= HIDDEN_ENTRY_MAX,
  );
  return entries.length === input.length ? entries : undefined;
};

/** A "look at this" request a companion page passed, or `undefined` when it isn't one. */
export const readLookRequest = (
  input: unknown,
): { readonly hidden: readonly string[]; readonly whole: boolean } | undefined => {
  if (!isRecord(input)) return undefined;
  const hidden = readHidden(input["hidden"]);
  const whole = input["whole"] ?? false;
  return hidden === undefined || typeof whole !== "boolean" ? undefined : { hidden, whole };
};
