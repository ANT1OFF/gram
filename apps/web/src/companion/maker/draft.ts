import {
  KIT_MOVING_POSES,
  KitRole,
  kitFromParams,
  kitHitShape,
  kitTracks,
  type CompanionKit,
  type CompanionMotionIntensity,
  type KitAccessory,
  type KitAccessoryKind,
  type KitEyes,
  type KitMovingPose,
  type KitTrack,
} from "@gram/contracts";
import { strToU8, zipSync } from "fflate";

import {
  fallbackParams,
  kitRolesOf,
  skinIdOf,
  type CompanionSkin,
  type TokenRole,
} from "@/companion/companion-skin";

/** The parts a person paints, each with a role. */
export const KIT_PAINTS = ["body", "ink", "accent", "accessory", "outline", "texture"] as const;
/** A part a person paints. */
export type KitPaintPart = (typeof KIT_PAINTS)[number];

/** A kit being made in Settings: the parts, the roles each is painted in, and how much it moves. */
export interface KitDraft {
  readonly name: string;
  readonly kit: CompanionKit;
  readonly colours: Readonly<Record<KitPaintPart, KitRole>>;
  readonly intensity: CompanionMotionIntensity;
  /** The person's own skin this edits, which Save replaces. */
  readonly editing?: string;
}

const roleOf = (role: TokenRole, fallback: KitRole): KitRole =>
  KitRole.literals.find((r) => r === role) ?? fallback;

/** Every pose's tracks written out, so the motion editor shows what each pose plays. */
export const withExplicitTracks = (kit: CompanionKit): CompanionKit => ({
  ...kit,
  motion: {
    ...kit.motion,
    states: Object.fromEntries(KIT_MOVING_POSES.map((pose) => [pose, [...kitTracks(kit, pose)]])),
  },
});

/** A draft from `skin`: its kit, or the kit its params or fallback draw. */
export function draftOf(skin: CompanionSkin, own: boolean): KitDraft {
  const kit =
    skin.renderer.kind === "kit"
      ? skin.renderer.kit
      : kitFromParams(
          skin.renderer.kind === "params" ? skin.renderer.params : fallbackParams(skin),
        );
  const roles = kitRolesOf(skin);
  return {
    name: own ? skin.name : `My ${skin.name}`.slice(0, 40),
    kit: withExplicitTracks(kit),
    colours: {
      body: roleOf(roles.body, "fg"),
      ink: roleOf(roles.ink, "surface-1"),
      accent: roleOf(roles.accent, "accent"),
      accessory: roleOf(roles.accessory, "fg-muted"),
      outline: roleOf(roles.outline, "surface-1"),
      texture: roleOf(roles.texture, "surface-1"),
    },
    intensity: skin.motion.intensity,
    ...(own ? { editing: skin.id } : {}),
  };
}

/** The skin a draft makes. */
export const skinOfDraft = (draft: KitDraft): CompanionSkin => ({
  schema: "gram.companion-skin/2",
  id: draft.editing ?? skinIdOf(draft.name),
  name: draft.name.trim().slice(0, 40) || "My companion",
  avatar: { shape: kitHitShape(draft.kit.body.kind), size: 40 },
  renderer: { kind: "kit", kit: draft.kit },
  fallback: "pebble",
  motion: { intensity: draft.intensity },
  colours: draft.colours,
  glass: { tint: "surface-3", alpha: 0.58, blur: 22, radius: 18 },
});

/** A skin as a `.gramskin`: a zip with its `skin.json`. */
export const gramskinOf = (skin: CompanionSkin): Uint8Array =>
  zipSync({ "skin.json": strToU8(JSON.stringify(skin, null, 2)) }, { level: 6 });

const RING_LIKE = new Set<KitEyes["kind"]>(["ring", "visor"]);

/** `eyes` drawn as `kind`, dropping what only the old kind takes. */
export function eyesAs(eyes: KitEyes, kind: KitEyes["kind"]): KitEyes {
  const { pupil, ...rest } = eyes;
  const next: KitEyes = { ...rest, kind };
  return RING_LIKE.has(kind) ? { ...next, pupil: pupil ?? 0.5 } : next;
}

/** A fresh accessory of `kind`, with only the fields it takes. */
export function accessoryOf(kind: KitAccessoryKind, from?: KitAccessory): KitAccessory {
  const base = {
    kind,
    scale: from?.scale ?? 1,
    x: from?.x ?? 0,
    y: from?.y ?? 0,
    tilt: from?.tilt ?? 0,
  };
  if (kind === "ears") return { ...base, style: "cat" };
  if (kind === "orbit") return { ...base, count: 2, show: "always" };
  if (kind === "motes") return { ...base, count: 3, show: "working" };
  return base;
}

/** The kit with `pose`'s tracks replaced. */
export const withTracks = (
  kit: CompanionKit,
  pose: KitMovingPose,
  tracks: readonly KitTrack[],
): CompanionKit => ({
  ...kit,
  motion: { ...kit.motion, states: { ...kit.motion.states, [pose]: [...tracks] } },
});
