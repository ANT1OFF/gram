# Companion avatar kit: design

[Up: companion skins proposal](kit.md) · [Animated avatars](animated-avatars.md) ·
[Companion mode brief](brief.md)

The avatar becomes a kit: a body, eyes, brows, a mouth, up to two accessories, a state mark, an
outline and a texture, each picked from a fixed library and tuned with bounded numbers. Motion is
a short list of tracks per pose, each a preset from a fixed library aimed at one part. Colours are
token roles mapped per part. Everything is data a strict schema can check. No SVG, CSS or script
comes from the skin.

This supersedes the schema section of [animated-avatars.md](animated-avatars.md): `params` stays
frozen at today's enums and gains no `motion` field. New parts exist only in `kit`, and the
animated avatars ship as kit presets (section 5).

**Where the maker lives.** Gram has no maker in Settings. The set of companions Gram ships is
designed in the companion studio (section 6), run on its own with `bun run studio`, and saved as
`apps/web/src/companion/presets/companion-presets.json` (`gram.companion-presets/1`: a list of
`gram.companion-skin/2` documents, each read through the strict decode and the contrast check).
Gram builds that file in; Pebble, the default icon, is the first of them. The companion button's
setup, and the Customize popover on the icon, are where a person picks from the set and makes
their own with a lighter maker (no motion editor, seed or locks), or imports a `.gramskin`.

## Hard rules (every kit, checked, not just intended)

1. **Idle is still.** A rest pose plus the existing random blink every 4 to 9 s (`BLINK_MS`).
   Idle takes no tracks.
2. **Only Working loops.** Loop presets are refused in any other state. A loop's period is at
   least 1.6 s after every multiplier. One-shots last at most 1.52 s.
3. **Still means still.** Settings → Motion Reduced or Off, or skin intensity `still`, draws every
   pose's end state with no animations, transitions, blink or gaze.
4. **Transform and opacity only.** Every keyframe the engine generates holds only `transform`,
   `opacity`, `offset` and `easing`. Morph crossfades and scales pre-drawn body layers; nothing
   animates `d`, `r`, `filter` or a dash offset.
5. **Readable at 40 to 64 px.** Bounds keep strokes at least 1.2 units and bodies at least 28.8
   units across. Face parts must sit inside the body, eyes must not overlap, and accessories must
   stay inside the margin `[-6, 46]` on both axes.
6. **Contrast at least 3:1** in Gram's default palette, light and dark, through the glass: body
   (or a bold outline) against the glass, ink against the body (and against any texture over it),
   accessories against the glass. Needs keeps `status-needs-mark`, error keeps `danger` and
   `surface-1`.
7. **Strict.** Unknown fields are refused. Fields that only apply to one kind (`pupil`, `count`,
   `style`, `show`, `morphTo`) are refused on any other kind. Version 1 skins are still upgraded.

---

## 1. Schema

Kits live in `gram.companion-skin/2` as a fourth renderer kind. This adds to the union and
removes nothing, so existing skins, embedders' skin lists and `data-testid`s keep working. An
older Gram refuses a kit skin with its existing "renderer" decode error. New file
`packages/contracts/src/companion-kit.ts`, re-exported from the contracts index:

```ts
import * as Schema from "effect/Schema";

const opt = Schema.optionalKey;
interface Bound {
  readonly min: number;
  readonly max: number;
  readonly default: number;
  readonly step: number;
}
const num = (b: Bound) => Schema.Number.check(Schema.isBetween({ minimum: b.min, maximum: b.max }));
const int = (min: number, max: number) =>
  Schema.Int.check(Schema.isBetween({ minimum: min, maximum: max }));

/** One source for the schema, the maker's sliders and the randomizer. Units are viewBox units (0 0 40 40). */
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
} as const; // b(min, max, default, step) builds a Bound

export const KIT_TRACKS_MAX = 4; // per pose
export const KIT_ACCESSORIES_MAX = 2; // distinct slots
export const KIT_MORPHS_MAX = 3; // distinct alternate bodies across all poses
export const KIT_LOOP_MIN_MS = 1600;
export const KIT_MARGIN = { min: -6, max: 46 } as const;

/** The roles a person may map onto parts. Needs and error colours are not on the list. */
export const KitRole = Schema.Literals([
  "fg",
  "fg-muted",
  "surface-1",
  "surface-3",
  "accent",
  "accent-text",
  "on-accent",
]);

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
export const KitBrowKind = Schema.Literals(["none", "flat", "arched", "angry", "worried"]);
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

const B = KIT_BOUNDS;
export const KitBody = Schema.Struct({
  kind: KitBodyKind,
  scale: opt(num(B.body.scale)),
  aspect: opt(num(B.body.aspect)),
  y: opt(num(B.body.y)),
  tilt: opt(num(B.body.tilt)),
  roundness: opt(num(B.body.roundness)),
});
export const KitEyes = Schema.Struct({
  kind: KitEyeKind,
  size: opt(num(B.eyes.size)),
  spacing: opt(num(B.eyes.spacing)),
  x: opt(num(B.eyes.x)),
  y: opt(num(B.eyes.y)),
  stroke: opt(num(B.eyes.stroke)),
  tilt: opt(num(B.eyes.tilt)),
  pupil: opt(num(B.eyes.pupil)), // ring and visor only
});
export const KitBrows = Schema.Struct({
  kind: KitBrowKind,
  size: opt(num(B.brows.size)),
  y: opt(num(B.brows.y)),
  stroke: opt(num(B.brows.stroke)),
  tilt: opt(num(B.brows.tilt)),
});
export const KitMouth = Schema.Struct({
  kind: KitMouthKind,
  width: opt(num(B.mouth.width)),
  x: opt(num(B.mouth.x)),
  y: opt(num(B.mouth.y)),
  stroke: opt(num(B.mouth.stroke)),
  curve: opt(num(B.mouth.curve)),
  tilt: opt(num(B.mouth.tilt)),
});
export const KitAccessory = Schema.Struct({
  kind: KitAccessoryKind,
  scale: opt(num(B.accessory.scale)),
  x: opt(num(B.accessory.x)),
  y: opt(num(B.accessory.y)),
  tilt: opt(num(B.accessory.tilt)),
  stroke: opt(num(B.accessory.stroke)),
  count: opt(int(0, 5)), // orbit 0–3 (default 2), motes 2–5 (default 3)
  style: opt(Schema.Literals(["cat", "round", "bunny"])), // ears only, default "cat"
  show: opt(Schema.Literals(["always", "working"])), // orbit and motes only, default "always"
});
export const KitMark = Schema.Struct({
  kind: Schema.Literals(["state", "ring", "none"]),
  size: opt(num(B.mark.size)),
});
export const KitOutline = Schema.Literals(["none", "thin", "bold"]); // 1.2 / 2.4 units
export const KitTexture = Schema.Struct({
  kind: Schema.Literals(["none", "dots", "stripes", "gloss"]),
  opacity: opt(num(B.texture.opacity)),
  scale: opt(num(B.texture.scale)),
  angle: opt(num(B.texture.angle)),
});

/** A pose's face swaps. A swap applies only where the base part is drawn (kind not "none"). */
export const KitExpression = Schema.Struct({
  eyes: opt(KitEyeKind),
  brows: opt(KitBrowKind),
  mouth: opt(KitMouthKind),
  lookY: opt(num(B.expression.lookY)),
  eyeScale: opt(num(B.expression.eyeScale)),
});

export const KitTarget = Schema.Literals(["stage", "body", "eyes", "mouth", "accessory", "mark"]);
export const KitPreset = Schema.Literals([
  "none",
  "pop",
  "squash",
  "wobble",
  "hop",
  "shake",
  "glitch",
  "flick",
  "burst", // gestures
  "tilt",
  "perk",
  "droop",
  "morph", // settles
  "breathe",
  "sway",
  "glow",
  "spin",
  "orbit", // Working loops
]);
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
export const KitTrack = Schema.Struct({
  target: KitTarget,
  preset: KitPreset,
  intensity: num(B.track.intensity),
  duration: opt(num(B.track.duration)), // multiplies the preset's base time; >1 is slower
  easing: opt(KitEasing), // default: the preset's own
  flip: opt(Schema.Boolean), // mirrors rotation and x; default false
  morphTo: opt(KitBodyKind), // morph only, required there
});
const Tracks = Schema.Array(KitTrack).check(Schema.isMaxLength(KIT_TRACKS_MAX));

/** A missing pose key uses the default map (section 4); an empty array means no motion. */
export const KitMotion = Schema.Struct({
  blink: opt(Schema.Boolean), // default true
  gaze: opt(Schema.Struct({ enabled: Schema.Boolean, range: num(B.gaze.range) })), // default off
  states: Schema.Struct({
    hover: opt(Tracks),
    listening: opt(Tracks),
    working: opt(Tracks),
    needs: opt(Tracks),
    reply: opt(Tracks),
    error: opt(Tracks),
  }),
});

export const CompanionKit = Schema.Struct({
  body: KitBody,
  eyes: KitEyes,
  brows: opt(KitBrows), // default none
  mouth: KitMouth,
  accessories: Schema.Array(KitAccessory).check(Schema.isMaxLength(KIT_ACCESSORIES_MAX)),
  mark: KitMark,
  outline: opt(KitOutline), // default none
  texture: opt(KitTexture), // default none
  expressions: opt(
    Schema.Struct({
      hover: opt(KitExpression),
      listening: opt(KitExpression),
      working: opt(KitExpression),
      needs: opt(KitExpression),
      reply: opt(KitExpression),
      error: opt(KitExpression),
    }),
  ), // missing: DEFAULT_EXPRESSIONS
  motion: KitMotion,
});
```

Changes in `companion-skin.ts`:

```ts
// CompanionRenderer gains:
Schema.Struct({ kind: Schema.Literal("kit"), kit: CompanionKit }),

// CompanionColours gains three optional roles (kit only), each KitRole:
outline: opt(KitRole),     // default: ink
texture: opt(KitRole),     // default: ink
accessory: opt(KitRole),   // default: fg-muted (stems, bands, caps, horns, rings)
// body/ink/accent keep CompanionTokenRole for old skins; a kit skin naming danger or
// status-needs-mark there is refused ("Needs and error colours can't be remapped").
```

`skin.motion.intensity` stays: `lively` is the amplitude ×1; `calm` makes amplitude ×0.6, gestures
×0.75 as long and loops ×1.25 as long; `still` turns all motion off. Settings → Motion Reduced or Off
forces `still` (`motionOf`, unchanged).

### Cross-field checks (`kitProblems`, run after decode, inside `companionSkinProblems`)

Each check names the part and the fix:

- Kind-only fields: `pupil` only on ring and visor eyes, `count` only on orbit (0–3) and motes
  (2–5), `style` only on ears, `show` only on orbit and motes, `morphTo` only on morph tracks.
- Accessories use distinct slots: **crown** (antenna, leaf, ears, horns, cap, halo), **ear**
  (headphones), **trim** (bow), **around** (orbit, motes).
- Tracks follow the allow matrix (section 3): the preset is allowed in that pose and on that
  target. There is at most one track per target per pose; morph is the one exception and may share
  `body` with one other track. Orbit and burst need an around-slot accessory, and burst also needs
  `show: "working"`.
- Loops: `base × duration × (calm ? 1.25 : 1) ≥ 1600 ms`; spin and orbit also divide by
  `(0.5 + 0.5 × intensity)`. The check reports the computed period.
- Easing: glitch takes `steps-*` only; spin and orbit take `linear` only; breathe, sway and glow
  take `linear` or `ease-in-out`. Other presets take any easing.
- Morph: `morphTo` differs from `body.kind`, and there are at most 3 distinct alternates.
- Geometry: eyes, brows and mouth bounding boxes sit inside the body box inset by 1.5. For
  dot, oval, glint and ring eyes, `spacing ≥ 2 × eyeRadius + 1`. Each accessory's box (from
  `accessoryBox`, the same function the renderer uses) is inside `KIT_MARGIN`.
- `avatar.shape` equals `hitShapeOf(body.kind)`: squircle → `squircle`, square → `square`, every
  other body → `circle`.
- The colours for outline, texture and accessory are refused on renderers other than `kit`.

Contrast (`skinContrastProblems`, extended) runs over every pose in both default modes:

- The body against the glass. If that fails, a `bold` outline whose role differs from the body's
  may carry the silhouette instead.
- Ink against the body. With a texture, ink is also checked against the texture composited over
  the body at its opacity (the texture is hidden in error).
- The accessory role against the glass, when there are accessories.
- Accent pairs and the error pairs (`danger` against the glass, `surface-1` against `danger`), as
  today.

### `params` → `kit` (`kitFromParams`, in contracts)

`params` skins decode and store exactly as now. The renderer draws only kits:
`renderer.kind === "params" ? kitFromParams(renderer.params) : renderer.kit`. The mapping
reproduces today's drawing:

| `params`    | `kit`                                                                                                                                                                                                 |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shape`     | `body: { kind: shape }`; defaults give circle r 18, squircle rx 11, square rx 4, today's `BLOB` path                                                                                                  |
| `eyes`      | `eyes: { kind: eyes }` (x 14/26, y 17, dot r 2.6, line 6×2, arc as today)                                                                                                                             |
| `mouth`     | `mouth: { kind: mouth }`                                                                                                                                                                              |
| `accessory` | `none` → `[]`, else `[{ kind: accessory }]`                                                                                                                                                           |
| `mark`      | `state` → `{ kind: "state" }`; `none` with eyes or mouth drawn → `{ kind: "ring" }` (today's glow ring); else `none`                                                                                  |
| —           | `brows` none, `outline` none, `texture` none, `colours.accessory` `fg-muted`, outline and texture roles = ink                                                                                         |
| expressions | `LEGACY_EXPRESSIONS`: hover `{ lookY: -1, eyeScale: 1.15 }` (eyeScale only for dot eyes); listening `{ lookY: 1.5, mouth: "o" }`; reply `{ mouth: "open" }`; error `{ eyes: "line", mouth: "frown" }` |
| motion      | `LEGACY_MOTION`: `blink: true`, gaze off; hover `[]`, listening `[]`, error `[]`; working `[mark glow 1]` (3.2 s, today's `companion-glow`); needs and reply `[stage pop 1]` (scale 1.12, 420 ms)     |

Accepted difference: under `calm`, today's 300 ms pop at scale 1.12 becomes 315 ms at 1.072,
because `calm` now lowers amplitude rather than only shortening.

The maker always saves `kit`. Describe it still returns `params` (`DescribedCompanionSkin` is
unchanged) and turns into a kit draft through `kitFromParams`.

---

## 2. Part library

All geometry is in `viewBox="0 0 40 40"` with `overflow: visible`. Body box: `H = 36 × scale`,
`W = min(38, H × aspect)`, centred at `C = (20, 20 + y)`. `top = C.y − H/2`,
`bottom = C.y + H/2`. Geometry is computed once per kit by pure functions in
`apps/web/src/companion/kit/geometry.ts`; nothing about the geometry animates. "—" means the field is
accepted and ignored for that kind.

### Body (`data-part=body`), painted in the `body` role, outlined in `outline`

| Kind       | Geometry                                                                                                        | `roundness` (0–1)                  | Default aspect |
| ---------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------- |
| `circle`   | `ellipse` rx W/2, ry H/2 (r 18 at defaults)                                                                     | —                                  | 1              |
| `squircle` | `rect` W×H, `rx = lerp(6, 14, r)`; 0.625 → rx 11                                                                | corner radius                      | 1              |
| `square`   | `rect` W×H, `rx = lerp(0, 8, r)`; 0.5 → rx 4                                                                    | corner radius                      | 1              |
| `blob`     | Cubic path; r 0.5 emits today's `BLOB` exactly, r → 1 lerps anchors toward a circle, r → 0 toward a lumpier set | lumpiness (inverse)                | 1              |
| `diamond`  | `rect` 27×27 (scaled), `rotate(45 C)`, `rx = lerp(2, 10, r)`; 0.625 → 7; aspect stretches into a kite           | corner radius                      | 1              |
| `pill`     | `rect` W×H, `rx = min(W, H)/2`                                                                                  | —                                  | 0.78 (28×36)   |
| `egg`      | Path: top half ellipse ry 0.58H with narrower rx 0.42W, bottom half ellipse ry 0.42H, rx W/2                    | how pointed the top is (0 pointed) | 0.86           |
| `hexagon`  | Pointy-top hexagon in W×H, corners rounded `lerp(0, 5, r)`                                                      | corner radius                      | 1              |

`tilt` rotates the body shape (and its outline and texture) about `C`; the face stays upright.
Outline: `thin` 1.2 or `bold` 2.4 units, stroked on the body path inset by half the width, so the
silhouette keeps its footprint. Ears use the same outline.

### Eyes (`data-part=eyes` › `gaze` › `blink`), painted in `ink`

The eyes sit at `E = (20 + x ∓ spacing/2, 17 + y)`. `s` = size. A positive `tilt` lifts the outer
ends; the two eyes are mirrored.

| Kind     | Geometry per eye                                                                                                                | Uses                       | Gaze clamp                              |
| -------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | --------------------------------------- |
| `dot`    | `circle r 2.6s`                                                                                                                 | size, spacing, x, y        | range                                   |
| `oval`   | `ellipse rx 2s ry 3.2s`                                                                                                         | + tilt                     | range                                   |
| `glint`  | `circle r 2.8s` + catchlight `circle r 0.9s` at (+0.9s, −0.9s) in `body`                                                        | size, spacing, x, y        | range                                   |
| `ring`   | Sclera `circle r 4.2s` in ink; pupil `circle r 4.2s × pupil` in `body`, inside `gaze`                                           | + pupil                    | `min(range, 4.2s(1 − pupil) − 0.3)`     |
| `line`   | `rect 6s × stroke`, rx stroke/2                                                                                                 | + stroke, tilt             | range                                   |
| `arc`    | `M−3s,1 q3s,−3.5s 6s,0` stroked (happy ^)                                                                                       | + stroke, tilt             | range                                   |
| `sleepy` | Half disc, flat on top: `M−2.8s,0 h5.6s a2.8s 2.8s 0 0 1 −5.6s 0Z`                                                              | + tilt                     | range                                   |
| `visor`  | One slit for both eyes: `rect` width `spacing + 10s`, height 6s, rx 3s; scanner `circle r 4.2s × pupil` in `body` inside `gaze` | + pupil, tilt (unmirrored) | x: range; y: `min(range, 3s − r − 0.1)` |

Only the pupil (ring), scanner (visor) or whole eye (other kinds) sits in `gaze`. Blink is
`scaleY` on `[data-part=blink]`, as today.

### Brows (`data-part=brows`, inside the eyes group, outside `gaze`), stroked in `ink`

Each brow sits over an eye at `(E.x, E.y − eyeHalfHeight − 2.5 + y)` and is `6 × size` long.

| Kind      | Geometry                                                                 |
| --------- | ------------------------------------------------------------------------ |
| `flat`    | `h6s`                                                                    |
| `arched`  | `q3s,−2 6s,0`                                                            |
| `angry`   | `h6s` rotated 18° with the inner end down (mirrored), plus `tilt`        |
| `worried` | `q3s,−1 6s,0` rotated −15° with the inner end up (mirrored), plus `tilt` |

### Mouth (`data-part=mouth`), in `ink`; centre `M = (20 + x, 26 + y)`, `w` = width, `c` = curve

At their defaults, today's paths are emitted verbatim:

| Kind    | Geometry (default ⇒ absolute)                    | Uses                   |
| ------- | ------------------------------------------------ | ---------------------- |
| `smile` | `M15 25 q5 4.5c 10 0` stroked                    | w, stroke, c, tilt     |
| `frown` | `M15 27.5 q5 −3.5c 10 0` stroked                 | w, stroke, c, tilt     |
| `flat`  | `M16 26 h8` stroked                              | w, stroke, tilt        |
| `open`  | `M15 24.5 q5 6.5 10 0Z` filled                   | w, tilt                |
| `grin`  | `M14 24 h12 q0 6 −6 6 q−6 0 −6 −6Z` filled       | w, tilt                |
| `cat`   | `M15 25 q2.5 2.5c 5 0 q2.5 2.5c 5 0` stroked (ω) | w, stroke, c, tilt     |
| `o`     | `circle cx20 cy26 r1.9` stroked                  | w (as r scale), stroke |
| `wavy`  | `M14 26 q1.5 −1.5c 3 0 t3 0 t3 0 t3 0` stroked   | w, stroke, c, tilt     |

### Accessories (`data-part=accessory`)

Each accessory anchors to the body: crown kinds to `T = (20, top)`, ear kinds to the body's
sides, around kinds to `C`. Then `x`, `y`, `scale` and `tilt` (about the pivot) apply.
`accessory` paints structure, `accent` paints highlights. The **layer** column says whether a part
is drawn behind or in front of the body.

| Kind         | Slot   | Layer                   | Geometry at scale 1 (relative to anchor)                                                                                                   | Pivot            | Extra               |
| ------------ | ------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- | ------------------- |
| `antenna`    | crown  | behind                  | Stem `M0 0 V−6` (accessory, stroke); knob `circle 0,−7.5 r2.4` (accent): today's at defaults                                               | T                | —                   |
| `leaf`       | crown  | behind                  | Today's stem and blade, translated to T                                                                                                    | T                | —                   |
| `ears`       | crown  | behind                  | Pair at T ± 9: `cat` triangle `M−5 10 L−3 −5 Q−1 −8 2 −5 L6 4Z`, `round` circle r 5, `bunny` capsule 5×14. Outer in **body**, inner in ink | each ear's base  | `style`             |
| `horns`      | crown  | behind                  | Pair at T ± 8: curved cone `M−2 2 Q−4 −5 0 −8 Q0 −3 3 2Z` (accessory), mirrored                                                            | each horn's base | —                   |
| `cap`        | crown  | front                   | Dome `M−11 3 A11 9 0 0 1 11 3Z` (accessory); brim `rect 0,1 15×3 rx1.5` (accent)                                                           | T                | —                   |
| `halo`       | crown  | behind                  | `ellipse 0,−5 rx 9 ry 2.5` stroked (accent)                                                                                                | (T.x, T.y − 5)   | —                   |
| `bow`        | trim   | front                   | At T + (9, 3): two triangles `M0 0 L−5 −3 L−5 3Z`, `M0 0 L5 −3 L5 3Z` (accent), knot `circle r1.4` (accessory)                             | knot             | —                   |
| `headphones` | ear    | band behind, cups front | Band `M5 19 A15 15 0 0 1 35 19` stroked (accessory); cups `rect 5×10 rx 2.2` at both sides (accent): today's at defaults                   | C                | —                   |
| `orbit`      | around | behind                  | Ring `circle C r 21.2` stroked (accessory); `count` satellites on it, r 2.1 then 1.5 then 1.2 (accent), spaced 180° / 120°                 | C                | `count` 0–3, `show` |
| `motes`      | around | front                   | `count` dots at radius 20.5 from C, from −90°, evenly spaced, r 2.1 down to 1.4 (accent)                                                   | C                | `count` 2–5, `show` |

`show: "working"` hides an around accessory (opacity 0) outside Working, except while a burst
plays. Paired kinds (ears, horns) animate each half about its own pivot, with rotation mirrored.

### State mark, texture

| Part    | Kinds and geometry                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mark    | `state`: Pebble's inner mark, as today, scaled by `size` (dot r 5 in ink; dot r 5.6 on hover; pill 12×6 while listening; accent square 10×10 rx 3 while working; amber in needs; accent in reply). `ring`: `circle C r 19.5×scale` stroked 1.4 in accent, drawn only while working. `none`. The needs badge (`circle 33,7 r4.5`, `status-needs-mark` with a `surface-1` stroke) is drawn whenever the mark isn't `state`; it is not configurable. |
| Texture | Clipped to the body path (`clipPath` id from `useId`), drawn under the face in the `texture` role at `opacity`. `dots`: a `pattern` grid every 5×scale units, r 0.8×scale. `stripes`: bands 1.4×scale wide every 4×scale units, rotated by `angle`. `gloss`: `ellipse` rx 9 ry 5 at (13, 10), rotated −30°, scaled. Hidden in error.                                                                                                              |

---

## 3. Motion preset library

`k = intensity × (lively 1 | calm 0.6)`. In the keyframes, `a(v) = v·k` is an amount
(px or deg), `s(v) = 1 + (v − 1)·k` is a scale and `o(v) = 1 − (1 − v)·k` is an opacity.
`m = −1` when `flip` is set, and is mirrored for the right half of a paired accessory. Gesture
time = `base × duration × (calm ? 0.75 : 1)`. Pivots are `C` (centre), `B` = `(20, bottom)` or
the part's own pivot (section 2).

**Gestures** play once and return to rest (`iterations: 1`, `fill: "none"`). **Settles** play once
to an end pose that holds while the pose lasts; in still mode the end pose is drawn without
motion. **Loops** run only in Working, in CSS.

| Preset    | Type    | Keyframes (offset: transform; opacity)                                                                                                                                                                            | Base   | Default easing | Pivot   | Targets                                | Poses       |
| --------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------------- | ------- | -------------------------------------- | ----------- |
| `none`    | —       | —                                                                                                                                                                                                                 | —      | —              | —       | all                                    | all         |
| `pop`     | gesture | 0 `scale(1)` · .45 `scale(s(1.12))` · 1 `scale(1)`                                                                                                                                                                | 420 ms | ease-out       | C / own | stage body eyes mouth accessory mark   | H L N R     |
| `squash`  | gesture | 0 `scale(1,1)` · .25 `translateY(a(1.5)) scale(s(1.13),s(.88))` · .55 `translateY(a(−2)) scale(s(.94),s(1.09))` · .8 `scale(s(1.03),s(.98))` · 1 rest                                                             | 520 ms | emphasized     | B       | stage body                             | H L N R E   |
| `wobble`  | gesture | 0 rest · .2 `translateY(a(−1.5)) rotate(m·a(−9))` · .45 `rotate(m·a(8))` · .7 `rotate(m·a(−4))` · .85 `rotate(m·a(2))` · 1 rest                                                                                   | 680 ms | anticipate     | C / own | stage body accessory                   | H N R E     |
| `hop`     | gesture | 0 rest · .18 `translateY(a(−4)) scale(s(.95),s(1.07))` · .36 `translateY(a(.5)) scale(s(1.08),s(.92))` · .58 `translateY(a(−2.5)) scale(s(.97),s(1.04))` · .78 `translateY(a(.2)) scale(s(1.03),s(.97))` · 1 rest | 760 ms | ease-out       | B       | stage                                  | H N R       |
| `shake`   | gesture | 0 rest · .2 `translateX(m·a(−2.5))` · .45 `translateX(m·a(2.5))` · .7 `translateX(m·a(−1.5))` · .88 `translateX(m·a(1))` · 1 rest                                                                                 | 440 ms | ease-in-out    | C       | stage eyes                             | N E         |
| `glitch`  | gesture | 0 rest, 1 · .16 `translate(m·a(−2.5),0) skewX(a(−6deg))`, o(.45) · .34 `translate(m·a(2.5),a(−1)) skewX(a(5deg))`, 1 · .52 `translate(m·a(−2),a(1))`, o(.55) · .72 `translate(m·a(1.5),0)`, o(.9) · 1 rest        | 480 ms | steps-2        | C       | stage body eyes mouth                  | E           |
| `flick`   | gesture | 0 rest · .3 `rotate(m·a(14))` · .65 `rotate(m·a(−4))` · 1 rest                                                                                                                                                    | 380 ms | ease-out       | own     | accessory eyes mouth                   | H L N R     |
| `burst`   | gesture | 0 `scale(.55)`, 0 · .4 `rotate(m·a(18)) scale(s(1.14))`, 1 · 1 `rotate(m·a(32)) scale(s(1.26))`, 0                                                                                                                | 560 ms | ease-out       | C       | accessory (around, show working), mark | N R         |
| `tilt`    | settle  | 0 rest · .6 `rotate(m·a(10))` · 1 `rotate(m·a(8))`                                                                                                                                                                | 340 ms | overshoot      | C / own | stage eyes mouth accessory             | H L W N R E |
| `perk`    | settle  | 0 rest · .6 `translateY(a(−1.6)) rotate(m·a(−16)) scale(s(1.07))` · 1 `translateY(a(−1.2)) rotate(m·a(−12)) scale(s(1.04))`                                                                                       | 320 ms | overshoot      | own     | stage eyes accessory                   | H L W N R   |
| `droop`   | settle  | 0 rest · 1 `translateY(a(1.5)) rotate(m·a(R))`, R = 28 for accessories, 6 otherwise                                                                                                                               | 300 ms | ease-out       | B / own | stage eyes mouth accessory             | E           |
| `morph`   | settle  | Outgoing shape: 0 `scale(1)`, 1 → 1 `rotate(a(18deg)) scale(.84)`, 0. Incoming `morphTo` shape: 0 `rotate(a(−18deg)) scale(.84)`, 0 → 1 `scale(1)`, 1                                                             | 320 ms | emphasized     | C       | body                                   | L W N R E   |
| `breathe` | loop    | 0, 1 `scale(1,1)` · .5 `scale(s(1.03),s(.97))`                                                                                                                                                                    | 2.4 s  | ease-in-out    | B       | stage body accessory mark              | W           |
| `sway`    | loop    | 0, 1 `rotate(m·a(−12))` · .5 `rotate(m·a(12))`                                                                                                                                                                    | 2.4 s  | ease-in-out    | own     | stage body accessory eyes              | W           |
| `glow`    | loop    | 0, 1 opacity 1 · .5 opacity o(.55)                                                                                                                                                                                | 3.2 s  | ease-in-out    | —       | eyes accessory mark                    | W           |
| `spin`    | loop    | 0 `rotate(0)` · 1 `rotate(m·360deg)`; period ÷ (0.5 + 0.5·intensity)                                                                                                                                              | 4.2 s  | linear         | own     | body accessory                         | W           |
| `orbit`   | loop    | 0 `rotate(0)` · 1 `rotate(m·360deg)` about C; period ÷ (0.5 + 0.5·intensity)                                                                                                                                      | 3.6 s  | linear         | C       | accessory (around)                     | W           |

Poses: H hover, L listening, W working, N needs, R reply, E error. Idle has none. Hover and
listening tracks play only while the state is idle, because a state outranks a signal. Their
expressions do apply over every state except error, as today.

How the numbers scale:

- Intensity scales amplitude only, through `a`, `s` and `o`. Spin and orbit can't shrink a full
  turn, so for them intensity sets the angular speed, between half and full.
- `duration` scales time only. The maker's slider minimum for a loop is `1600 / (base × calm factor)`,
  so the floor can't be crossed. Breathe and sway can go down to 0.67×, glow, spin and orbit to
  0.5×.
- Gestures range from 150 ms (`flick` at 0.5×, calm) to 1.52 s (`hop` at 2×).
- `steps-n` maps to `steps(n, end)`. `emphasized` is `cubic-bezier(0.22, 1, 0.36, 1)`,
  `overshoot` is `cubic-bezier(0.34, 1.56, 0.64, 1)` and `anticipate` is
  `cubic-bezier(0.36, 0.07, 0.19, 0.97)`.

---

## 4. Default motion map

`defaultTracks(kit, pose)` applies when a pose key is missing. The Maker writes these explicitly
into a new draft so a person sees and edits them. Default expressions
(`DEFAULT_EXPRESSIONS`): hover `{ lookY: −1, eyeScale: 1.1 }`, listening `{ lookY: 1.5, mouth: "o" }`,
reply `{ mouth: "open" }`, error `{ eyes: "line", mouth: "frown", brows: "worried" }`.

| Pose      | Tracks                                                                                                                                  | Blink |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| idle      | — (rest pose)                                                                                                                           | yes   |
| hover     | `stage pop .35`; plus `accessory flick .6` if there is a crown accessory                                                                | yes   |
| listening | `eyes perk .5`                                                                                                                          | yes   |
| working   | `body breathe .6`; `accessory orbit 1` if there's an around accessory, else `accessory sway .4`; `mark glow 1` if the mark isn't `none` | no    |
| needs     | `stage hop .8` (the needs badge's pop is fixed and always plays)                                                                        | yes   |
| reply     | `stage squash .7`                                                                                                                       | yes   |
| error     | `stage shake .8`; `accessory droop .8` if there's an accessory                                                                          | no    |

All tracks use `duration: 1` and the preset's default easing.

---

## 5. Presets

`GLASS` is today's `{ tint: "surface-3", alpha: 0.58, blur: 22, radius: 18 }`. Each kit is listed in
full, with defaults written out.

### Today's four, re-expressed (`kitFromParams` output)

They keep shipping as `params`, so ids, embedders and older builds don't change. A test asserts that
`kitFromParams(X.renderer.params)` equals the literal here.

```ts
const LEGACY_EXPRESSIONS_DOT = {
  hover: { lookY: -1, eyeScale: 1.15 }, listening: { lookY: 1.5, mouth: "o" },
  reply: { mouth: "open" }, error: { eyes: "line", mouth: "frown" },
};
const LEGACY_EXPRESSIONS = { ...LEGACY_EXPRESSIONS_DOT, hover: { lookY: -1 } };
const LEGACY_MOTION = {
  blink: true,
  states: {
    hover: [], listening: [], error: [],
    working: [{ target: "mark", preset: "glow", intensity: 1, duration: 1, easing: "ease-in-out" }],
    needs: [{ target: "stage", preset: "pop", intensity: 1, duration: 1, easing: "ease-out" }],
    reply: [{ target: "stage", preset: "pop", intensity: 1, duration: 1, easing: "ease-out" }],
  },
};
const EYES = (kind) => ({ kind, size: 1, spacing: 12, x: 0, y: 0, stroke: 1.8, tilt: 0 });
const MOUTH = (kind) => ({ kind, width: 1, x: 0, y: 0, stroke: 1.8, curve: 1, tilt: 0 });
const ACC = (kind) => ({ kind, scale: 1, x: 0, y: 0, tilt: 0, stroke: 1.6 });

// Pebble — intensity calm; colours { body: "fg", ink: "surface-1", accent: "accent", accessory: "fg-muted", outline: "surface-1", texture: "surface-1" }
{ body: { kind: "circle", scale: 1, aspect: 1, y: 0, tilt: 0, roundness: 0.5 },
  eyes: { kind: "none" }, brows: { kind: "none" }, mouth: { kind: "none" }, accessories: [],
  mark: { kind: "state", size: 1 }, outline: "none", texture: { kind: "none" },
  expressions: LEGACY_EXPRESSIONS, motion: LEGACY_MOTION }

// Gram — intensity lively; colours { body: "accent", ink: "on-accent", accent: "fg", accessory: "fg-muted", outline: "on-accent", texture: "on-accent" }
{ body: { kind: "circle", scale: 1, aspect: 1, y: 0, tilt: 0, roundness: 0.5 },
  eyes: EYES("dot"), brows: { kind: "none" }, mouth: MOUTH("smile"), accessories: [],
  mark: { kind: "ring", size: 1 }, outline: "none", texture: { kind: "none" },
  expressions: LEGACY_EXPRESSIONS_DOT, motion: LEGACY_MOTION }

// Sprout — intensity calm; colours { body: "fg", ink: "surface-1", accent: "accent", accessory: "fg-muted", outline: "surface-1", texture: "surface-1" }
{ body: { kind: "blob", scale: 1, aspect: 1, y: 0, tilt: 0, roundness: 0.5 },
  eyes: EYES("arc"), brows: { kind: "none" }, mouth: MOUTH("smile"), accessories: [ACC("leaf")],
  mark: { kind: "ring", size: 1 }, outline: "none", texture: { kind: "none" },
  expressions: LEGACY_EXPRESSIONS, motion: LEGACY_MOTION }

// Beacon — intensity lively; colours { body: "accent-text", ink: "surface-1", accent: "fg", accessory: "fg-muted", outline: "surface-1", texture: "surface-1" }
{ body: { kind: "squircle", scale: 1, aspect: 1, y: 0, tilt: 0, roundness: 0.625 },
  eyes: EYES("line"), brows: { kind: "none" }, mouth: MOUTH("flat"), accessories: [ACC("antenna")],
  mark: { kind: "ring", size: 1 }, outline: "none", texture: { kind: "none" },
  expressions: LEGACY_EXPRESSIONS, motion: LEGACY_MOTION }
```

### The five showcase avatars (`renderer.kind: "kit"`)

The contrast figures are those measured for [animated-avatars.md](animated-avatars.md). The new
`accessory` roles are `fg-muted` or `fg`, both well above 3:1 against the glass in both modes. A
track is written `T(target, preset, intensity, duration, easing, extra?)`.

```ts
// Orbit — curious dark orb; ring eyes track the pointer; the planetary ring turns while it works.
// avatar { shape: "circle", size: 40 }, intensity lively
// colours { body: "fg", ink: "surface-1", accent: "accent", accessory: "fg-muted", outline: "surface-1", texture: "surface-1" }
{ body: { kind: "circle", scale: 1, aspect: 1, y: 0, tilt: 0, roundness: 0.5 },
  eyes: { kind: "ring", size: 1, spacing: 13, x: 0, y: 0, stroke: 1.8, tilt: 0, pupil: 0.5 },
  brows: { kind: "none" },
  mouth: { kind: "smile", width: 0.9, x: 0, y: 0.5, stroke: 1.8, curve: 0.9, tilt: 0 },
  accessories: [{ kind: "orbit", scale: 1, x: 0, y: 0, tilt: -28, stroke: 1.3, count: 2, show: "always" }],
  mark: { kind: "none" }, outline: "none", texture: { kind: "none" },
  expressions: { hover: { lookY: -1, eyeScale: 1.08 }, listening: { lookY: 1.5, mouth: "o" },
                 reply: { mouth: "open" }, error: { eyes: "line", mouth: "frown" } },
  motion: { blink: true, gaze: { enabled: true, range: 1.8 }, states: {
    hover:     [T("stage", "pop", 0.4, 0.76, "emphasized")],
    listening: [T("accessory", "perk", 0.8, 0.88, "overshoot", { flip: true })],
    working:   [T("accessory", "orbit", 1, 1, "linear"), T("body", "breathe", 0.4, 1, "ease-in-out")],
    needs:     [T("stage", "wobble", 1, 1.06, "anticipate")],
    reply:     [T("stage", "squash", 1, 1, "emphasized")],
    error:     [T("stage", "glitch", 0.8, 0.83, "steps-2")] } } }

// Pip — expressive accent squircle with cat ears that perk, sway and droop.
// avatar { shape: "squircle", size: 40 }, intensity lively
// colours { body: "accent", ink: "on-accent", accent: "fg", accessory: "fg-muted", outline: "on-accent", texture: "on-accent" }
{ body: { kind: "squircle", scale: 0.97, aspect: 1, y: 0.5, tilt: 0, roundness: 0.625 },
  eyes: { kind: "dot", size: 1, spacing: 12, x: 0, y: 0, stroke: 1.8, tilt: 0 },
  brows: { kind: "none" },
  mouth: { kind: "smile", width: 1, x: 0, y: 0, stroke: 1.8, curve: 1, tilt: 0 },
  accessories: [{ kind: "ears", scale: 1, x: 0, y: 1, tilt: 0, stroke: 1.6, style: "cat" }],
  mark: { kind: "none" }, outline: "none", texture: { kind: "none" },
  expressions: { hover: { lookY: -1, eyeScale: 1.15 }, listening: { lookY: 1.5, mouth: "o" },
                 reply: { mouth: "open" }, error: { eyes: "line", mouth: "frown" } },
  motion: { blink: true, gaze: { enabled: true, range: 1.8 }, states: {
    hover:     [T("accessory", "flick", 1, 1, "ease-out"), T("stage", "pop", 0.25, 0.6, "ease-out")],
    listening: [T("accessory", "perk", 1, 1, "overshoot")],
    working:   [T("body", "breathe", 1, 1, "ease-in-out"), T("accessory", "sway", 0.33, 1, "ease-in-out")],
    needs:     [T("stage", "hop", 1, 1, "ease-out")],
    reply:     [T("stage", "squash", 1, 1.12, "emphasized")],
    error:     [T("accessory", "droop", 1, 1, "ease-out"), T("stage", "shake", 1, 1, "ease-in-out")] } } }

// Prism — calm geometric core that morphs per state, with a scanner visor and a halo.
// avatar { shape: "circle", size: 40 }, intensity calm
// colours { body: "accent-text", ink: "surface-1", accent: "fg", accessory: "fg-muted", outline: "surface-1", texture: "surface-1" }
{ body: { kind: "diamond", scale: 1, aspect: 1, y: 0.5, tilt: 0, roundness: 0.625 },
  eyes: { kind: "visor", size: 1, spacing: 12, x: 0, y: 1, stroke: 1.8, tilt: 0, pupil: 0.5 },
  brows: { kind: "none" }, mouth: { kind: "none" },
  accessories: [{ kind: "halo", scale: 1, x: 0, y: 0, tilt: 0, stroke: 1.8 }],
  mark: { kind: "none" }, outline: "none", texture: { kind: "none" },
  expressions: { hover: { eyeScale: 1.05 }, listening: { lookY: 1 }, error: { eyes: "line" } },
  motion: { blink: true, gaze: { enabled: true, range: 2 }, states: {
    hover:     [T("stage", "wobble", 0.5, 0.5, "ease-out")],
    listening: [T("eyes", "perk", 0.5, 0.82, "emphasized")],
    working:   [T("body", "morph", 1, 1, "emphasized", { morphTo: "circle" }),
                T("body", "breathe", 0.8, 0.88, "ease-in-out"), T("accessory", "glow", 1, 0.66, "ease-in-out")],
    needs:     [T("stage", "wobble", 0.8, 0.94, "anticipate")],
    reply:     [T("body", "morph", 1, 1, "emphasized", { morphTo: "squircle" }), T("stage", "pop", 0.6, 1.1, "emphasized")],
    error:     [T("body", "morph", 1, 1, "emphasized", { morphTo: "square" }), T("stage", "glitch", 0.8, 0.8, "steps-2")] } } }

// Spark — crisp slate bot with flat brows and a springy antenna that boings, scans and bends.
// avatar { shape: "square", size: 40 }, intensity lively
// colours { body: "fg-muted", ink: "surface-1", accent: "accent", accessory: "fg", outline: "surface-1", texture: "surface-1" }
{ body: { kind: "square", scale: 1, aspect: 1, y: 0, tilt: 0, roundness: 0.5 },
  eyes: { kind: "line", size: 1, spacing: 12, x: 0, y: 0.5, stroke: 2, tilt: 0 },
  brows: { kind: "flat", size: 0.8, y: 0, stroke: 1.6, tilt: 0 },
  mouth: { kind: "flat", width: 1, x: 0, y: 0, stroke: 1.8, curve: 1, tilt: 0 },
  accessories: [{ kind: "antenna", scale: 1, x: 0, y: 0, tilt: 0, stroke: 1.6 }],
  mark: { kind: "none" }, outline: "none", texture: { kind: "none" },
  expressions: { hover: { lookY: -1 }, listening: { lookY: 1.5, brows: "arched", mouth: "o" },
                 reply: { mouth: "open" }, error: { mouth: "frown", brows: "angry" } },
  motion: { blink: true, gaze: { enabled: true, range: 1.6 }, states: {
    hover:     [T("accessory", "flick", 1, 1.26, "ease-out")],
    listening: [T("accessory", "perk", 0.7, 1.06, "overshoot")],
    working:   [T("accessory", "sway", 1, 0.92, "ease-in-out"), T("body", "breathe", 0.3, 1, "ease-in-out")],
    needs:     [T("stage", "wobble", 0.7, 1.03, "ease-out"), T("accessory", "flick", 1, 1.84, "ease-out")],
    reply:     [T("stage", "squash", 1, 0.92, "emphasized"), T("accessory", "flick", 1, 1.26, "ease-out")],
    error:     [T("stage", "glitch", 1, 1.08, "steps-1"), T("accessory", "droop", 0.8, 1.07, "ease-out")] } } }

// Mochi — squishy blob dusted with dots; sleepy arcs; motes bloom while it works or replies.
// avatar { shape: "circle", size: 40 }, intensity lively
// colours { body: "fg", ink: "surface-3", accent: "accent-text", accessory: "fg-muted", outline: "surface-3", texture: "surface-3" }
{ body: { kind: "blob", scale: 1, aspect: 1.04, y: 0.5, tilt: 0, roundness: 0.4 },
  eyes: { kind: "arc", size: 1, spacing: 12, x: 0, y: 0.5, stroke: 1.8, tilt: 0 },
  brows: { kind: "none" },
  mouth: { kind: "smile", width: 0.8, x: 0, y: 0, stroke: 1.8, curve: 0.8, tilt: 0 },
  accessories: [{ kind: "motes", scale: 1, x: 0, y: 0, tilt: 0, stroke: 1.6, count: 3, show: "working" }],
  mark: { kind: "none" }, outline: "none",
  texture: { kind: "dots", opacity: 0.14, scale: 1.2, angle: -30 },
  expressions: { hover: { eyeScale: 1.05 }, listening: { lookY: 1.5, mouth: "o" },
                 reply: { mouth: "open" }, error: { eyes: "line", mouth: "frown" } },
  motion: { blink: true, gaze: { enabled: true, range: 1.5 }, states: {
    hover:     [T("stage", "squash", 0.55, 0.9, "ease-out")],
    listening: [T("stage", "squash", 0.5, 0.65, "overshoot")],
    working:   [T("body", "breathe", 1, 1.17, "ease-in-out"), T("accessory", "orbit", 1, 1.33, "linear")],
    needs:     [T("stage", "hop", 1, 1.08, "ease-out")],
    reply:     [T("stage", "squash", 1, 1.15, "emphasized"), T("accessory", "burst", 1, 1, "ease-out")],
    error:     [T("stage", "shake", 0.8, 1.05, "ease-in-out"), T("body", "squash", 0.5, 0.88, "ease-in-out")] } } }
```

Check figures: Orbit's working loops run 3.6 s and 2.4 s, Pip's 2.4 s, Prism's 2.64 s (calm,
2.4 × 0.88 × 1.25) and 2.64 s (glow, 3.2 × 0.66 × 1.25), Spark's 2.21 s and 2.4 s, Mochi's 2.81 s
and 4.79 s. All are at least 1.6 s. Prism uses 3 morph alternates, the cap. Mochi's burst is legal
because its motes are `show: "working"`.

---

## 6. The maker, in the studio and in Gram

One component, `KitMaker`, with two homes:

- **The companion studio** (`apps/web/studio`, `bun run studio`, never reachable from Gram) is the
  full maker over the whole set: add, copy, move and delete companions, edit each, then Save to
  Gram. The save checks the set the way Gram reads it (strict decode, unique ids, at most 24, 3:1
  contrast) and replaces `companion-presets.json` in one rename; nothing is written unless every
  skin passes. Unsaved work is kept in the browser. The save needs the `x-studio` header, and the
  server listens on loopback unless `GRAM_STUDIO_HOST` and `GRAM_STUDIO_ALLOWED_HOSTS` open it.
- **Gram's companion button** opens the same maker with `lite`: parts and colours only, one
  accessory, no mark, outline, depth or texture. "Customize this look…" starts from the look worn;
  Save and wear keeps it as the person's own, in the browser's storage.

The rest of this section describes the full maker. A look the person made is "Edit"-able from the
same button.

```text
┌ Maker ─────────────────────────────────────────────────────────────────────────────┐
│ Name [My companion      ]   Seed [K7Q2MZ] [⟳ Randomize]  🔒Parts 🔒Numbers 🔒Colours 🔒Motion │
│ ┌ Stage (64 px, live, pointer-tracked) ┐  Pose: (Idle)(Hover)(Listening)(Working)… [▶ Replay] │
│ │            ◉ ◉                        │  Size (40)(64)   Mode (Dark)(Light)             │
│ └──────────────────────────────────────┘  ⚠ Motion is Reduced in Settings: poses are still │
│ [Parts] [Colours] [Motion] [Finish]                                                        │
│ Body   ▢ ○ ◇ ⬭ ⬢ …  (36 px live thumbnails, radio group)                                   │
│        Scale ──●── 1.00   Aspect ──●── 1.00   Tilt ──●── 0°   Roundness ──●── 0.63  ↺     │
│ Eyes   …            Brows …        Mouth …                                                 │
│ Accessories  [crown: antenna ▾] [+ add]   (taken slots disabled with a reason)              │
│ Problems (live): "Eyes overlap: spacing 9 needs at least 11.4 for ring eyes at size 1.2."  │
│ [Save and use] [Save as copy] [Export .gramskin] [Cancel]                                  │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Stage.** The live avatar at 64 px or 40 px inside the companion glass, in the pose chosen from
  the 7 chips. "Replay" re-enters the pose so its one-shots play again. Editing a track replays it
  automatically. A Dark/Light toggle renders the stage in a `data-mode` scope, so both modes can
  be checked without changing the app's theme. The pointer drives gaze while it is over the maker.
  When Settings → Motion is Reduced or Off, a notice says so and the stage shows still poses; the
  maker never overrides it.
- **Part pickers.** One radio group per part, built from the schema's literals. Each option is a
  36 px thumbnail of _the current draft with only that part swapped_, drawn by `KitFace` at
  intensity `still` (no animation cost). The label is "Body: squircle"; arrow keys move through
  the options. Accessories: up to 2 rows, one per slot; kinds whose slot is taken are disabled
  with "Uses the crown slot, taken by Antenna".
- **Sliders.** Native `input type=range` with min, max and step from `KIT_BOUNDS`, a value
  readout, and a reset dot when the value isn't the default. Only fields the chosen kind uses are
  shown (pupil for ring and visor; count, style and show where they apply). On save, `normalizeKit`
  drops fields the kind ignores and rounds to the step.
- **Colours.** A matrix with rows Body, Ink, Accent, Accessory, Outline and Texture, against the 7
  role swatches. Each cell shows whether choosing it would pass contrast in both modes. A failing
  cell carries a ⚠ and a tooltip naming the pair and ratio, such as "Ink on body 2.1:1 in light".
  It stays selectable, but Save stays disabled while it is chosen. Needs (amber) and Error (red)
  are shown as fixed, disabled rows with "Can't be changed: amber and red mean one thing".
- **Motion.** A strip of 7 pose tabs. Idle reads "Still · blinks every 4–9 s" with a Blink toggle.
  Each other pose lists up to 4 track rows: target ▾, preset ▾ (filtered by the allow matrix for
  that pose and target; illegal options are absent, not disabled), Intensity 0–1, Duration ×
  (0.5–2, with the loop floor as the slider minimum), Easing ▾ (filtered), Flip, and Morph to ▾
  (morph only, thumbnails of the bodies). "Reset to default" rewrites the pose from section 4.
  Also here: Gaze (toggle, plus Range 0–2 with the clamped effective value shown, such as
  "1.8 → 1.6 for these eyes"), skin Intensity (Still, Calm, Lively), and Expressions per pose
  (eyes, brows and mouth swap pickers, Look Y, Eye scale).
- **Randomize.** It is seeded, deterministic and respects contrast. The seed is 6 Crockford
  base32 characters, editable, so typing a seed reproduces an avatar. Lock toggles keep sections
  as they are. It uses `mulberry32(hash(seed))` and:
  1. Parts: weighted picks (eyes `none` ×0.5, brows `none` ×2, mouth `none` ×1.5); 0, 1 or 2
     accessories (35/45/20%) in distinct slots.
  2. Numbers: a triangular distribution around each default over the middle 60% of its bounds.
  3. Colours: a uniform pick from the precomputed list of (body, ink, accent, accessory) role
     tuples that pass every contrast pair in both default modes (`defaultModes()`, so a seed gives
     the same avatar for everyone). Outline is none, thin or bold (70/15/15%); texture is none or
     one of the three (60/40%), with opacity at most 0.22.
  4. Motion: each non-idle pose gets 1 or 2 legal tracks, intensity uniform in 0.45–0.9, duration
     uniform in 0.8–1.25 clipped to the loop floor, and the preset's default easing.
  5. Candidates go through `kitProblems` and contrast. On failure the same generator draws again,
     up to 32 times. A test proves that 1,000 seeds all pass.

  Undo keeps the last 20 drafts (Ctrl+Z / Ctrl+Shift+Z inside the maker).

- **Finish.** Save and use (`save`, as today), Save as copy (new id via `skinIdOf` with a `-2`
  suffix when taken), Export .gramskin, and Copy JSON. Problems from
  `importSkinValue(draft)` are listed live, and Save stays disabled while there are any.
- **Export.** `zipSync({ "skin.json": strToU8(JSON.stringify(skin, null, 2)) })` with fflate,
  already a dependency, saved as `<id>.gramskin` through the same download path other exports use.
  The JSON has no assets and is about 3 KB.
- **Import.** The existing button and `importSkinFile` route. Kit skins go through decode,
  `kitProblems` and contrast. The preview shows all 7 poses, and "Checked" gains lines such as
  "Parts: 7, all known", "Motion: 11 tracks, loops 2.4–3.6 s" and "Contrast: passes in light and
  dark". Apply works as today.

---

## 7. Renderer architecture

The new files live in `apps/web/src/companion/kit/`. `geometry.ts` and `motion.ts` are pure,
React-free and unit-tested. `kit-face.tsx` renders. `use-gaze.ts` handles the pointer.
`randomize.ts` builds random kits. `ParamsFace` becomes
`<KitFace kit={kitFromParams(params)} … />`, so there is one renderer.

### Layer stack

Each animatable part has three nested groups, so the static parameters, the held pose and the
running motion never overwrite each other's `transform`.

```text
svg.companion-face[data-renderer=kit][data-state][data-hover][data-listening][data-intensity]
  style: --gaze-x, --gaze-y
  g[data-part=stage] > g[data-pose] > g[data-motion]
    g[data-layer=behind]   accessory halves drawn behind (antenna, leaf, ears, horns, halo, orbit, band)
      g[data-part=accessory][data-kind] > g[data-pose] > g[data-motion] > g[data-half=l|r]? > geometry
    g[data-part=body] > g[data-pose] > g[data-motion]
      g[data-morph=base|circle|…][data-active]   pre-drawn bodies (base plus at most 3)
        body path (fill body, stroke outline) · g[clip-path] texture
    g[data-part=mark] > g[data-pose] > g[data-motion] > state mark | working ring
    g[data-part=eyes] > g[data-pose] > g[data-motion]
      g[data-part=brows]   translate(gaze × 0.4)
      g[data-part=gaze]    translate(var(--gaze-x), var(--gaze-y))
        g[data-part=blink] eye geometry (pupil-only kinds keep the sclera outside gaze)
    g[data-part=mouth] > g[data-pose] > g[data-motion]   translate(gaze × 0.25)
    g[data-layer=front]    accessory halves drawn in front (cap, bow, cups, motes)
    circle[data-part=needs]   fixed badge, own one-shot pop
```

- Static part parameters (offset, scale, tilt) are SVG `transform` attributes on the geometry,
  computed in `geometry.ts`.
- All CSS-transformed groups use `transform-box: view-box`, with `transform-origin` set inline in
  viewBox px from the preset's pivot (C, B or the part's pivot).
- With two accessories, the `accessory` target animates every accessory group about its own pivot.
  Paired kinds animate their `data-half` groups, mirrored.

### The motion plan

```ts
type Pose = "idle" | "hover" | "listening" | "working" | "needs" | "reply" | "error";
interface MotionPlan {
  poses: Partial<Record<KitTarget, { transform: string; opacity?: number }>>; // settle end poses
  morph: KitBodyKind | undefined; // active body layer
  oneShots: {
    target: KitTarget;
    layer: "pose" | "motion";
    frames: Keyframe[];
    options: { duration: number; easing: string; iterations: 1; fill: "none" };
    origin: string;
  }[];
  loops: {
    target: KitTarget;
    name: "breathe" | "sway" | "glow" | "spin" | "orbit";
    period: number;
    easing: string;
    vars: Record<`--kit-${string}`, string>;
    origin: string;
  }[];
}
export const poseOf = (s: AvatarSignals): Pose =>
  s.state !== "idle" ? s.state : s.listening ? "listening" : s.hover ? "hover" : "idle";
export function planMotion(
  kit: CompanionKit,
  level: CompanionMotionIntensity,
  from: Pose,
  to: Pose,
): MotionPlan;
```

When `level === "still"`, the plan returns only `poses` and `morph`. `oneShots` and `loops` are
empty.

Unit tests cover these invariants:

- Loops appear only for `working`, with periods of at least 1600 ms.
- One-shots last at most 1520 ms.
- Every keyframe's keys are a subset of `{transform, opacity, offset, easing}`.
- `still` returns no motion.

### Applying it

1. **Declarative (React).** `poses` render as inline `transform`/`opacity` on `[data-pose]`
   groups; `morph` sets `data-active` on one body layer. Loops render as `data-loop="breathe"`
   plus `--kit-period`, `--kit-ease`, `--kit-sx`, `--kit-sy`, `--kit-rot` and `--kit-op` on
   `[data-motion]`. CSS in `companion.css` runs them:

   ```css
   [data-motion="full"]
     .companion-face[data-state="working"]:not([data-intensity="still"])
     [data-loop="breathe"] {
     animation: kit-breathe var(--kit-period) var(--kit-ease) infinite;
   }
   @keyframes kit-breathe {
     50% {
       transform: scale(var(--kit-sx), var(--kit-sy));
     }
   }
   /* kit-sway (rotate ±var(--kit-rot)), kit-glow (opacity var(--kit-op)), kit-spin / kit-orbit (rotate var(--kit-rot) = ±360deg) */
   ```

   Because the selector requires `data-state="working"`, a stale attribute can't loop in another
   state, and the Settings → Motion gate stays declarative. Loops sit on `[data-motion]` and
   morphs on `[data-morph]`, which are different elements, so a morph and a loop on the same body
   can't fight.

2. **Imperative (WAAPI, one-shots per pose entry).** `useExternalSync` keyed on `poseOf(signals)`
   cancels the previous pose's one-shots (animations whose `id` starts `kit-`), then for each
   one-shot calls `el.animate(frames, { …options, id: "kit-gesture" })`:
   - Gestures animate `[data-motion]`.
   - Settles animate `[data-pose]` from its previous transform through the preset's frames to the
     new inline end pose. Animations outrank transitions in the cascade, so nothing jumps when the
     animation ends.
   - Morph crossfades the outgoing and incoming `[data-morph]` layers with their two frame lists.
3. **Return to rest.** `[data-pose]` and `[data-morph]` have
   `transition: transform 200ms ease-out, opacity 200ms ease-out`, under the full-motion gate
   only. Leaving a pose eases back; in still mode it snaps.
4. **Blink.** `useRepeatingTimeout`, unchanged, scales `[data-part=blink]`. It is on when
   `motion.blink` holds, the level isn't still, the eyes are drawn and the pose isn't working or
   error. Tracks never target `blink`, so a blink and an `eyes` track compose.
5. **Needs badge.** `companion-badge-pop` (scale 0.2 → 1.22 → 1, 380 ms) plays on entering needs.
   It is fixed and not part of the kit.

### Pointer gaze (`use-gaze.ts`)

- **When it runs.** `motion.gaze.enabled`, the level isn't still, the eyes aren't `none` and the
  pose isn't error.
- **Listening.** It uses `useSubscription` and `listen` from `lib/effects.ts`: `pointermove` on
  `window`, plus `pointerleave` on `document` and `blur` on `window` to reset. A new
  `createFrameCoalescer(run)` in `lib/timers.ts` (to satisfy `gram/no-timer`) coalesces the
  updates to one per frame.
- **Each frame.** The vector from the svg's bounding-rect centre to the pointer is divided by
  120 px and clamped to the kind's limit (section 2's gaze column, never more than `range` ≤ 2
  units). The result is written as `--gaze-x` and `--gaze-y` in px.
- **Resets.** Leaving the window, blur, error or still clears both to `0px`. CSS also forces
  `[data-part=gaze]` to `transform: none` outside full motion.
- **Desktop companion.** The companion's own window only receives pointer events while the pointer
  is over it, so its eyes follow inside the window and rest otherwise. Nothing is read outside the
  window.

### Embedders and verification

- **Embedders.** The change adds a renderer kind and three optional colour keys and removes
  nothing, so no embedder needs to change. The maker's new `data-testid`s are additions
  (`companion-maker-part-<part>-<kind>`, `companion-maker-track-<pose>-<n>`,
  `companion-maker-randomize`, `companion-maker-export`). `docs/features.json` gains the `kit/`
  paths in the build change.
- **Tests worth having:**
  - Strict decode refuses an unknown field, an out-of-range number and a kind-only field on the
    wrong kind.
  - `kitFromParams` equals the four literals above.
  - The plan invariants above.
  - Contrast passes for all 9 built-ins in both modes.
  - Randomize is deterministic, and 1,000 seeds all pass.
  - The accessory margin and eye-overlap checks.
  - A v1 skin still upgrades.

  No tests on wording or on mirrored geometry constants.

- **Checks.** `bun run check:scaffold`, `bun run lint` (`gram/no-timer`, `gram/no-raw-effect`),
  focused web tests, then `bun run check`. Before calling it done, look at every pose at 40 and
  64 px, in light and dark, with Motion Full and Reduced.
