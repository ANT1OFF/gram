import {
  KIT_ACCESSORY_SLOTS,
  KIT_LOOP_MIN_MS,
  KIT_MARGIN,
  KIT_MORPHS_MAX,
  KIT_MOVING_POSES,
  KIT_PRESET_RULES,
  kitLoopPeriod,
  type CompanionKit,
  type KitEyeKind,
  type KitExpression,
  type KitMovingPose,
  type KitTrack,
} from "./companion-kit.ts";
import {
  kitAccessoryBox,
  kitBodyBox,
  kitBrowsBox,
  kitEyeHalf,
  kitEyesBox,
  kitMouthBox,
  type KitBox,
} from "./companion-kit-geometry.ts";
import type { CompanionAvatarParams } from "./companion-skin.ts";

/** Each pose's face when a kit names none: eyes up on hover, an "o" while listening, and so on. */
export const DEFAULT_EXPRESSIONS: NonNullable<CompanionKit["expressions"]> = {
  hover: { lookY: -1, eyeScale: 1.1 },
  listening: { lookY: 1.5, mouth: "o" },
  reply: { mouth: "open" },
  error: { eyes: "line", mouth: "frown", brows: "worried" },
};

const t = (
  target: KitTrack["target"],
  preset: KitTrack["preset"],
  intensity: number,
): KitTrack => ({
  target,
  preset,
  intensity,
});

/** The tracks a pose plays when a kit names none for it (docs/design/mocks/companion-mode/avatar-kit.md §4). */
export function defaultTracks(kit: CompanionKit, pose: KitMovingPose): KitTrack[] {
  const crown = kit.accessories.some((a) => KIT_ACCESSORY_SLOTS[a.kind] === "crown");
  const around = kit.accessories.some((a) => KIT_ACCESSORY_SLOTS[a.kind] === "around");
  const any = kit.accessories.length > 0;
  switch (pose) {
    case "hover":
      return [t("stage", "pop", 0.35), ...(crown ? [t("accessory", "flick", 0.6)] : [])];
    case "listening":
      return kit.eyes.kind === "none" ? [] : [t("eyes", "perk", 0.5)];
    case "working":
      return [
        t("body", "breathe", 0.6),
        ...(around ? [t("accessory", "orbit", 1)] : any ? [t("accessory", "sway", 0.4)] : []),
        ...(kit.mark.kind === "none" ? [] : [t("mark", "glow", 1)]),
      ];
    case "needs":
      return [t("stage", "hop", 0.8)];
    case "reply":
      return [t("stage", "squash", 0.7)];
    case "error":
      return [t("stage", "shake", 0.8), ...(any ? [t("accessory", "droop", 0.8)] : [])];
  }
}

/** The tracks `pose` plays: the kit's own, else the defaults. */
export const kitTracks = (kit: CompanionKit, pose: KitMovingPose): readonly KitTrack[] =>
  kit.motion.states[pose] ?? defaultTracks(kit, pose);

/** The face `pose` swaps to: the kit's own expressions, else the defaults. */
export const kitExpression = (kit: CompanionKit, pose: KitMovingPose): KitExpression =>
  (kit.expressions ?? DEFAULT_EXPRESSIONS)[pose] ?? {};

const LEGACY_MOTION: CompanionKit["motion"] = {
  blink: true,
  states: {
    hover: [],
    listening: [],
    error: [],
    working: [{ target: "mark", preset: "glow", intensity: 1, duration: 1, easing: "ease-in-out" }],
    needs: [{ target: "stage", preset: "pop", intensity: 1, duration: 1, easing: "ease-out" }],
    reply: [{ target: "stage", preset: "pop", intensity: 1, duration: 1, easing: "ease-out" }],
  },
};

const ROUNDNESS: Record<CompanionAvatarParams["shape"], number> = {
  circle: 0.5,
  squircle: 0.625,
  square: 0.5,
  blob: 0.5,
};

/** A version 2 `params` avatar as a kit: what Gram draws for Pebble, Gram, Sprout and Beacon. */
export function kitFromParams(params: CompanionAvatarParams): CompanionKit {
  const face = params.eyes !== "none" || params.mouth !== "none";
  return {
    body: { kind: params.shape, roundness: ROUNDNESS[params.shape] },
    eyes: { kind: params.eyes },
    mouth: { kind: params.mouth },
    accessories: params.accessory === "none" ? [] : [{ kind: params.accessory }],
    mark: { kind: params.mark === "none" ? (face ? "ring" : "none") : params.mark },
    expressions: {
      hover: params.eyes === "dot" ? { lookY: -1, eyeScale: 1.15 } : { lookY: -1 },
      listening: { lookY: 1.5, mouth: "o" },
      reply: { mouth: "open" },
      error: { eyes: "line", mouth: "frown" },
    },
    motion: LEGACY_MOTION,
  };
}

const inside = (inner: KitBox, outer: KitBox, inset: number) =>
  inner.left >= outer.left + inset &&
  inner.right <= outer.right - inset &&
  inner.top >= outer.top + inset &&
  inner.bottom <= outer.bottom - inset;

const ROUND_EYES: readonly KitEyeKind[] = ["dot", "oval", "glint", "ring"];

function trackProblems(
  kit: CompanionKit,
  pose: KitMovingPose,
  tracks: readonly KitTrack[],
  calm: boolean,
): string[] {
  const problems: string[] = [];
  const seen = new Map<string, number>();
  const around = kit.accessories.find((a) => KIT_ACCESSORY_SLOTS[a.kind] === "around");
  for (const track of tracks) {
    const where = `The ${pose} ${track.preset} on ${track.target}`;
    if (track.preset !== "morph" && track.morphTo !== undefined)
      problems.push(`${where} names a morph shape, which only morph takes.`);
    if (track.preset === "none") continue;
    const rule = KIT_PRESET_RULES[track.preset];
    if (!rule.poses.includes(pose)) problems.push(`${where} isn't allowed in ${pose}.`);
    if (!rule.targets.includes(track.target)) problems.push(`${where} can't move that part.`);
    if (
      track.easing !== undefined &&
      rule.easings !== undefined &&
      !rule.easings.includes(track.easing)
    )
      problems.push(`${where} can't ease ${track.easing}.`);
    if (track.target === "accessory" && kit.accessories.length === 0)
      problems.push(`${where} moves an accessory the kit doesn't wear.`);
    if (track.target === "mark" && kit.mark.kind === "none")
      problems.push(`${where} moves a mark the kit doesn't draw.`);
    if (track.preset === "orbit" && around === undefined)
      problems.push(`${where} needs an orbit or motes accessory.`);
    if (track.preset === "burst" && track.target === "accessory" && around?.show !== "working")
      problems.push(`${where} needs orbit or motes shown only while working.`);
    if (track.preset === "morph") {
      if (track.morphTo === undefined) problems.push(`${where} names no shape to morph to.`);
      else if (track.morphTo === kit.body.kind)
        problems.push(`${where} morphs to the shape it has.`);
    }
    if (rule.type === "loop") {
      const period = kitLoopPeriod(track, calm);
      if (period < KIT_LOOP_MIN_MS)
        problems.push(
          `${where} loops every ${Math.round(period)} ms; at least ${KIT_LOOP_MIN_MS} ms.`,
        );
    }
    const key = track.preset === "morph" ? "body:morph" : track.target;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  for (const [key, count] of seen)
    if (count > 1)
      problems.push(
        `The ${pose} pose moves ${key.split(":")[0]} with ${count} tracks; one at most.`,
      );
  return problems;
}

/**
 * What in a decoded kit breaks the kit's rules: fields on the wrong kind, two accessories in one
 * slot, motion a pose doesn't allow or that loops too fast, and parts that leave the body or the
 * glass. Each names the part and how to fix it.
 */
export function kitProblems(kit: CompanionKit, intensity: "still" | "calm" | "lively"): string[] {
  const problems: string[] = [];
  const { eyes, brows, mouth, body } = kit;
  if (eyes.pupil !== undefined && eyes.kind !== "ring" && eyes.kind !== "visor")
    problems.push("Only ring and visor eyes take a pupil.");
  const slots = new Set<string>();
  for (const accessory of kit.accessories) {
    const slot = KIT_ACCESSORY_SLOTS[accessory.kind];
    if (slots.has(slot)) problems.push(`Two accessories use the ${slot} slot; wear one there.`);
    slots.add(slot);
    if (accessory.count !== undefined) {
      if (accessory.kind === "orbit" && accessory.count > 3)
        problems.push("An orbit carries at most 3 satellites.");
      else if (accessory.kind === "motes" && accessory.count < 2)
        problems.push("Motes come 2 to 5 at a time.");
      else if (accessory.kind !== "orbit" && accessory.kind !== "motes")
        problems.push(`A ${accessory.kind} takes no count.`);
    }
    if (accessory.style !== undefined && accessory.kind !== "ears")
      problems.push(`A ${accessory.kind} takes no style.`);
    if (accessory.show !== undefined && accessory.kind !== "orbit" && accessory.kind !== "motes")
      problems.push(`A ${accessory.kind} takes no "show".`);
    const box = kitAccessoryBox(accessory, body);
    if (
      box.left < KIT_MARGIN.min ||
      box.top < KIT_MARGIN.min ||
      box.right > KIT_MARGIN.max ||
      box.bottom > KIT_MARGIN.max
    )
      problems.push(
        `The ${accessory.kind} reaches outside the icon; make it smaller or move it in.`,
      );
  }

  const calm = intensity === "calm";
  const morphs = new Set<string>();
  for (const pose of KIT_MOVING_POSES) {
    const tracks = kit.motion.states[pose];
    if (tracks === undefined) continue;
    problems.push(...trackProblems(kit, pose, tracks, calm));
    for (const track of tracks)
      if (track.preset === "morph" && track.morphTo !== undefined) morphs.add(track.morphTo);
  }
  if (morphs.size > KIT_MORPHS_MAX)
    problems.push(`It morphs into ${morphs.size} shapes; at most ${KIT_MORPHS_MAX}.`);

  const area = kitBodyBox(body);
  const eyeKinds = new Set<KitEyeKind>([eyes.kind]);
  for (const pose of KIT_MOVING_POSES) {
    const swap = kitExpression(kit, pose).eyes;
    if (swap !== undefined && eyes.kind !== "none") eyeKinds.add(swap);
  }
  for (const kind of eyeKinds) {
    const box = kitEyesBox(eyes, kind);
    if (box !== undefined && !inside(box, area, 1.5))
      problems.push(`The ${kind} eyes leave the body; move them in or make them smaller.`);
    if (ROUND_EYES.includes(kind)) {
      const need = 2 * kitEyeHalf(eyes, kind).w + 1;
      const spacing = eyes.spacing ?? 12;
      if (spacing < need)
        problems.push(
          `The ${kind} eyes overlap: spacing ${spacing} needs at least ${Math.round(need * 10) / 10}.`,
        );
    }
  }
  const browBox = kitBrowsBox(eyes, brows);
  if (browBox !== undefined && !inside(browBox, area, 1.5))
    problems.push("The brows leave the body; move them down.");
  const mouthBox = kitMouthBox(mouth);
  if (mouthBox !== undefined && !inside(mouthBox, area, 1.5))
    problems.push("The mouth leaves the body; move it in.");
  return problems;
}
