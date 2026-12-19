import * as Schema from "effect/Schema";

/** A bounded number in the kit: what the schema checks, the maker's slider shows and randomize draws from. */
export interface KitBound {
  readonly min: number;
  readonly max: number;
  readonly default: number;
  readonly step: number;
}

const b = (min: number, max: number, value: number, step: number): KitBound => ({
  min,
  max,
  default: value,
  step,
});

/** Every number a kit takes, in viewBox units (`0 0 40 40`), degrees or plain factors. */
export const KIT_BOUNDS = {
  body: {
    scale: b(0.8, 1.05, 1, 0.01),
    aspect: b(0.75, 1.25, 1, 0.01),
    y: b(-3, 3, 0, 0.1),
    tilt: b(-15, 15, 0, 1),
    roundness: b(0, 1, 0.5, 0.01),
  },
  eyes: {
    size: b(0.6, 1.6, 1, 0.01),
    spacing: b(8, 18, 12, 0.1),
    x: b(-3, 3, 0, 0.1),
    y: b(-5, 5, 0, 0.1),
    stroke: b(1.2, 3, 1.8, 0.1),
    tilt: b(-20, 20, 0, 1),
    pupil: b(0.35, 0.7, 0.5, 0.01),
  },
  brows: {
    size: b(0.6, 1.4, 1, 0.01),
    y: b(-3, 3, 0, 0.1),
    stroke: b(1.2, 3, 1.6, 0.1),
    tilt: b(-20, 20, 0, 1),
  },
  mouth: {
    width: b(0.6, 1.6, 1, 0.01),
    x: b(-3, 3, 0, 0.1),
    y: b(-4, 4, 0, 0.1),
    stroke: b(1.2, 3, 1.8, 0.1),
    curve: b(0, 1.5, 1, 0.01),
    tilt: b(-15, 15, 0, 1),
  },
  accessory: {
    scale: b(0.6, 1.4, 1, 0.01),
    x: b(-4, 4, 0, 0.1),
    y: b(-4, 4, 0, 0.1),
    tilt: b(-30, 30, 0, 1),
    stroke: b(1.2, 3, 1.6, 0.1),
  },
  mark: { size: b(0.6, 1.4, 1, 0.01) },
  texture: {
    opacity: b(0.08, 0.35, 0.18, 0.01),
    scale: b(0.6, 1.6, 1, 0.01),
    angle: b(-60, 60, -30, 1),
  },
  expression: { lookY: b(-3, 3, 0, 0.1), eyeScale: b(0.8, 1.3, 1, 0.01) },
  track: { intensity: b(0, 1, 0.7, 0.01), duration: b(0.5, 2, 1, 0.01) },
  gaze: { range: b(0, 2, 1.6, 0.1) },
} as const;

/** The most tracks one pose may hold. */
export const KIT_TRACKS_MAX = 4;
/** The most accessories a kit wears, each in its own slot. */
export const KIT_ACCESSORIES_MAX = 2;
/** The most distinct alternate bodies a kit morphs into across its poses. */
export const KIT_MORPHS_MAX = 3;
/** The shortest a Working loop may take, after every multiplier. */
export const KIT_LOOP_MIN_MS = 1600;
/** Where accessories must stay, on both axes, so they never leave the icon's glass. */
export const KIT_MARGIN = { min: -8, max: 48 } as const;

const opt = Schema.optionalKey;
const num = (bound: KitBound) =>
  Schema.Number.check(Schema.isBetween({ minimum: bound.min, maximum: bound.max }));
const int = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const B = KIT_BOUNDS;

/** The roles a person may map onto a kit's parts. Needs and error keep amber and red. */
export const KitRole = Schema.Literals([
  "fg",
  "fg-muted",
  "surface-1",
  "surface-3",
  "accent",
  "accent-text",
  "on-accent",
]);
export type KitRole = typeof KitRole.Type;

/** The body shapes. */
export const KitBodyKind = Schema.Literals([
  "circle",
  "squircle",
  "square",
  "blob",
  "diamond",
  "pill",
  "egg",
  "hexagon",
]);
export type KitBodyKind = typeof KitBodyKind.Type;

/** The eyes. */
export const KitEyeKind = Schema.Literals([
  "none",
  "dot",
  "oval",
  "glint",
  "ring",
  "line",
  "arc",
  "sleepy",
  "visor",
]);
export type KitEyeKind = typeof KitEyeKind.Type;

/** The brows. */
export const KitBrowKind = Schema.Literals(["none", "flat", "arched", "angry", "worried"]);
export type KitBrowKind = typeof KitBrowKind.Type;

/** The mouths. */
export const KitMouthKind = Schema.Literals([
  "none",
  "smile",
  "frown",
  "flat",
  "open",
  "grin",
  "cat",
  "o",
  "wavy",
]);
export type KitMouthKind = typeof KitMouthKind.Type;

/** The accessories and hats. */
export const KitAccessoryKind = Schema.Literals([
  "antenna",
  "leaf",
  "ears",
  "horns",
  "cap",
  "halo",
  "bow",
  "headphones",
  "orbit",
  "motes",
]);
export type KitAccessoryKind = typeof KitAccessoryKind.Type;

/** Where an accessory sits; a kit wears at most one per slot. */
export type KitSlot = "crown" | "ear" | "trim" | "around";

/** Each accessory's slot. */
export const KIT_ACCESSORY_SLOTS: Readonly<Record<KitAccessoryKind, KitSlot>> = {
  antenna: "crown",
  leaf: "crown",
  ears: "crown",
  horns: "crown",
  cap: "crown",
  halo: "crown",
  bow: "trim",
  headphones: "ear",
  orbit: "around",
  motes: "around",
};

/** The body. */
export const KitBody = Schema.Struct({
  kind: KitBodyKind,
  scale: opt(num(B.body.scale)),
  aspect: opt(num(B.body.aspect)),
  y: opt(num(B.body.y)),
  tilt: opt(num(B.body.tilt)),
  roundness: opt(num(B.body.roundness)),
});
export type KitBody = typeof KitBody.Type;

/** The eyes; `pupil` only for ring and visor eyes. */
export const KitEyes = Schema.Struct({
  kind: KitEyeKind,
  size: opt(num(B.eyes.size)),
  spacing: opt(num(B.eyes.spacing)),
  x: opt(num(B.eyes.x)),
  y: opt(num(B.eyes.y)),
  stroke: opt(num(B.eyes.stroke)),
  tilt: opt(num(B.eyes.tilt)),
  pupil: opt(num(B.eyes.pupil)),
});
export type KitEyes = typeof KitEyes.Type;

/** The brows, over the eyes. */
export const KitBrows = Schema.Struct({
  kind: KitBrowKind,
  size: opt(num(B.brows.size)),
  y: opt(num(B.brows.y)),
  stroke: opt(num(B.brows.stroke)),
  tilt: opt(num(B.brows.tilt)),
});
export type KitBrows = typeof KitBrows.Type;

/** The mouth. */
export const KitMouth = Schema.Struct({
  kind: KitMouthKind,
  width: opt(num(B.mouth.width)),
  x: opt(num(B.mouth.x)),
  y: opt(num(B.mouth.y)),
  stroke: opt(num(B.mouth.stroke)),
  curve: opt(num(B.mouth.curve)),
  tilt: opt(num(B.mouth.tilt)),
});
export type KitMouth = typeof KitMouth.Type;

/**
 * An accessory. `count` only for orbit (0 to 3) and motes (2 to 5), `style` only for ears, `show`
 * only for orbit and motes.
 */
export const KitAccessory = Schema.Struct({
  kind: KitAccessoryKind,
  scale: opt(num(B.accessory.scale)),
  x: opt(num(B.accessory.x)),
  y: opt(num(B.accessory.y)),
  tilt: opt(num(B.accessory.tilt)),
  stroke: opt(num(B.accessory.stroke)),
  count: opt(int(0, 5)),
  style: opt(Schema.Literals(["cat", "round", "bunny"])),
  show: opt(Schema.Literals(["always", "working"])),
});
export type KitAccessory = typeof KitAccessory.Type;

/** The state mark: Pebble's inner mark, a glow ring while working, or none. */
export const KitMark = Schema.Struct({
  kind: Schema.Literals(["state", "cross", "ring", "none"]),
  size: opt(num(B.mark.size)),
});
export type KitMark = typeof KitMark.Type;

/** The body's outline. */
export const KitOutline = Schema.Literals(["none", "thin", "bold"]);
export type KitOutline = typeof KitOutline.Type;

/** Shading on the body and eyes: flat, or a soft or deep rim, sheen and eye glints in the ink role. */
export const KitDepth = Schema.Literals(["flat", "soft", "deep"]);
export type KitDepth = typeof KitDepth.Type;

/** A texture over the body, under the face. */
export const KitTexture = Schema.Struct({
  kind: Schema.Literals(["none", "dots", "stripes", "gloss"]),
  opacity: opt(num(B.texture.opacity)),
  scale: opt(num(B.texture.scale)),
  angle: opt(num(B.texture.angle)),
});
export type KitTexture = typeof KitTexture.Type;

/** A pose's face: parts it swaps and where the eyes look. A swap applies only to a drawn part. */
export const KitExpression = Schema.Struct({
  eyes: opt(KitEyeKind),
  brows: opt(KitBrowKind),
  mouth: opt(KitMouthKind),
  lookY: opt(num(B.expression.lookY)),
  eyeScale: opt(num(B.expression.eyeScale)),
});
export type KitExpression = typeof KitExpression.Type;

/** What a motion track moves. */
export const KitTarget = Schema.Literals(["stage", "body", "eyes", "mouth", "accessory", "mark"]);
export type KitTarget = typeof KitTarget.Type;

/** The motion library: gestures play once, settles hold an end pose, loops run only in Working. */
export const KitPreset = Schema.Literals([
  "none",
  "pop",
  "squash",
  "wobble",
  "hop",
  "shake",
  "glitch",
  "flick",
  "burst",
  "tilt",
  "perk",
  "droop",
  "morph",
  "look",
  "squint",
  "surprise",
  "roll",
  "blink2",
  "wiggle",
  "peek",
  "flip",
  "bounce",
  "doze",
  "wave",
  "breathe",
  "sway",
  "glow",
  "spin",
  "orbit",
]);
export type KitPreset = typeof KitPreset.Type;

/** The easings a track may pick. */
export const KitEasing = Schema.Literals([
  "linear",
  "ease-out",
  "ease-in-out",
  "emphasized",
  "overshoot",
  "anticipate",
  "steps-1",
  "steps-2",
  "steps-3",
]);
export type KitEasing = typeof KitEasing.Type;

/** One motion: a preset aimed at a part, tuned. `morphTo` only, and always, on morph. */
export const KitTrack = Schema.Struct({
  target: KitTarget,
  preset: KitPreset,
  intensity: num(B.track.intensity),
  duration: opt(num(B.track.duration)),
  easing: opt(KitEasing),
  flip: opt(Schema.Boolean),
  morphTo: opt(KitBodyKind),
});
export type KitTrack = typeof KitTrack.Type;

const Tracks = Schema.Array(KitTrack).check(Schema.isMaxLength(KIT_TRACKS_MAX));

/** The poses a kit moves in; idle is a still pose with a blink and takes no tracks. */
export const KIT_MOVING_POSES = [
  "hover",
  "listening",
  "working",
  "needs",
  "reply",
  "error",
] as const;
/** A pose that may take tracks. */
export type KitMovingPose = (typeof KIT_MOVING_POSES)[number];

const PerPose = <S extends Schema.Top>(value: S) =>
  Schema.Struct({
    hover: opt(value),
    listening: opt(value),
    working: opt(value),
    needs: opt(value),
    reply: opt(value),
    error: opt(value),
  });

/** A kit's motion: the blink, pointer gaze, and the tracks of each pose. A missing pose uses the defaults. */
export const KitMotion = Schema.Struct({
  blink: opt(Schema.Boolean),
  fidget: opt(Schema.Boolean),
  gaze: opt(Schema.Struct({ enabled: Schema.Boolean, range: num(B.gaze.range) })),
  states: PerPose(Tracks),
});
export type KitMotion = typeof KitMotion.Type;

/** A composed avatar: parts from the libraries, each tuned, with motion per pose. */
export const CompanionKit = Schema.Struct({
  body: KitBody,
  eyes: KitEyes,
  brows: opt(KitBrows),
  mouth: KitMouth,
  accessories: Schema.Array(KitAccessory).check(Schema.isMaxLength(KIT_ACCESSORIES_MAX)),
  mark: KitMark,
  outline: opt(KitOutline),
  texture: opt(KitTexture),
  depth: opt(KitDepth),
  expressions: opt(PerPose(KitExpression)),
  motion: KitMotion,
});
export type CompanionKit = typeof CompanionKit.Type;

/** How a preset behaves, how long it takes, how it eases, and where it may be used. */
export interface KitPresetRule {
  readonly type: "gesture" | "settle" | "loop";
  readonly baseMs: number;
  readonly easing: KitEasing;
  readonly targets: readonly KitTarget[];
  readonly poses: readonly KitMovingPose[];
  readonly easings?: readonly KitEasing[];
}

const ALL_TARGETS = KitTarget.literals;
const STEPS: readonly KitEasing[] = ["steps-1", "steps-2", "steps-3"];
const SMOOTH: readonly KitEasing[] = ["linear", "ease-in-out"];

/** The allow matrix of the motion library (docs/design/mocks/companion-mode/avatar-kit.md §3). */
export const KIT_PRESET_RULES: Readonly<Record<Exclude<KitPreset, "none">, KitPresetRule>> = {
  pop: {
    type: "gesture",
    baseMs: 420,
    easing: "ease-out",
    targets: ["stage", "body", "eyes", "mouth", "accessory", "mark"],
    poses: ["hover", "listening", "needs", "reply"],
  },
  squash: {
    type: "gesture",
    baseMs: 520,
    easing: "emphasized",
    targets: ["stage", "body"],
    poses: ["hover", "listening", "needs", "reply", "error"],
  },
  wobble: {
    type: "gesture",
    baseMs: 680,
    easing: "anticipate",
    targets: ["stage", "body", "accessory"],
    poses: ["hover", "needs", "reply", "error"],
  },
  hop: {
    type: "gesture",
    baseMs: 760,
    easing: "ease-out",
    targets: ["stage"],
    poses: ["hover", "needs", "reply"],
  },
  shake: {
    type: "gesture",
    baseMs: 440,
    easing: "ease-in-out",
    targets: ["stage", "eyes"],
    poses: ["needs", "error"],
  },
  glitch: {
    type: "gesture",
    baseMs: 480,
    easing: "steps-2",
    targets: ["stage", "body", "eyes", "mouth"],
    poses: ["error"],
    easings: STEPS,
  },
  flick: {
    type: "gesture",
    baseMs: 380,
    easing: "ease-out",
    targets: ["accessory", "eyes", "mouth"],
    poses: ["hover", "listening", "needs", "reply"],
  },
  burst: {
    type: "gesture",
    baseMs: 560,
    easing: "ease-out",
    targets: ["accessory", "mark"],
    poses: ["needs", "reply"],
  },
  tilt: {
    type: "settle",
    baseMs: 340,
    easing: "overshoot",
    targets: ["stage", "eyes", "mouth", "accessory"],
    poses: ["hover", "listening", "working", "needs", "reply", "error"],
  },
  perk: {
    type: "settle",
    baseMs: 320,
    easing: "overshoot",
    targets: ["stage", "eyes", "accessory"],
    poses: ["hover", "listening", "working", "needs", "reply"],
  },
  droop: {
    type: "settle",
    baseMs: 300,
    easing: "ease-out",
    targets: ["stage", "eyes", "mouth", "accessory"],
    poses: ["error"],
  },
  morph: {
    type: "settle",
    baseMs: 320,
    easing: "emphasized",
    targets: ["body"],
    poses: ["listening", "working", "needs", "reply", "error"],
  },
  look: {
    type: "gesture",
    baseMs: 900,
    easing: "ease-in-out",
    targets: ["eyes"],
    poses: ["hover", "listening", "needs", "reply"],
  },
  squint: {
    type: "settle",
    baseMs: 260,
    easing: "ease-out",
    targets: ["eyes"],
    poses: ["listening", "working", "error"],
  },
  surprise: {
    type: "gesture",
    baseMs: 520,
    easing: "overshoot",
    targets: ["eyes", "mouth"],
    poses: ["hover", "needs", "reply"],
  },
  roll: {
    type: "gesture",
    baseMs: 900,
    easing: "ease-in-out",
    targets: ["eyes"],
    poses: ["needs", "reply", "error"],
  },
  blink2: {
    type: "gesture",
    baseMs: 560,
    easing: "ease-in-out",
    targets: ["eyes"],
    poses: ["hover", "listening", "needs", "reply"],
  },
  wiggle: {
    type: "gesture",
    baseMs: 620,
    easing: "ease-in-out",
    targets: ["stage", "body", "accessory"],
    poses: ["hover", "needs", "reply"],
  },
  peek: {
    type: "gesture",
    baseMs: 820,
    easing: "emphasized",
    targets: ["stage"],
    poses: ["hover", "listening", "needs"],
  },
  flip: {
    type: "gesture",
    baseMs: 720,
    easing: "emphasized",
    targets: ["stage", "body"],
    poses: ["needs", "reply"],
  },
  bounce: {
    type: "gesture",
    baseMs: 900,
    easing: "ease-out",
    targets: ["stage"],
    poses: ["hover", "needs", "reply"],
  },
  doze: {
    type: "gesture",
    baseMs: 1400,
    easing: "ease-in-out",
    targets: ["stage", "body"],
    poses: ["hover", "listening", "working"],
  },
  wave: {
    type: "gesture",
    baseMs: 1000,
    easing: "ease-in-out",
    targets: ["stage", "accessory"],
    poses: ["hover", "needs", "reply"],
  },
  breathe: {
    type: "loop",
    baseMs: 2400,
    easing: "ease-in-out",
    targets: ["stage", "body", "accessory", "mark"],
    poses: ["working"],
    easings: SMOOTH,
  },
  sway: {
    type: "loop",
    baseMs: 2400,
    easing: "ease-in-out",
    targets: ["stage", "body", "accessory", "eyes"],
    poses: ["working"],
    easings: SMOOTH,
  },
  glow: {
    type: "loop",
    baseMs: 3200,
    easing: "ease-in-out",
    targets: ["eyes", "accessory", "mark"],
    poses: ["working"],
    easings: SMOOTH,
  },
  spin: {
    type: "loop",
    baseMs: 4200,
    easing: "linear",
    targets: ["body", "accessory"],
    poses: ["working"],
    easings: ["linear"],
  },
  orbit: {
    type: "loop",
    baseMs: 3600,
    easing: "linear",
    targets: ["accessory"],
    poses: ["working"],
    easings: ["linear"],
  },
};

/** Every target, for pickers. */
export const KIT_TARGETS: readonly KitTarget[] = ALL_TARGETS;

/** How long a track's loop takes, in ms, at a skin intensity. */
export const kitLoopPeriod = (track: KitTrack, calm: boolean): number => {
  if (track.preset === "none") return 0;
  const rule = KIT_PRESET_RULES[track.preset];
  const speed =
    track.preset === "spin" || track.preset === "orbit" ? 0.5 + 0.5 * track.intensity : 1;
  return (rule.baseMs * (track.duration ?? 1) * (calm ? 1.25 : 1)) / speed;
};

/** The longest a gesture or settle plays, in ms: a pose change never holds motion longer. */
export const KIT_GESTURE_MAX_MS = 1520;

/** How long a gesture or settle takes, in ms, at a skin intensity, at most `KIT_GESTURE_MAX_MS`. */
export const kitGestureMs = (track: KitTrack, calm: boolean): number =>
  track.preset === "none"
    ? 0
    : Math.min(
        KIT_GESTURE_MAX_MS,
        KIT_PRESET_RULES[track.preset].baseMs * (track.duration ?? 1) * (calm ? 0.75 : 1),
      );

/** The square-ish hit area the icon's button takes for a body. */
export const kitHitShape = (kind: KitBodyKind): "circle" | "squircle" | "square" =>
  kind === "squircle" ? "squircle" : kind === "square" ? "square" : "circle";
