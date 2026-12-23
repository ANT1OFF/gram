import { DEFAULT_PALETTE_ID, PRESET_PALETTES, type Palette } from "@gram/themes";

import { useSyncExternalStore } from "react";

import type { LookDefaults } from "@/embed/contract";

import { hostPaletteFor, type HostTheme } from "./host-theme";
import type { ThemePrefs } from "./theme";

const PRESETS: readonly Palette[] = PRESET_PALETTES;
const DEFAULT_PAIR: ReadonlySet<string> = new Set(
  PRESETS.filter((p) => p.id === DEFAULT_PALETTE_ID || p.pairId === DEFAULT_PALETTE_ID).map(
    (p) => p.id,
  ),
);

type LookPart = "accent" | "backdrop" | "surfaces" | "sidebar" | "sidebarIcons";

let current: LookDefaults | undefined;
const listeners = new Set<() => void>();

/** The defaults the page was mounted with, if any. */
export const lookDefaults = (): LookDefaults | undefined => current;

/** `lookDefaults`, for a component: drawn again when a page that is already up sets them. */
export const useLookDefaults = (): LookDefaults | undefined =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    lookDefaults,
    lookDefaults,
  );

/** Sets the app's defaults for the page. A palette that isn't built in is left out. */
export function installLookDefaults(defaults: LookDefaults | undefined): void {
  if (defaults?.palette !== undefined && !PRESETS.some((p) => p.id === defaults.palette)) {
    const { palette: _unknown, ...rest } = defaults;
    current = rest;
  } else current = defaults;
  for (const listener of listeners) listener();
}

/**
 * The palette to render for a person's choice: while it is still Gram's default pair, a host
 * theme's palette if it gives one, else the app's default palette. Any other choice holds.
 */
export function paletteToRender(
  chosen: string,
  host: HostTheme | undefined,
  defaults: LookDefaults | undefined = current,
): string {
  const hosted = hostPaletteFor(chosen, host);
  return hosted === chosen && DEFAULT_PAIR.has(chosen) && defaults?.palette
    ? defaults.palette
    : hosted;
}

/**
 * The preferences to render: the person's own, with what they haven't chosen taken from the app's
 * defaults. A palette counts as not chosen while it is Gram's default pair; a host theme's palette
 * takes that place before a default palette does.
 */
export function effectivePrefs<T extends ThemePrefs>(
  prefs: T,
  host: HostTheme | undefined = undefined,
  defaults: LookDefaults | undefined = current,
): T {
  const pick = <K extends LookPart>(key: K) => {
    const value = prefs[key] ?? defaults?.[key];
    return value === undefined ? {} : { [key]: value };
  };
  return {
    ...prefs,
    palette: paletteToRender(prefs.palette, host, defaults),
    ...pick("accent"),
    ...pick("backdrop"),
    ...pick("surfaces"),
    ...pick("sidebar"),
    ...pick("sidebarIcons"),
  };
}
