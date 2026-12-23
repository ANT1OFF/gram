import type {
  CompanionAvatarParams,
  CompanionMotionIntensity,
  CompanionSkinV2,
  CompanionTokenRole,
} from "@gram/contracts";
import type { CSSProperties } from "react";

import type { ResolvedMotion } from "@/theme/theme";

import { DEFAULT_SKIN_ID } from "./default-skin";
import type { KitRoles } from "./kit/kit-face";
import { SHIPPED_PRESETS } from "./presets/presets";

export { DEFAULT_SKIN_ID };

/** A palette token by its name without `--`: a skin names roles, never colours. */
export type TokenRole = CompanionTokenRole;

/** A skin: `gram.companion-skin/2` (docs/design/mocks/companion-mode/kit.md). */
export type CompanionSkin = CompanionSkinV2;

const GLASS = { tint: "surface-3", alpha: 0.58, blur: 22, radius: 18 } as const;

/** Mist is shared by all the floating companion's skins. */
export const MIST_ALPHA = 0.9;

/**
 * Pebble: a filled circle with Gram's mark, two woven strokes, in its inner colour. The mark turns
 * accent while it works, with the only loop it plays, amber when something needs you, and the body
 * goes red when its thread failed.
 */
export const PEBBLE: CompanionSkin = {
  schema: "gram.companion-skin/2",
  id: "pebble",
  name: "Pebble",
  avatar: { shape: "circle", size: 40 },
  renderer: {
    kind: "params",
    params: { shape: "circle", eyes: "none", mouth: "none", accessory: "none", mark: "cross" },
  },
  motion: { intensity: "calm" },
  colours: { body: "fg", ink: "surface-1", accent: "accent" },
  glass: GLASS,
};

/**
 * Mote: Gram's dot-matrix figure. A soft square with a face of lit dots
 * over a ghost of the grid; where it can't draw, a squircle with dot eyes and a smile.
 */
export const MOTE: CompanionSkin = {
  schema: "gram.companion-skin/2",
  id: "mote",
  name: "Mote",
  avatar: { shape: "squircle", size: 40 },
  renderer: { kind: "dots", figure: "mote" },
  fallback: {
    kind: "params",
    params: { shape: "squircle", eyes: "dot", mouth: "smile", accessory: "none", mark: "none" },
  },
  motion: { intensity: "calm" },
  colours: { body: "fg", ink: "surface-1", accent: "accent" },
  glass: GLASS,
};

/** Astra uses app-owned artwork. Its portable preset describes a simple face for other renderers. */
export const ASTRA: CompanionSkin = SHIPPED_PRESETS.find((skin) => skin.id === DEFAULT_SKIN_ID) ?? {
  ...PEBBLE,
  id: DEFAULT_SKIN_ID,
  name: "Astra",
  glass: { ...GLASS, alpha: MIST_ALPHA, radius: 26 },
};

export const BUILT_IN_SKINS: readonly CompanionSkin[] = [
  ASTRA,
  SHIPPED_PRESETS.find((skin) => skin.id === MOTE.id) ?? MOTE,
  SHIPPED_PRESETS.find((skin) => skin.id === PEBBLE.id) ?? PEBBLE,
  ...SHIPPED_PRESETS.filter(
    (skin) => skin !== ASTRA && skin.id !== MOTE.id && skin.id !== PEBBLE.id,
  ),
];

/** The body, ink and accent roles a skin paints with, its own where it names them. */
export const rolesOf = (
  skin: CompanionSkin,
): { readonly body: TokenRole; readonly ink: TokenRole; readonly accent: TokenRole } => ({
  body: skin.colours.body ?? "fg",
  ink: skin.colours.ink ?? "surface-1",
  accent: skin.colours.accent ?? "accent",
});

/** Every role a kit paints with: the skin's own, else the accessory in `fg-muted` and the rest in ink. */
export const kitRolesOf = (skin: CompanionSkin): KitRoles => {
  const base = rolesOf(skin);
  return {
    ...base,
    accessory: skin.colours.accessory ?? "fg-muted",
    outline: skin.colours.outline ?? base.ink,
    texture: skin.colours.texture ?? base.ink,
  };
};

/** The params a skin draws with when its own renderer can't: its fallback, else Pebble's. */
export const fallbackParams = (skin: CompanionSkin): CompanionAvatarParams => {
  const pebble = PEBBLE.renderer.kind === "params" ? PEBBLE.renderer.params : undefined;
  return skin.fallback !== undefined && skin.fallback !== "pebble" ? skin.fallback.params : pebble!;
};

/**
 * How much the avatar moves: the skin's intensity, held still whenever Settings → Motion is
 * Reduced or Off. A skin can only calm motion, never add to it.
 */
export const motionOf = (
  level: ResolvedMotion,
  intensity: CompanionMotionIntensity,
): CompanionMotionIntensity => (level === "full" ? intensity : "still");

const role = (token: TokenRole | "none") => (token === "none" ? "transparent" : `var(--${token})`);

/** The custom properties the icon and the glass read from a skin. */
export const skinStyle = (skin: CompanionSkin): CSSProperties =>
  Object.assign<CSSProperties, Readonly<Record<`--companion-${string}`, string>>>(
    {},
    {
      "--companion-size": `${skin.avatar.size}px`,
      "--companion-radius":
        skin.avatar.shape === "circle"
          ? "9999px"
          : skin.avatar.shape === "squircle"
            ? "28%"
            : "12%",
      "--companion-glass-tint": role(skin.glass.tint),
      "--companion-glass-alpha": `${Math.round(skin.glass.alpha * 100)}%`,
      "--companion-glass-blur": `${skin.glass.blur}px`,
      "--companion-glass-radius": `${skin.glass.radius}px`,
    },
  );

/** A skin id from a name: lowercase words joined by hyphens, `mine` when nothing is left. */
export const skinIdOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40)
    .replace(/-+$/u, "") || "mine";

/** A parameter skin from its parts: what the editor and Describe it make. */
export const skinFromParams = (parts: {
  readonly name: string;
  readonly params: CompanionAvatarParams;
  readonly colours: CompanionSkin["colours"];
  readonly motion: CompanionMotionIntensity;
}): CompanionSkin => ({
  schema: "gram.companion-skin/2",
  id: skinIdOf(parts.name),
  name: parts.name.trim().slice(0, 40) || "My companion",
  avatar: { shape: parts.params.shape === "blob" ? "circle" : parts.params.shape, size: 40 },
  renderer: { kind: "params", params: parts.params },
  fallback: "pebble",
  motion: { intensity: parts.motion },
  colours: parts.colours,
  glass: GLASS,
});
