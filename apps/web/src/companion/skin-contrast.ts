import {
  kitFromParams,
  SVG_INITIAL_INK,
  SVG_NAMED_COLOURS,
  type CompanionGlass,
  type CompanionState,
} from "@gram/contracts";
import {
  composite,
  contrastRatio,
  DEFAULT_PALETTE_ID,
  derivePalette,
  PRESET_PALETTES,
  type Palette,
  type SemanticColors,
} from "@gram/themes";

import { kitRolesOf, rolesOf, type CompanionSkin, type TokenRole } from "./companion-skin";

/** The contrast a skin's shapes keep against the glass, as for any glyph (WCAG 1.4.11). */
export const SKIN_CONTRAST_MIN = 3;

/** One mode's resolved colours to check a skin in. */
export interface ModeColours {
  readonly mode: "light" | "dark";
  readonly colors: SemanticColors;
}

/** Gram's default palette in both its modes: where a skin has to read for everyone. */
export function defaultModes(): readonly ModeColours[] {
  const palettes: readonly Palette[] = PRESET_PALETTES;
  const dark = palettes.find((p) => p.id === DEFAULT_PALETTE_ID)!;
  const light = palettes.find((p) => p.id === dark.pairId) ?? dark;
  return [dark, light].map((palette) => ({
    mode: palette.mode,
    colors: derivePalette(palette).colors,
  }));
}

const glassOf = (colors: SemanticColors, glass: CompanionGlass): string =>
  composite(
    colors[glass.tint === "none" ? "surface-1" : glass.tint],
    glass.alpha,
    colors["surface-1"],
  );

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/iu;

const hexOf = (value: string): string | undefined => {
  const v = value.trim().toLowerCase();
  if (SVG_NAMED_COLOURS[v] !== undefined) return SVG_NAMED_COLOURS[v];
  if (HEX.test(v)) return v.length === 4 ? `#${Array.from(v.slice(1), (c) => c + c).join("")}` : v;
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/u.exec(v);
  if (rgb === null) return undefined;
  return `#${rgb
    .slice(1, 4)
    .map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0"))
    .join("")}`;
};

/**
 * The colours an imported SVG paints with, as an `<img>` draws it: its own `fill`, `stroke` and
 * `stop-color` values, with an unset or `currentColor` fill drawn black.
 */
export function svgColours(svg: string): readonly string[] {
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  const found = new Set<string>();
  let defaultFill = false;
  for (const element of [root, ...root.getElementsByTagName("*")]) {
    for (const name of ["fill", "stroke", "stop-color"]) {
      const value = element.getAttribute(name);
      if (value === null) {
        if (
          name === "fill" &&
          ["path", "circle", "rect", "ellipse", "polygon"].includes(element.nodeName)
        )
          defaultFill = true;
        continue;
      }
      if (value === "currentColor") found.add(SVG_INITIAL_INK);
      const hex = hexOf(value);
      if (hex !== undefined) found.add(hex);
    }
  }
  if (defaultFill) found.add(SVG_INITIAL_INK);
  return [...found];
}

const ratio = (n: number) => n.toFixed(1);

/**
 * Where a skin is hard to see: each state and mode in which none of its shapes keeps 3:1 against
 * the glass, or its face can't be told from its body. `svgFaces` holds the colours of each SVG face
 * (`svgColours`). Empty when it reads everywhere.
 */
export function skinContrastProblems(
  skin: CompanionSkin,
  svgFaces: Partial<Record<CompanionState, readonly string[]>>,
  modes: readonly ModeColours[] = defaultModes(),
): string[] {
  const problems: string[] = [];
  for (const { mode, colors } of modes) {
    const glass = glassOf(colors, skin.glass);
    const role = (token: TokenRole) => colors[token];
    for (const [state, colours] of Object.entries(svgFaces)) {
      const best = Math.max(0, ...colours.map((c) => contrastRatio(c, glass)));
      if (best < SKIN_CONTRAST_MIN)
        problems.push(
          `The ${state} face is hard to see on the glass in ${mode} mode (${ratio(best)}:1, needs ${SKIN_CONTRAST_MIN}:1).`,
        );
    }
    const { renderer } = skin;
    if (renderer.kind === "params" || renderer.kind === "kit") {
      const roles = kitRolesOf(skin);
      const body = contrastRatio(role(roles.body), glass);
      if (body < SKIN_CONTRAST_MIN)
        problems.push(
          `The body is hard to see on the glass in ${mode} mode (${ratio(body)}:1, needs ${SKIN_CONTRAST_MIN}:1).`,
        );
      const kit = renderer.kind === "kit" ? renderer.kit : kitFromParams(renderer.params);
      const face = contrastRatio(role(roles.ink), role(roles.body));
      if (
        (kit.eyes.kind !== "none" ||
          kit.mouth.kind !== "none" ||
          kit.mark.kind === "state" ||
          kit.mark.kind === "cross") &&
        face < SKIN_CONTRAST_MIN
      )
        problems.push(
          `The face is hard to tell from the body in ${mode} mode (${ratio(face)}:1, needs ${SKIN_CONTRAST_MIN}:1).`,
        );
      const worn = contrastRatio(role(roles.accessory), glass);
      if (renderer.kind === "kit" && kit.accessories.length > 0 && worn < SKIN_CONTRAST_MIN)
        problems.push(
          `The accessory is hard to see on the glass in ${mode} mode (${ratio(worn)}:1, needs ${SKIN_CONTRAST_MIN}:1).`,
        );
      const edge = contrastRatio(role(roles.outline), role(roles.body));
      if (kit.outline === "bold" && edge < SKIN_CONTRAST_MIN)
        problems.push(
          `The outline is hard to tell from the body in ${mode} mode (${ratio(edge)}:1, needs ${SKIN_CONTRAST_MIN}:1).`,
        );
    }
    if (renderer.kind === "dots") {
      const roles = rolesOf(skin);
      const body = contrastRatio(role(roles.body), glass);
      const face = contrastRatio(role(roles.ink), role(roles.body));
      if (body < SKIN_CONTRAST_MIN)
        problems.push(
          `The body is hard to see on the glass in ${mode} mode (${ratio(body)}:1, needs ${SKIN_CONTRAST_MIN}:1).`,
        );
      if (face < SKIN_CONTRAST_MIN)
        problems.push(
          `The face is hard to tell from the body in ${mode} mode (${ratio(face)}:1, needs ${SKIN_CONTRAST_MIN}:1).`,
        );
    }
    if (renderer.kind === "faces")
      for (const [state, face] of Object.entries(renderer.faces)) {
        if (face === undefined || !("body" in face)) continue;
        const body = contrastRatio(role(face.body), glass);
        if (body < SKIN_CONTRAST_MIN)
          problems.push(
            `The ${state} face is hard to see on the glass in ${mode} mode (${ratio(body)}:1, needs ${SKIN_CONTRAST_MIN}:1).`,
          );
      }
  }
  return problems;
}
