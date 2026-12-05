const HEX = /^#[0-9a-f]{6}$/i;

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
