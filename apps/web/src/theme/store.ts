import { fieldsOf } from "@gram/contracts";
import type { Palette } from "@gram/themes";
import { createStore, useStore } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

import {
  DEFAULT_THEME,
  sanitizePalettes,
  sanitizePrefs,
  sanitizeSurfacePresets,
  type SurfacePreset,
  type ThemePrefs,
} from "./theme";

export interface ThemeState extends ThemePrefs {
  /** User palettes, rendered alongside the presets. */
  customPalettes: Palette[];
  setTheme: (patch: Partial<ThemePrefs>) => void;
  setCustomPalettes: (palettes: Palette[]) => void;
  /** Surface styles the person saved by name, kept on this device. */
  surfacePresets: SurfacePreset[];
  setSurfacePresets: (presets: SurfacePreset[]) => void;
  /** Whether the floating surface tuner shows over the app; not kept across reloads. */
  surfaceTuner: boolean;
  setSurfaceTuner: (open: boolean) => void;
}

export type ThemeStore = ReturnType<typeof createThemeStore>;

export const THEME_STORAGE_KEY = "gram.theme";

export function createThemeStore(storage?: StateStorage) {
  return createStore<ThemeState>()(
    persist(
      (set) => ({
        ...DEFAULT_THEME,
        customPalettes: [],
        setTheme: (patch) => set(sanitizePrefs(patch)),
        setCustomPalettes: (palettes) => set({ customPalettes: palettes }),
        surfacePresets: [],
        setSurfacePresets: (presets) => set({ surfacePresets: sanitizeSurfacePresets(presets) }),
        surfaceTuner: false,
        setSurfaceTuner: (open) => set({ surfaceTuner: open }),
      }),
      {
        name: THEME_STORAGE_KEY,
        version: 1,
        storage: createJSONStorage(() => storage ?? window.localStorage),
        partialize: (state) => ({
          look: state.look,
          palette: state.palette,
          mode: state.mode,
          density: state.density,
          contrast: state.contrast,
          motion: state.motion,
          accent: state.accent,
          backdrop: state.backdrop,
          surfaces: state.surfaces,
          sidebar: state.sidebar,
          sidebarIcons: state.sidebarIcons,
          gradientDepth: state.gradientDepth,
          gradientMatch: state.gradientMatch,
          gradientTexture: state.gradientTexture,
          gradientCards: state.gradientCards,
          gradientColors: state.gradientColors,
          chartColors: state.chartColors,
          surfaceStyles: state.surfaceStyles,
          customPalettes: state.customPalettes,
          surfacePresets: state.surfacePresets,
        }),
        merge: (persisted, current) => {
          return {
            ...current,
            ...sanitizePrefs(persisted),
            customPalettes: sanitizePalettes(fieldsOf(persisted).get("customPalettes")),
            surfacePresets: sanitizeSurfacePresets(fieldsOf(persisted).get("surfacePresets")),
          };
        },
      },
    ),
  );
}

export const themeStore = createThemeStore();

/** Reads the look this browser keeps again, for a page that was up while something else wrote it. */
export function rereadTheme(): void {
  if ("persist" in themeStore) void themeStore.persist.rehydrate();
}

export function useThemeStore<T>(selector: (state: ThemeState) => T): T {
  return useStore(themeStore, selector);
}
