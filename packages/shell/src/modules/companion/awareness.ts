import { execFile } from "node:child_process";

import {
  appNameOf,
  CompanionLookMode,
  isHiddenWindow,
  screenContextOf,
  screenLabel,
  type ScreenContext,
} from "@gram/contracts";
import type { CompanionAwareness, CompanionLook } from "@gram/contracts/desktop-bridge";
import * as Schema from "effect/Schema";

import type { Box } from "./geometry.ts";
import { hyprlandRequest } from "./hyprland.ts";

const CAPTURE_MAX_BYTES = 48 * 1024 * 1024;
const CAPTURE_TIMEOUT_MS = 5000;

/** A window as Hyprland lists it, as far as knowing and capturing it needs. */
export interface HyprWindow {
  readonly address: string;
  /** The window's ext-foreign-toplevel identifier, which `grim -T` captures it by. */
  readonly stableId: string | undefined;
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

const parsed = (json: string, what: string): unknown => {
  try {
    return JSON.parse(json);
  } catch {
    throw new Error(`Hyprland's ${what} couldn't be read`);
  }
};

/** `j/clients` as the windows `lastFocused` picks from. A reply that won't parse names no title. */
export function readWindows(json: string): readonly HyprWindow[] {
  const value: unknown = parsed(json, "window list");
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown): HyprWindow[] => {
    if (!isRecord(entry)) return [];
    const at = pair(entry["at"]);
    const size = pair(entry["size"]);
    const workspace = idOf(entry["workspace"]);
    const { address, pid, title, focusHistoryID, monitor, stableId } = entry;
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
        stableId:
          typeof stableId === "string" && /^[0-9a-f]{1,16}$/i.test(stableId) ? stableId : undefined,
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
  const value: unknown = parsed(json, "monitor list");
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

/** Whether `window` is on the hidden list by the name people read, its raw class or its title. */
export const isHiddenHyprWindow = (window: HyprWindow, hidden: readonly string[]): boolean =>
  isHiddenWindow({ app: appNameOf(window.cls), title: window.title }, hidden) ||
  isHiddenWindow({ app: window.cls }, hidden);

/** What `window` is, as the companion may send it under `hidden`. */
export const hyprScreenContext = (
  window: HyprWindow,
  hidden: readonly string[],
): ScreenContext | undefined => {
  const screen = screenContextOf({ app: appNameOf(window.cls), title: window.title }, hidden);
  return screen !== undefined && isHiddenHyprWindow(window, hidden)
    ? { app: screen.app, hidden: true }
    : screen;
};

/** `grim`'s arguments for one window's own surface, without anything drawn over it. */
export const grimWindowArgs = (window: HyprWindow): readonly string[] | undefined =>
  window.stableId === undefined ? undefined : ["-T", window.stableId];

class GrimMissing extends Error {}

/** `grim`'s complaint when it predates `-T`. */
export const grimTooOld = (stderr: string): boolean =>
  /invalid option|unrecognized option|unknown option/i.test(stderr) && /\bT\b/.test(stderr);

const runGrim = (args: readonly string[], env: NodeJS.ProcessEnv): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    execFile(
      "grim",
      [...args, "-"],
      { env, encoding: "buffer", maxBuffer: CAPTURE_MAX_BYTES, timeout: CAPTURE_TIMEOUT_MS },
      (error, stdout, stderr) => {
        if (error === null) resolve(new Uint8Array(stdout));
        else
          reject(
            ("code" in error && error.code === "ENOENT") || grimTooOld(String(stderr))
              ? new GrimMissing()
              : error,
          );
      },
    );
  });

/**
 * What the companion knows and captures of the person's own screen under Hyprland. Both read the
 * compositor only when called; nothing here watches or keeps anything. A picture is of one
 * window's own surface (`grim -T`), so neither the companion nor any window over it is in it.
 */
export function hyprlandAwareness(options: {
  readonly socket: string;
  /** Whether a window is the companion's own, which is never what the person is in. */
  readonly isCompanion: (window: HyprWindow) => boolean;
  readonly env?: NodeJS.ProcessEnv;
}) {
  const env = options.env ?? process.env;
  const read = async () => {
    const [clients, monitors] = await Promise.all([
      hyprlandRequest(options.socket, "j/clients"),
      hyprlandRequest(options.socket, "j/monitors"),
    ]);
    const windows = readWindows(clients);
    const companion = windows.find(options.isCompanion);
    const focused = lastFocused(windows, companion?.address);
    return {
      focused:
        focused !== undefined && onScreen(focused, readScreens(monitors)) ? focused : undefined,
      any: focused !== undefined,
    };
  };

  return {
    async focused(hidden: readonly string[]): Promise<ScreenContext | undefined> {
      const { focused } = await read();
      return focused === undefined ? undefined : hyprScreenContext(focused, hidden);
    },

    /**
     * One picture of the window the person was last in. Refuses a hidden app or title, a window
     * that isn't on screen, and one other than `expect` (the label the person was shown).
     */
    async look(hidden: readonly string[], expect?: string): Promise<CompanionLook> {
      const { focused, any } = await read();
      if (focused === undefined) return { ok: false, reason: any ? "offscreen" : "none" };
      if (isHiddenHyprWindow(focused, hidden)) return { ok: false, reason: "hidden" };
      const screen = hyprScreenContext(focused, hidden);
      if (screen === undefined) return { ok: false, reason: "none" };
      if (expect !== undefined && screenLabel(screen) !== expect)
        return { ok: false, reason: "changed" };
      const args = grimWindowArgs(focused);
      if (args === undefined) return { ok: false, reason: "unsupported" };
      try {
        const png = await runGrim(args, env);
        return {
          ok: true,
          png,
          app: screen.app,
          ...(screen.title === undefined ? {} : { title: screen.title }),
        };
      } catch (error) {
        return { ok: false, reason: error instanceof GrimMissing ? "unsupported" : "failed" };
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
):
  | {
      readonly trigger: "control" | "message";
      readonly expect?: string;
      readonly unasked: boolean;
    }
  | undefined => {
  if (!isRecord(input)) return undefined;
  const { trigger, expect } = input;
  const unasked = input["unasked"] === true;
  if (trigger !== "control" && trigger !== "message") return undefined;
  if (expect === undefined) return { trigger, unasked };
  return typeof expect === "string" && expect.length <= 400
    ? { trigger, expect, unasked }
    : undefined;
};

/** The awareness settings a companion page passed, or `undefined` when they aren't. */
export const readAwareness = (input: unknown): CompanionAwareness | undefined => {
  if (!isRecord(input) || typeof input["ambient"] !== "boolean") return undefined;
  const hidden = readHidden(input["hidden"]);
  const look = input["look"];
  if (hidden === undefined || !Schema.is(CompanionLookMode)(look)) return undefined;
  return { ambient: input["ambient"], look, hidden };
};
