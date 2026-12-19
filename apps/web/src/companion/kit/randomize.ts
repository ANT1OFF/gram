import {
  decodeCompanionSkin,
  KIT_ACCESSORY_SLOTS,
  KIT_MOVING_POSES,
  KIT_PRESET_RULES,
  KitAccessoryKind,
  KitBodyKind,
  KitBrowKind,
  KitEyeKind,
  KitMouthKind,
  KitPreset,
  kitHitShape,
  type CompanionKit,
  type KitAccessory,
  type KitMovingPose,
  type KitRole,
  type KitTarget,
  type KitTrack,
} from "@gram/contracts";

import type { CompanionSkin } from "../companion-skin";
import { defaultModes, skinContrastProblems, type ModeColours } from "../skin-contrast";

/** The parts randomize can keep as they are. */
export const KIT_LOCKS = [
  "body",
  "eyes",
  "brows",
  "mouth",
  "accessories",
  "colours",
  "motion",
] as const;
/** A part randomize keeps. */
export type KitLock = (typeof KIT_LOCKS)[number];

/** A small seeded generator: the same seed draws the same avatar. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hash = (text: string): number => {
  let h = 2166136261;
  for (const char of text) h = Math.imul(h ^ (char.codePointAt(0) ?? 0), 16777619);
  return h >>> 0;
};

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

/** A new six-character seed. */
export const newSeed = (random: () => number = Math.random): string =>
  Array.from({ length: 6 }, () => ALPHABET[Math.floor(random() * ALPHABET.length)] ?? "a").join("");

const PALETTES: readonly {
  readonly body: KitRole;
  readonly ink: KitRole;
  readonly accent: KitRole;
}[] = [
  { body: "fg", ink: "surface-1", accent: "accent" },
  { body: "accent", ink: "on-accent", accent: "fg" },
  { body: "accent-text", ink: "surface-1", accent: "fg" },
  { body: "fg-muted", ink: "surface-1", accent: "accent" },
  { body: "fg", ink: "surface-3", accent: "accent-text" },
];

const ACCESSORY_ROLES: readonly KitRole[] = ["fg-muted", "fg"];

const step = (value: number) => Math.round(value * 100) / 100;

function draw(random: () => number) {
  const pick = <T>(items: readonly T[]): T => {
    const item = items[Math.floor(random() * items.length)] ?? items[0];
    if (item === undefined) throw new Error("randomize: nothing to pick from");
    return item;
  };
  const between = (min: number, max: number) => step(min + random() * (max - min));
  return { pick, between, chance: (p: number) => random() < p };
}

type Draw = ReturnType<typeof draw>;

function body(d: Draw): CompanionKit["body"] {
  return {
    kind: d.pick(KitBodyKind.literals),
    scale: d.between(0.92, 1),
    roundness: d.between(0.3, 0.8),
  };
}

function eyes(d: Draw): CompanionKit["eyes"] {
  const kind = d.pick(KitEyeKind.literals.filter((k) => k !== "none"));
  const size = d.between(0.85, 1.1);
  const spacing = kind === "ring" ? 13 : d.between(10.5, 13);
  return {
    kind,
    size: kind === "ring" ? Math.min(size, 0.95) : size,
    spacing,
    y: d.between(-0.5, 1),
    ...(kind === "ring" || kind === "visor" ? { pupil: d.between(0.42, 0.6) } : {}),
  };
}

function accessories(d: Draw): KitAccessory[] {
  const count = d.pick([0, 1, 1, 2]);
  const worn: KitAccessory[] = [];
  const slots = new Set<string>();
  for (let tries = 0; worn.length < count && tries < 8; tries += 1) {
    const kind = d.pick(KitAccessoryKind.literals);
    const slot = KIT_ACCESSORY_SLOTS[kind];
    if (slots.has(slot)) continue;
    slots.add(slot);
    worn.push({
      kind,
      ...(kind === "ears" ? { style: d.pick(["cat", "round", "bunny"] as const) } : {}),
      ...(kind === "orbit"
        ? { count: d.pick([1, 2, 3]), show: "always" as const, tilt: d.between(-30, 0) }
        : {}),
      ...(kind === "motes"
        ? { count: d.pick([2, 3, 4, 5]), show: d.pick(["always", "working"] as const) }
        : {}),
    });
  }
  return worn;
}

function motion(kit: CompanionKit, d: Draw): CompanionKit["motion"] {
  const targets: KitTarget[] = ["stage", "body", "eyes", "mouth"];
  if (kit.accessories.length > 0) targets.push("accessory");
  if (kit.mark.kind !== "none") targets.push("mark");
  const around = kit.accessories.find((a) => KIT_ACCESSORY_SLOTS[a.kind] === "around");
  const allowed = (pose: KitMovingPose, target: KitTarget): KitPreset[] =>
    Object.entries(KIT_PRESET_RULES).flatMap(([preset, rule]) => {
      const p = KitPresetOf(preset);
      if (
        p === undefined ||
        p === "morph" ||
        !rule.poses.includes(pose) ||
        !rule.targets.includes(target)
      )
        return [];
      if (p === "orbit" && around === undefined) return [];
      if (p === "burst" && (target !== "accessory" || around?.show !== "working")) return [];
      return [p];
    });
  const states: Partial<Record<KitMovingPose, KitTrack[]>> = {};
  for (const pose of KIT_MOVING_POSES) {
    const tracks: KitTrack[] = [];
    for (const target of targets) {
      if (tracks.length >= 2 || !d.chance(target === "stage" ? 0.7 : 0.3)) continue;
      const presets = allowed(pose, target);
      if (presets.length === 0) continue;
      const preset = d.pick(presets);
      tracks.push({ target, preset, intensity: d.between(0.4, 1), duration: d.between(0.8, 1.3) });
    }
    states[pose] = tracks;
  }
  return { blink: true, gaze: { enabled: d.chance(0.7), range: d.between(1, 1.8) }, states };
}

const KitPresetOf = (name: string): KitPreset | undefined =>
  KitPreset.literals.find((p) => p === name);

let modes: readonly ModeColours[] | undefined;

const fits = (skin: CompanionSkin) => {
  if (!decodeCompanionSkin(JSON.parse(JSON.stringify(skin))).ok) return false;
  modes ??= defaultModes();
  return skinContrastProblems(skin, {}, modes).length === 0;
};

/**
 * A random avatar from `seed`, keeping the parts in `locks` from `base`. It tries up to 32
 * draws for one that passes every kit rule and keeps 3:1 contrast; `base` itself when none does.
 */
export function randomizeKit(
  seed: string,
  base: CompanionSkin,
  kit: CompanionKit,
  locks: ReadonlySet<KitLock>,
): CompanionSkin {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const d = draw(mulberry32(hash(`${seed}:${attempt}`)));
    const parts: CompanionKit = {
      ...kit,
      body: locks.has("body") ? kit.body : body(d),
      eyes: locks.has("eyes") ? kit.eyes : eyes(d),
      brows: locks.has("brows")
        ? (kit.brows ?? { kind: "none" })
        : { kind: d.chance(0.5) ? "none" : d.pick(KitBrowKind.literals) },
      mouth: locks.has("mouth")
        ? kit.mouth
        : { kind: d.pick(KitMouthKind.literals), width: d.between(0.8, 1.1) },
      accessories: locks.has("accessories") ? kit.accessories : accessories(d),
      mark: locks.has("body") ? kit.mark : { kind: d.pick(["none", "none", "ring"] as const) },
      outline: locks.has("body")
        ? (kit.outline ?? "none")
        : d.pick(["none", "none", "thin", "bold"] as const),
      texture: locks.has("body")
        ? (kit.texture ?? { kind: "none" })
        : { kind: d.pick(["none", "none", "dots", "stripes", "gloss"] as const) },
    };
    const next: CompanionKit = {
      ...parts,
      motion: locks.has("motion") ? kit.motion : motion(parts, d),
    };
    const palette = d.pick(PALETTES);
    const skin: CompanionSkin = {
      ...base,
      avatar: { ...base.avatar, shape: kitHitShape(next.body.kind) },
      renderer: { kind: "kit", kit: next },
      colours: locks.has("colours")
        ? base.colours
        : {
            ...palette,
            accessory: d.pick(ACCESSORY_ROLES),
            outline: palette.ink,
            texture: palette.ink,
          },
    };
    if (fits(skin)) return skin;
  }
  return base;
}
