import {
  ACCENT_SEPARATOR,
  CHART_SLOTS,
  CUSTOM_GRADIENT_KEYS,
  GRADIENT_CARDS,
  GRADIENT_TEXTURES,
  type GradientTexture,
  isAccentId,
  isGradientId,
  isSceneId,
  type CustomGradient,
  type GradientId,
  SURFACES_IDS,
  type AccentId,
  type SceneId,
  type SurfacesId,
  DEFAULT_LOOK_ID,
  DEFAULT_PALETTE_ID,
  LOOKS,
  paletteFromSeeds,
  PRESET_PALETTES,
  resolvePalette,
  SEED_TOKEN_KEYS,
  type Contrast,
  type Density,
  type LookId,
  type Mode,
  type Palette,
  type SeedTokens,
} from "@gram/themes";

export type ModePref = "system" | Mode;
/** `system` is full motion unless the OS asks for less. */
export type MotionPref = "system" | "reduced" | "off";
export type ResolvedMotion = "full" | "reduced" | "off";
export type DensityPref = Density;
/** `system` is standard contrast unless the OS asks for more. */
export type ContrastPref = "system" | "more";

export type BackdropPref = "off" | SceneId | GradientId | "custom";
export type SidebarPref = "flush" | "inset";
export type SidebarIconsPref = "plain" | "accent";

export interface ThemePrefs {
  look: LookId;
  palette: string;
  mode: ModePref;
  density: DensityPref;
  contrast: ContrastPref;
  motion: MotionPref;
  /**
   * The look's parts below are left out until the person picks one: then the app embedding Gram
   * may give its own default (`MountOptions.defaults`), and otherwise Gram's applies.
   */
  /** An accent laid over the palette, or `palette` for the palette's own. */
  accent?: AccentId | "palette";
  /** A background picture behind the app. Gram's default is `off`. */
  backdrop?: BackdropPref;
  /** How opaque surfaces are over a picture. Gram's default is `solid`. */
  surfaces?: SurfacesId;
  /** The open sidebar flush with the window or inset as a rounded panel. Gram's is `flush`. */
  sidebar?: SidebarPref;
  /** The sidebar's icons in their row's colour or in the accent. Gram's is `plain`. */
  sidebarIcons?: SidebarIconsPref;
  /** How far a gradient keeps its own lightness, 0 to 100, or `auto`: the deepest text reads on. */
  gradientDepth?: number | "auto";
  /** Whether the page, surfaces and accent lean toward the gradient. On when absent. */
  gradientMatch?: boolean;
  /** How solid cards are over a gradient, in percent. Gram's default is nearly solid. */
  gradientCards?: number;
  /** What is laid over a gradient. Gram's default is `smooth`. */
  gradientTexture?: GradientTexture;
  /** The person's own gradient: top, middle, bottom and glow, `#rrggbb` joined by commas. */
  gradientColors?: string;
  /** Chart colours, `#rrggbb` or empty for the default, joined by commas; empty is the defaults. */
  chartColors?: string;
  /** Cards', the sidebar's and the top bar's own colour, opacity and blur (`SurfaceStyles`). */
  surfaceStyles?: string;
}

const HEX = /^#[0-9a-f]{6}$/i;

/** The person's own gradient from its stored form, or nothing when any colour is not `#rrggbb`. */
export function parseGradientColors(value: string | undefined): CustomGradient | undefined {
  const parts = (value ?? "").split(",").map((part) => part.trim().toLowerCase());
  if (parts.length !== CUSTOM_GRADIENT_KEYS.length || !parts.every((part) => HEX.test(part)))
    return undefined;
  const [top = "", middle = "", bottom = "", glow = ""] = parts;
  return { top, middle, bottom, glow };
}

export const formatGradientColors = (colors: CustomGradient) =>
  CUSTOM_GRADIENT_KEYS.map((key) => colors[key]).join(",");

/** The chart colours from their stored form: one entry per slot, `null` for the default. */
export function parseChartColors(value: string | undefined): (string | null)[] {
  const parts = (value ?? "").split(",").slice(0, CHART_SLOTS);
  return Array.from({ length: CHART_SLOTS }, (_, i) => {
    const part = parts[i]?.trim().toLowerCase() ?? "";
    return HEX.test(part) ? part : null;
  });
}

export const formatChartColors = (colors: readonly (string | null)[]) =>
  colors.some(Boolean) ? colors.map((color) => color ?? "").join(",") : "";

/** The parts of the window a person can colour, see through and blur on their own. */
export const SURFACE_PARTS = ["card", "sidebar", "topbar"] as const;
export type SurfacePart = (typeof SURFACE_PARTS)[number];
/** One part's own look: a colour, an opacity in percent and a blur in px, each optional. */
export type SurfaceStyle = { color?: string; opacity?: number; blur?: number };
export type SurfaceStyles = Partial<Record<SurfacePart, SurfaceStyle>>;
/** The blur a part may ask for, in px. */
export const SURFACE_BLUR = { least: 0, most: 40 } as const;

const numberIn = (text: string | undefined, least: number, most: number) => {
  if (!text?.trim()) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? Math.round(Math.min(most, Math.max(least, value))) : undefined;
};

const isPart = (value: string | undefined): value is SurfacePart =>
  SURFACE_PARTS.some((part) => part === value);

const LOOK_ID = /^[a-z][a-z-]{0,23}$/;

/**
 * The built-in look the parts start from, under the person's own choices: `look:<id>`, or the
 * older `tuned`; undefined with none.
 */
export function surfaceLook(value: string | undefined): string | undefined {
  for (const entry of (value ?? "").split(";")) {
    const trimmed = entry.trim();
    if (trimmed === "tuned") return "tuned";
    const [key, id = ""] = trimmed.split(":");
    if (key === "look" && LOOK_ID.test(id)) return id;
  }
  return undefined;
}

/** Each part's own look from its stored form; a part or value that does not parse is left out. */
export function parseSurfaceStyles(value: string | undefined): SurfaceStyles {
  const out: SurfaceStyles = {};
  for (const entry of (value ?? "").split(";")) {
    const [name, rest = ""] = entry.split(":");
    const part = name?.trim();
    if (!isPart(part)) continue;
    const [color, opacity, blur] = rest.split(",");
    const style: SurfaceStyle = {};
    const hex = color?.trim().toLowerCase() ?? "";
    if (HEX.test(hex)) style.color = hex;
    const shown = numberIn(opacity, 0, 100);
    if (shown !== undefined) style.opacity = shown;
    const blurred = numberIn(blur, SURFACE_BLUR.least, SURFACE_BLUR.most);
    if (blurred !== undefined) style.blur = blurred;
    if (Object.keys(style).length) out[part] = style;
  }
  return out;
}

export const formatSurfaceStyles = (styles: SurfaceStyles, look?: string) =>
  [
    ...(look && LOOK_ID.test(look) ? [`look:${look}`] : []),
    ...SURFACE_PARTS.flatMap((part) => {
      const style = styles[part];
      if (!style || Object.keys(style).length === 0) return [];
      return [`${part}:${style.color ?? ""},${style.opacity ?? ""},${style.blur ?? ""}`];
    }),
  ].join(";");

/** A named set of surface styles the person saved, to put back with one click. */
export interface SurfacePreset {
  name: string;
  /** `SurfaceStyles` as `formatSurfaceStyles` writes them. */
  styles: string;
  /** The gradient it was saved over, making it a gradient palette of the person's own. */
  backdrop?: GradientId;
}

export const SURFACE_PRESETS_MOST = 24;
const PRESET_NAME_MOST = 40;

/** Saved surface presets as stored: named, the styles re-formatted, no repeated name, at most 24. */
export function sanitizeSurfacePresets(raw: unknown): SurfacePreset[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SurfacePreset[] = [];
  for (const entry of raw) {
    const { name, styles, backdrop } = recordOf(entry);
    if (typeof name !== "string" || typeof styles !== "string") continue;
    const trimmed = name.trim().slice(0, PRESET_NAME_MOST);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push({
      name: trimmed,
      styles: formatSurfaceStyles(parseSurfaceStyles(styles), surfaceLook(styles)),
      ...(isGradientId(backdrop) ? { backdrop } : {}),
    });
    if (out.length === SURFACE_PRESETS_MOST) break;
  }
  return out;
}

export const SIDEBAR_PREFS = ["flush", "inset"] as const satisfies readonly SidebarPref[];
export const SIDEBAR_ICON_PREFS = [
  "plain",
  "accent",
] as const satisfies readonly SidebarIconsPref[];

export const DEFAULT_THEME: ThemePrefs = {
  look: DEFAULT_LOOK_ID,
  palette: DEFAULT_PALETTE_ID,
  mode: "dark",
  density: LOOKS[DEFAULT_LOOK_ID].density.default,
  contrast: "system",
  motion: "system",
};

export const MODE_PREFS = ["system", "light", "dark"] as const satisfies readonly ModePref[];
export const MOTION_PREFS = ["system", "reduced", "off"] as const satisfies readonly MotionPref[];
export const DENSITY_PREFS = ["comfortable", "compact"] as const satisfies readonly DensityPref[];
export const CONTRAST_PREFS = ["system", "more"] as const satisfies readonly ContrastPref[];

/** OS-level preferences the `system` settings follow. */
export interface SystemPrefs {
  prefersDark: boolean;
  prefersReducedMotion: boolean;
  prefersMoreContrast: boolean;
}

export const DEFAULT_SYSTEM_PREFS: SystemPrefs = {
  prefersDark: true,
  prefersReducedMotion: false,
  prefersMoreContrast: false,
};

/** `system` follows the OS reduced-motion preference, which maps to Reduced (not Off). */
export function resolveMotion(pref: MotionPref, prefersReducedMotion: boolean): ResolvedMotion {
  if (pref === "system") return prefersReducedMotion ? "reduced" : "full";
  return pref;
}

export function resolveMode(pref: ModePref, prefersDark: boolean): Mode {
  if (pref === "system") return prefersDark ? "dark" : "light";
  return pref;
}

export function resolveContrast(pref: ContrastPref, prefersMoreContrast: boolean): Contrast {
  if (pref === "system") return prefersMoreContrast ? "more" : "standard";
  return pref;
}

type ThemeAttributeName = `data-${
  | "look"
  | "palette"
  | "mode"
  | "density"
  | "contrast"
  | "motion"
  | "backdrop"
  | "surfaces"
  | "sidebar"
  | "sidebar-icons"}`;
export type ThemeAttributes = Record<ThemeAttributeName, string>;

/**
 * The `data-*` attributes for `<html>`. Everything is resolved: `data-palette` is the palette
 * actually rendered (after light/dark pairing) and `data-mode` is that palette's own mode, so a
 * dark-only palette stays dark even when Light is requested.
 */
export function themeAttributes(
  prefs: ThemePrefs,
  system: SystemPrefs,
  palettes: readonly Palette[] = PRESET_PALETTES,
): ThemeAttributes {
  const requestedMode = resolveMode(prefs.mode, system.prefersDark);
  const palette =
    resolvePalette(palettes, prefs.palette, requestedMode) ??
    resolvePalette(PRESET_PALETTES, DEFAULT_PALETTE_ID, requestedMode)!;
  return {
    "data-look": prefs.look,
    "data-palette":
      prefs.accent && prefs.accent !== "palette"
        ? `${palette.id}${ACCENT_SEPARATOR}${prefs.accent}`
        : palette.id,
    "data-mode": palette.mode,
    "data-density": prefs.density,
    "data-contrast": resolveContrast(prefs.contrast, system.prefersMoreContrast),
    "data-motion": resolveMotion(prefs.motion, system.prefersReducedMotion),
    "data-backdrop": prefs.backdrop ?? "off",
    "data-surfaces": prefs.surfaces ?? "solid",
    "data-sidebar": prefs.sidebar ?? "flush",
    "data-sidebar-icons": prefs.sidebarIcons ?? "plain",
  };
}

export function applyAttributes(root: Pick<Element, "setAttribute">, attrs: ThemeAttributes) {
  for (const [name, value] of Object.entries(attrs)) root.setAttribute(name, value);
}

const recordOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : {};

const oneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (values as readonly string[]).includes(value);

/**
 * Keeps only the recognised fields of persisted or synced preferences. The server stores contrast
 * `system` as `standard`, which reads as `system` again.
 */
export function sanitizePrefs(input: unknown): Partial<ThemePrefs> {
  if (!input || typeof input !== "object") return {};
  const raw = recordOf(input);
  const out: Partial<ThemePrefs> = {};
  if (raw["look"] === DEFAULT_LOOK_ID) out.look = DEFAULT_LOOK_ID;
  if (typeof raw["palette"] === "string" && raw["palette"]) out.palette = raw["palette"];
  if (oneOf(MODE_PREFS, raw["mode"])) out.mode = raw["mode"];
  if (oneOf(DENSITY_PREFS, raw["density"])) out.density = raw["density"];
  if (oneOf(CONTRAST_PREFS, raw["contrast"])) out.contrast = raw["contrast"];
  else if (raw["contrast"] === "standard") out.contrast = "system";
  if (oneOf(MOTION_PREFS, raw["motion"])) out.motion = raw["motion"];
  if (raw["accent"] === "palette" || isAccentId(raw["accent"])) out.accent = raw["accent"];
  if (
    raw["backdrop"] === "off" ||
    raw["backdrop"] === "custom" ||
    isSceneId(raw["backdrop"]) ||
    isGradientId(raw["backdrop"])
  )
    out.backdrop = raw["backdrop"];
  const depth = raw["gradientDepth"];
  if (depth === "auto") out.gradientDepth = "auto";
  else if (typeof depth === "number" && Number.isFinite(depth))
    out.gradientDepth = Math.round(Math.min(100, Math.max(0, depth)));
  if (typeof raw["gradientMatch"] === "boolean") out.gradientMatch = raw["gradientMatch"];
  const cards = raw["gradientCards"];
  if (typeof cards === "number" && Number.isFinite(cards))
    out.gradientCards = Math.round(
      Math.min(GRADIENT_CARDS.most, Math.max(GRADIENT_CARDS.least, cards)),
    );
  if (oneOf(GRADIENT_TEXTURES, raw["gradientTexture"]))
    out.gradientTexture = raw["gradientTexture"];
  const colors = raw["gradientColors"];
  if (typeof colors === "string" && parseGradientColors(colors))
    out.gradientColors = formatGradientColors(parseGradientColors(colors)!);
  const charts = raw["chartColors"];
  if (typeof charts === "string") out.chartColors = formatChartColors(parseChartColors(charts));
  const styles = raw["surfaceStyles"];
  if (typeof styles === "string")
    out.surfaceStyles = formatSurfaceStyles(parseSurfaceStyles(styles), surfaceLook(styles));
  if (oneOf(SURFACES_IDS, raw["surfaces"])) out.surfaces = raw["surfaces"];
  if (oneOf(SIDEBAR_PREFS, raw["sidebar"])) out.sidebar = raw["sidebar"];
  if (oneOf(SIDEBAR_ICON_PREFS, raw["sidebarIcons"])) out.sidebarIcons = raw["sidebarIcons"];
  return out;
}

const isSeedTokens = (value: unknown): value is SeedTokens => {
  const seeds = recordOf(value);
  return SEED_TOKEN_KEYS.every((key) => typeof seeds[key] === "string");
};

/** Keeps the stored custom palettes that still derive, rebuilt from their seeds. */
export function sanitizePalettes(input: unknown): Palette[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap((item: unknown) => {
    const { seeds, id, name } = recordOf(item);
    if (!isSeedTokens(seeds)) return [];
    try {
      return [
        paletteFromSeeds(seeds, {
          ...(typeof id === "string" && id !== "" ? { id } : {}),
          ...(typeof name === "string" ? { name } : {}),
        }),
      ];
    } catch {
      return [];
    }
  });
}
