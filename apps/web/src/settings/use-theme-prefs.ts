import { PRESET_PALETTES, type Palette } from "@gram/themes";

import { hostTheme } from "@/theme/host-theme";
import { effectivePrefs, useLookDefaults } from "@/theme/look-defaults";
import { useThemeStore } from "@/theme/store";
import { useSystemPrefs } from "@/theme/system";
import { themeAttributes, type ThemePrefs } from "@/theme/theme";

export function useThemePrefs(): ThemePrefs {
  const defaults = useLookDefaults();
  const look = useThemeStore((s) => s.look);
  const palette = useThemeStore((s) => s.palette);
  const mode = useThemeStore((s) => s.mode);
  const density = useThemeStore((s) => s.density);
  const contrast = useThemeStore((s) => s.contrast);
  const motion = useThemeStore((s) => s.motion);
  const accent = useThemeStore((s) => s.accent);
  const backdrop = useThemeStore((s) => s.backdrop);
  const surfaces = useThemeStore((s) => s.surfaces);
  const sidebar = useThemeStore((s) => s.sidebar);
  const sidebarIcons = useThemeStore((s) => s.sidebarIcons);
  const gradientDepth = useThemeStore((s) => s.gradientDepth);
  const gradientMatch = useThemeStore((s) => s.gradientMatch);
  const gradientTexture = useThemeStore((s) => s.gradientTexture);
  const gradientCards = useThemeStore((s) => s.gradientCards);
  const gradientColors = useThemeStore((s) => s.gradientColors);
  const chartColors = useThemeStore((s) => s.chartColors);
  const surfaceStyles = useThemeStore((s) => s.surfaceStyles);
  return effectivePrefs(
    {
      look,
      palette,
      mode,
      density,
      contrast,
      motion,
      ...(accent ? { accent } : {}),
      ...(backdrop ? { backdrop } : {}),
      ...(surfaces ? { surfaces } : {}),
      ...(sidebar ? { sidebar } : {}),
      ...(sidebarIcons ? { sidebarIcons } : {}),
      ...(gradientDepth !== undefined ? { gradientDepth } : {}),
      ...(gradientMatch !== undefined ? { gradientMatch } : {}),
      ...(gradientTexture ? { gradientTexture } : {}),
      ...(gradientCards !== undefined ? { gradientCards } : {}),
      ...(gradientColors ? { gradientColors } : {}),
      ...(chartColors !== undefined ? { chartColors } : {}),
      ...(surfaceStyles !== undefined ? { surfaceStyles } : {}),
    },
    hostTheme(),
    defaults,
  );
}

export function useThemeAttributes() {
  const prefs = useThemePrefs();
  const customPalettes = useThemeStore((s) => s.customPalettes);
  const system = useSystemPrefs();
  const palettes: readonly Palette[] = [...PRESET_PALETTES, ...customPalettes];
  return { prefs, palettes, attrs: themeAttributes(prefs, system, palettes) };
}
