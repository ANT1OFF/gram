import { SETTINGS_STACK } from "@/settings/settings-group";
import { DrawsSurfaceTuner } from "@/settings/surface-styles";
import { PaletteSections, ThemeRows } from "@/settings/theme-section";
import { cn } from "@/lib/utils";
import { installLookDefaults } from "@/theme/look-defaults";
import { rereadTheme, themeStore } from "@/theme/store";
import { startThemeSync, syncCustomPaletteStyle } from "@/theme/sync";
import { systemSource } from "@/theme/system";

import type { LookHandle } from "./contract";
import { personLook } from "./person-look";

const ownPalettes = () => syncCustomPaletteStyle(document, themeStore.getState().customPalettes);

/** The look `LookSettings` changes, and the one the app has when the page mounts it later. */
export const look: LookHandle = {
  ...personLook(themeStore),
  show: (defaults, shown) => {
    installLookDefaults(defaults);
    rereadTheme();
    ownPalettes();
    const stops = [
      themeStore.subscribe(ownPalettes),
      startThemeSync(themeStore, systemSource, document.documentElement),
      ...(shown ? [themeStore.subscribe(shown), systemSource.subscribe(shown)] : []),
    ];
    shown?.();
    return () => {
      for (const stop of stops) stop();
    };
  },
};

/**
 * What of Settings → Appearance belongs to the person's browser, for a page that shows it without
 * the app: mode, density, contrast, motion, palettes, accent and background.
 */
export function LookSettings() {
  return (
    <DrawsSurfaceTuner value={false}>
      <div className={cn("@container", SETTINGS_STACK)}>
        <ThemeRows />
        <PaletteSections />
      </div>
    </DrawsSurfaceTuner>
  );
}
