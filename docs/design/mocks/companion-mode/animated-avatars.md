# Companion animated avatars: design

[Up: companion skins proposal](kit.md) · [Companion mode brief](brief.md)

> **Since superseded.** The avatars are kit presets in `companion-presets.json`, edited in the
> companion studio and picked from the companion button; Settings has no companion section. See
> [avatar-kit.md](avatar-kit.md) section 6. Section 4 below is the original plan.

Five new built-in `params` avatars (`orbit`, `pip`, `prism`, `spark`, `mochi`) that extend Gram's
SVG + CSS keyframes/WAAPI renderer with pointer-tracking eyes, squash-and-stretch replies,
orbiting/scanning working loops, attention bounces, glitch errors, reacting ears/antenna and
crossfade-morphing silhouettes.

## Motion and visual invariants

Every avatar below obeys all six rules:

1. **Theme token roles only.** Colours use `fg`, `fg-muted`, `surface-1`, `surface-3`, `accent`,
   `accent-text` and `on-accent`. `needs` always marks with `status-needs-mark`; `error` always
   paints body `danger` and ink `surface-1`. No hex, rgb or named colours.
2. **Only Working loops.** `idle` is a still pose plus the existing 4–9 s random WAAPI blink.
   `hover`, `listening`, `needs`, `reply` and `error` play one-shot animations only (`iterations: 1`,
   `260–820 ms`). Only `working` loops, calmly (`period >= 1.6 s`; all five here are `2.1–4.8 s`).
3. **Reduced/Off (`intensity: "still"`) holds everything still.** Every state/signal still swaps to
   its static pose (morphed shape, perked/drooped ears, crooked antenna, error eyes), with zero
   CSS animations, zero transitions, zero WAAPI calls and zero pointer tracking.
4. **Compositor properties only.** Animations touch only `transform` and `opacity` (no `d`,
   `filter`, `width`, `height`, `r` or `stroke-dashoffset`). Shape morphing crossfades and scales
   pre-drawn `<g>` layers.
5. **Readable at 40–64 px with >= 3:1 contrast.** Bold silhouettes in `viewBox="0 0 40 40"`
   (`overflow: visible`, accessory margin `<= 6` units). All five colour triples pass
   `skinContrastProblems` in both default dark and light modes (`>= 3.86:1` body vs glass,
   `>= 4.65:1` ink vs body, `>= 3.86:1` accent vs glass).
6. **Bounded pointer eye tracking.** Clamped circularly to `<= 2` SVG units (`1.5–1.8` by eye
   kind) via `--gaze-x` / `--gaze-y`, coalesced to `requestAnimationFrame`, active only while the
   pointer is over the window, reset on `pointerleave`/`blur`, and disabled when
   `intensity === "still"`.

## Roster overview

| id      | Name  | Shape      | Eyes    | Mouth   | Accessory | Motion       | Colours (`body` / `ink` / `accent`) | Intensity | Signature motion                             |
| ------- | ----- | ---------- | ------- | ------- | --------- | ------------ | ----------------------------------- | --------- | -------------------------------------------- |
| `orbit` | Orbit | `circle`   | `ring`  | `smile` | `orbit`   | `orbital`    | `fg` / `surface-1` / `accent`       | `lively`  | Ring-eye pupil tracking + planetary orbit    |
| `pip`   | Pip   | `squircle` | `dot`   | `smile` | `ears`    | `springy`    | `accent` / `on-accent` / `fg`       | `lively`  | Swivelling listening ears + double-hop needs |
| `prism` | Prism | `diamond`  | `visor` | `none`  | `halo`    | `morph`      | `accent-text` / `surface-1` / `fg`  | `calm`    | Pre-drawn shape morphing + scanner visor     |
| `spark` | Spark | `square`   | `line`  | `flat`  | `antenna` | `mechanical` | `fg-muted` / `surface-1` / `accent` | `lively`  | Boinging/scanning antenna + stepped glitch   |
| `mochi` | Mochi | `blob`     | `arc`   | `smile` | `motes`   | `jelly`      | `fg` / `surface-3` / `accent-text`  | `lively`  | Jelly squash-and-stretch + orbiting motes    |

---

## 1. Orbit (`orbit`)

- **id:** `orbit`
- **Name:** Orbit
- **Character:** A curious dark-body orb whose wide ring-eyes track the pointer and whose
  planetary ring spins calmly while it works.
- **Params:**
  `{ shape: "circle", eyes: "ring", mouth: "smile", accessory: "orbit", mark: "none", motion: "orbital" }`
- **Colours:** `{ body: "fg", ink: "surface-1", accent: "accent" }` (contrast: body/glass
  16.4 dark / 13.8 light; ink/body 18.1 / 12.3; pupils use `body` inside `ink` sclera)
- **Intensity:** `lively`

| State / Signal | Target part(s)           | Keyframe name & exact transform / opacity                                                                                                                                                         | Duration | Easing                                 | Iterations   | Still pose                        |
| -------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- | ------------ | --------------------------------- |
| `idle`         | `[data-part=eyes]`       | Existing WAAPI blink: `scaleY(1) → scaleY(0.1) → scaleY(1)`; `[data-part=gaze]` tracks pointer (`r <= 1.8` units)                                                                                 | `180 ms` | `ease-in-out`                          | 1 per 4–9 s  | Centred pupils, ring at `-28deg`  |
| `hover`        | `[data-part=stage]`      | `companion-tilt-in`: `0%: scale(1) rotate(0deg)`, `45%: translateY(-1.5px) scale(1.05) rotate(-5deg)`, `100%: translateY(-1px) scale(1.03) rotate(0deg)`                                          | `320 ms` | `cubic-bezier(0.22, 1, 0.36, 1)`       | `1` (`both`) | `translateY(-1px) scale(1.03)`    |
| `listening`    | `[data-part=accessory]`  | `companion-orbit-perk`: `0%: rotate(-28deg) scale(1)`, `55%: rotate(-14deg) scale(1.07)`, `100%: rotate(-18deg) scale(1.04)`; `[data-part=eyes]` shifts `y+1.5`                                   | `280 ms` | `cubic-bezier(0.34, 1.56, 0.64, 1)`    | `1` (`both`) | Ring at `-18deg`, eyes `y+1.5`    |
| `working`      | `[data-part=accessory]`  | `companion-orbit-spin`: `0%: rotate(-28deg)`, `100%: rotate(332deg)`                                                                                                                              | `3.6 s`  | `linear`                               | `infinite`   | Ring at `-28deg`, full opacity    |
| `working`      | `[data-part=satellites]` | `companion-glow`: `0%, 100%: opacity(1)`, `50%: opacity(0.55)`                                                                                                                                    | `2.4 s`  | `ease-in-out`                          | `infinite`   | Satellites `opacity: 1`           |
| `needs`        | `[data-part=stage]`      | `companion-needs-wobble`: `0%, 100%: rotate(0deg)`, `20%: rotate(-9deg) translateY(-1.5px)`, `45%: rotate(8deg)`, `70%: rotate(-4deg)`, `85%: rotate(2deg)`                                       | `720 ms` | `cubic-bezier(0.36, 0.07, 0.19, 0.97)` | `1`          | Static body + amber `needs` dot   |
| `needs`        | `[data-part=needs]`      | `companion-badge-pop`: `0%: scale(0.2) opacity(0)`, `65%: scale(1.22) opacity(1)`, `100%: scale(1) opacity(1)`                                                                                    | `380 ms` | `cubic-bezier(0.34, 1.56, 0.64, 1)`    | `1` (`both`) | Amber dot `scale(1) opacity(1)`   |
| `reply`        | `[data-part=stage]`      | `companion-reply-squash`: `0%: scale(1, 1)`, `25%: scale(1.13, 0.88) translateY(1.5px)`, `55%: scale(0.94, 1.09) translateY(-2px)`, `80%: scale(1.03, 0.98)`, `100%: scale(1, 1)`                 | `520 ms` | `cubic-bezier(0.22, 1, 0.36, 1)`       | `1`          | Open smile mouth                  |
| `error`        | `[data-part=stage]`      | `companion-error-glitch`: `0%, 100%: translate(0, 0) opacity(1)`, `20%: translate(-2px, 0) opacity(0.7)`, `45%: translate(2px, -0.5px) opacity(1)`, `70%: translate(-1.5px, 0.5px) opacity(0.75)` | `400 ms` | `steps(2, end)`                        | `1`          | `danger` body, `line` eyes, frown |

---

## 2. Pip (`pip`)

- **id:** `pip`
- **Name:** Pip
- **Character:** An expressive accent-coloured squircle with independent swivelling ears that perk
  to listen, droop on errors and spring into replies.
- **Params:**
  `{ shape: "squircle", eyes: "dot", mouth: "smile", accessory: "ears", mark: "none", motion: "springy" }`
- **Colours:** `{ body: "accent", ink: "on-accent", accent: "fg" }` (contrast: body/glass
  3.9 dark / 6.2 light; ink/body 4.7 / 6.1; ears fill `body` with inner triangles in `ink`)
- **Intensity:** `lively`

| State / Signal | Target part(s)                                   | Keyframe name & exact transform / opacity                                                                                                                                                                                                       | Duration | Easing                              | Iterations   | Still pose                                         |
| -------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- | ------------ | -------------------------------------------------- |
| `idle`         | `[data-part=eyes]`                               | Existing WAAPI blink (`scaleY`); `[data-part=gaze]` tracks pointer (`r <= 1.8` units)                                                                                                                                                           | `180 ms` | `ease-in-out`                       | 1 per 4–9 s  | Ears neutral (`0deg`)                              |
| `hover`        | `[data-part=ear-right]`                          | `companion-ear-flick` (when `idle`, not `listening`): `0%, 100%: rotate(0deg)`, `30%: rotate(14deg)`, `65%: rotate(-4deg)`                                                                                                                      | `380 ms` | `ease-out`                          | `1`          | Ears neutral; stage `translateY(-1px) scale(1.03)` |
| `hover`        | `[data-part=stage]`                              | `companion-lift-in`: `0%: translateY(0) scale(1)`, `100%: translateY(-1px) scale(1.03)`                                                                                                                                                         | `220 ms` | `ease-out`                          | `1` (`both`) | `translateY(-1px) scale(1.03)`                     |
| `listening`    | `[data-part=ear-left]`                           | `companion-ear-perk-l`: `0%: rotate(0deg) translateY(0)`, `60%: rotate(-16deg) translateY(-1.6px)`, `100%: rotate(-12deg) translateY(-1.2px)`                                                                                                   | `320 ms` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | `1` (`both`) | `translateY(-1.2px) rotate(-12deg)`                |
| `listening`    | `[data-part=ear-right]`                          | `companion-ear-perk-r`: `0%: rotate(0deg) translateY(0)`, `60%: rotate(16deg) translateY(-1.6px)`, `100%: rotate(12deg) translateY(-1.2px)`                                                                                                     | `320 ms` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | `1` (`both`) | `translateY(-1.2px) rotate(12deg)`                 |
| `working`      | `[data-part=body]`                               | `companion-work-breathe`: `0%, 100%: scale(1, 1)`, `50%: scale(1.03, 0.97)`                                                                                                                                                                     | `2.4 s`  | `ease-in-out`                       | `infinite`   | Static squircle + working glow ring                |
| `working`      | `[data-part=ear-left]` / `[data-part=ear-right]` | `companion-ear-sway-l` (`0%, 100%: rotate(-4deg)`, `50%: rotate(4deg)`) / `companion-ear-sway-r` (`0%, 100%: rotate(4deg)`, `50%: rotate(-4deg)`)                                                                                               | `2.4 s`  | `ease-in-out`                       | `infinite`   | Ears neutral (`0deg`)                              |
| `needs`        | `[data-part=stage]`                              | `companion-needs-bounce`: `0%, 100%: translateY(0) scale(1, 1)`, `18%: translateY(-4px) scale(0.95, 1.07)`, `36%: translateY(0.5px) scale(1.08, 0.92)`, `58%: translateY(-2.5px) scale(0.97, 1.04)`, `78%: translateY(0.2px) scale(1.03, 0.97)` | `760 ms` | `ease-out`                          | `1`          | Static body + amber `needs` dot                    |
| `needs`        | `[data-part=needs]`                              | `companion-badge-pop`: `0%: scale(0.2) opacity(0)`, `65%: scale(1.22) opacity(1)`, `100%: scale(1) opacity(1)`                                                                                                                                  | `380 ms` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | `1` (`both`) | Amber dot `scale(1) opacity(1)`                    |
| `reply`        | `[data-part=stage]`                              | `companion-reply-squash-big`: `0%: scale(1, 1)`, `22%: scale(1.16, 0.84) translateY(2px)`, `52%: scale(0.9, 1.14) translateY(-2.5px)`, `78%: scale(1.04, 0.97)`, `100%: scale(1, 1)`                                                            | `580 ms` | `cubic-bezier(0.22, 1, 0.36, 1)`    | `1`          | Open smile mouth                                   |
| `error`        | `[data-part=ear-left]` / `[data-part=ear-right]` | `companion-ear-droop-l` (`0%: rotate(0deg)`, `100%: rotate(-28deg) translateY(1.5px)`) / `companion-ear-droop-r` (`0%: rotate(0deg)`, `100%: rotate(28deg) translateY(1.5px)`)                                                                  | `300 ms` | `ease-out`                          | `1` (`both`) | Ears drooped `±28deg`, `danger` body, frown        |
| `error`        | `[data-part=stage]`                              | `companion-error-shake`: `0%, 100%: translateX(0)`, `20%: translateX(-2.5px)`, `45%: translateX(2.5px)`, `70%: translateX(-1.5px)`, `88%: translateX(1px)`                                                                                      | `440 ms` | `ease-in-out`                       | `1`          | Centred body                                       |

---

## 3. Prism (`prism`)

- **id:** `prism`
- **Name:** Prism
- **Character:** A calm geometric core that morphs between pre-drawn shapes across states, with a
  pointer-tracking scanner visor and segmented halo.
- **Params:**
  `{ shape: "diamond", eyes: "visor", mouth: "none", accessory: "halo", mark: "none", motion: "morph" }`
- **Colours:** `{ body: "accent-text", ink: "surface-1", accent: "fg" }` (contrast: body/glass
  5.6 dark / 6.2 light; ink/body 6.1 / 5.5; visor scanner dot uses `body` inside `ink` slit)
- **Intensity:** `calm`

Shape-morph mapping (rendered as four pre-drawn shapes inside `[data-part=body-morph]`; active
shape sits at `opacity: 1; transform: scale(1) rotate(0deg)`, inactive shapes sit at
`opacity: 0; transform: scale(0.84) rotate(18deg)`):

- `idle`, `hover`, `listening`, `needs` → `diamond`
- `working` → `circle`
- `reply` → `squircle`
- `error` → `square`

| State / Signal | Target part(s)                                 | Keyframe name & exact transform / opacity                                                                                                                                                                             | Duration | Easing                                 | Iterations   | Still pose                                   |
| -------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- | ------------ | -------------------------------------------- |
| `idle`         | `[data-part=eyes]`                             | Existing WAAPI blink (`scaleY`); `[data-part=gaze]` visor dot tracks pointer (`                                                                                                                                       | dx       | <= 2`, `                               | dy           | <= 0.8` units)                               | `180 ms` | `ease-in-out` | 1 per 4–9 s | `diamond` body, `halo` at `opacity: 0.35` |
| `hover`        | `[data-part=stage]`                            | `companion-facet-nudge`: `0%, 100%: rotate(0deg) scale(1)`, `45%: rotate(8deg) scale(1.04)`                                                                                                                           | `320 ms` | `ease-out`                             | `1`          | `diamond` body, `halo` at `opacity: 0.75`    |
| `listening`    | `[data-part=eyes]`                             | `companion-visor-focus`: `0%: scaleX(1)`, `60%: scaleX(1.16)`, `100%: scaleX(1.12)`                                                                                                                                   | `260 ms` | `cubic-bezier(0.22, 1, 0.36, 1)`       | `1` (`both`) | Visor `scaleX(1.12)`, `halo` `opacity: 0.75` |
| `working`      | `[data-part=body-morph]`                       | Crossfade transition (`opacity`, `transform`): `diamond` fades out (`scale(0.84) rotate(18deg) opacity(0)`), `circle` fades in (`scale(1) rotate(0deg) opacity(1)`)                                                   | `320 ms` | `cubic-bezier(0.22, 1, 0.36, 1)`       | `1` (`both`) | `circle` body                                |
| `working`      | `[data-part=accessory]`                        | `companion-halo-spin`: `0%: rotate(0deg) opacity(1)`, `100%: rotate(360deg) opacity(1)`                                                                                                                               | `4.2 s`  | `linear`                               | `infinite`   | `halo` at `opacity: 1`                       |
| `working`      | `[data-part=body]`                             | `companion-core-pulse`: `0%, 100%: scale(1) opacity(1)`, `50%: scale(0.96) opacity(0.84)`                                                                                                                             | `2.1 s`  | `ease-in-out`                          | `infinite`   | `circle` at `scale(1) opacity(1)`            |
| `needs`        | `[data-part=stage]`                            | `companion-needs-wobble`: `0%, 100%: rotate(0deg)`, `20%: rotate(-7deg) scale(1.05)`, `50%: rotate(6deg) scale(1.03)`, `78%: rotate(-3deg)`                                                                           | `640 ms` | `cubic-bezier(0.36, 0.07, 0.19, 0.97)` | `1`          | `diamond` body + amber `needs` dot           |
| `needs`        | `[data-part=needs]`                            | `companion-badge-pop`: `0%: scale(0.2) opacity(0)`, `65%: scale(1.2) opacity(1)`, `100%: scale(1) opacity(1)`                                                                                                         | `340 ms` | `cubic-bezier(0.34, 1.56, 0.64, 1)`    | `1` (`both`) | Amber dot `scale(1) opacity(1)`              |
| `reply`        | `[data-part=body-morph]` / `[data-part=stage]` | Crossfade to `squircle` (`320 ms`) + `companion-morph-reply`: `0%: scale(0.92)`, `55%: scale(1.07)`, `100%: scale(1)`                                                                                                 | `460 ms` | `cubic-bezier(0.22, 1, 0.36, 1)`       | `1`          | `squircle` body                              |
| `error`        | `[data-part=body-morph]` / `[data-part=stage]` | Crossfade to `square` + `companion-error-glitch`: `0%, 100%: translate(0, 0) opacity(1)`, `20%: translate(-2px, 0) opacity(0.55)`, `50%: translate(2px, 0) opacity(0.85)`, `75%: translate(-1px, 0.5px) opacity(0.6)` | `380 ms` | `steps(2, end)`                        | `1`          | `square` `danger` body, `line` eyes          |

---

## 4. Spark (`spark`)

- **id:** `spark`
- **Name:** Spark
- **Character:** A crisp slate-toned bot with a springy antenna that boings, pings when listening,
  scans while working and glitches crooked on error.
- **Params:**
  `{ shape: "square", eyes: "line", mouth: "flat", accessory: "antenna", mark: "none", motion: "mechanical" }`
- **Colours:** `{ body: "fg-muted", ink: "surface-1", accent: "accent" }` (contrast: body/glass
  9.8 dark / 7.2 light; ink/body 10.7 / 6.4)
- **Intensity:** `lively`

| State / Signal | Target part(s)          | Keyframe name & exact transform / opacity                                                                                                                                                                                                                                                                    | Duration | Easing                              | Iterations   | Still pose                           |
| -------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ----------------------------------- | ------------ | ------------------------------------ |
| `idle`         | `[data-part=eyes]`      | Existing WAAPI blink (`scaleY`); `[data-part=gaze]` tracks pointer (`r <= 1.6` units)                                                                                                                                                                                                                        | `180 ms` | `ease-in-out`                       | 1 per 4–9 s  | Upright antenna (`0deg`)             |
| `hover`        | `[data-part=accessory]` | `companion-antenna-boing` (when `idle`, not `listening`): `0%, 100%: rotate(0deg)`, `22%: rotate(14deg)`, `48%: rotate(-10deg)`, `74%: rotate(5deg)`                                                                                                                                                         | `480 ms` | `ease-out`                          | `1`          | Upright antenna                      |
| `listening`    | `[data-part=accessory]` | `companion-antenna-listen`: `0%: rotate(0deg) scaleY(1)`, `55%: rotate(-10deg) scaleY(1.22)`, `100%: rotate(-8deg) scaleY(1.16)`                                                                                                                                                                             | `340 ms` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | `1` (`both`) | Antenna `rotate(-8deg) scaleY(1.16)` |
| `listening`    | `[data-part=knob-ping]` | `companion-knob-ping`: `0%: scale(0.55) opacity(0.9)`, `100%: scale(1.7) opacity(0)`                                                                                                                                                                                                                         | `500 ms` | `ease-out`                          | `1` (`both`) | Hidden (`opacity: 0`)                |
| `working`      | `[data-part=accessory]` | `companion-antenna-scan`: `0%, 100%: rotate(-12deg)`, `50%: rotate(12deg)`                                                                                                                                                                                                                                   | `2.2 s`  | `ease-in-out`                       | `infinite`   | Upright antenna + working glow ring  |
| `working`      | `[data-part=knob]`      | `companion-glow`: `0%, 100%: opacity(1)`, `50%: opacity(0.55)`                                                                                                                                                                                                                                               | `2.2 s`  | `ease-in-out`                       | `infinite`   | Knob `opacity: 1`                    |
| `needs`        | `[data-part=stage]`     | `companion-needs-ding`: `0%, 100%: rotate(0deg)`, `20%: rotate(-6deg)`, `45%: rotate(6deg)`, `72%: rotate(-3deg)`                                                                                                                                                                                            | `700 ms` | `ease-out`                          | `1`          | Static body + amber `needs` dot      |
| `needs`        | `[data-part=accessory]` | `companion-antenna-whip`: `0%, 100%: rotate(0deg)`, `25%: rotate(20deg)`, `55%: rotate(-18deg)`, `80%: rotate(8deg)`                                                                                                                                                                                         | `700 ms` | `ease-out`                          | `1`          | Upright antenna                      |
| `needs`        | `[data-part=needs]`     | `companion-badge-pop`: `0%: scale(0.2) opacity(0)`, `65%: scale(1.22) opacity(1)`, `100%: scale(1) opacity(1)`                                                                                                                                                                                               | `380 ms` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | `1` (`both`) | Amber dot `scale(1) opacity(1)`      |
| `reply`        | `[data-part=stage]`     | `companion-reply-squash`: `0%: scale(1, 1)`, `25%: scale(1.13, 0.88) translateY(1.5px)`, `55%: scale(0.94, 1.09) translateY(-2px)`, `80%: scale(1.03, 0.98)`, `100%: scale(1, 1)`                                                                                                                            | `480 ms` | `cubic-bezier(0.22, 1, 0.36, 1)`    | `1`          | Open smile mouth                     |
| `reply`        | `[data-part=accessory]` | `companion-antenna-boing`: `0%, 100%: rotate(0deg)`, `22%: rotate(14deg)`, `48%: rotate(-10deg)`, `74%: rotate(5deg)`                                                                                                                                                                                        | `480 ms` | `ease-out`                          | `1`          | Upright antenna                      |
| `error`        | `[data-part=stage]`     | `companion-error-glitch-hard`: `0%, 100%: translate(0, 0) skewX(0deg) opacity(1)`, `16%: translate(-2.5px, 0) skewX(-6deg) opacity(0.45)`, `34%: translate(2.5px, -1px) skewX(5deg) opacity(1)`, `52%: translate(-2px, 1px) skewX(-4deg) opacity(0.55)`, `72%: translate(1.5px, 0) skewX(2deg) opacity(0.9)` | `520 ms` | `steps(1, end)`                     | `1`          | `danger` body, `line` eyes, frown    |
| `error`        | `[data-part=accessory]` | `companion-antenna-bent`: `0%: rotate(0deg)`, `45%: rotate(28deg)`, `100%: rotate(22deg)`                                                                                                                                                                                                                    | `320 ms` | `ease-out`                          | `1` (`both`) | Antenna bent `rotate(22deg)`         |

---

## 5. Mochi (`mochi`)

- **id:** `mochi`
- **Name:** Mochi
- **Character:** A squishy organic blob with sleepy arc eyes, soft jelly squash-and-stretch and
  three orbiting accent motes that bloom while it thinks or celebrates a reply.
- **Params:**
  `{ shape: "blob", eyes: "arc", mouth: "smile", accessory: "motes", mark: "none", motion: "jelly" }`
- **Colours:** `{ body: "fg", ink: "surface-3", accent: "accent-text" }` (contrast: body/glass
  16.4 dark / 13.8 light; ink/body 14.9 / 14.9; accent/glass 5.6 / 6.2)
- **Intensity:** `lively`

| State / Signal | Target part(s)          | Keyframe name & exact transform / opacity                                                                                                                                                                                                     | Duration | Easing                              | Iterations   | Still pose                              |
| -------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- | ------------ | --------------------------------------- |
| `idle`         | `[data-part=eyes]`      | Existing WAAPI blink (`scaleY`); `[data-part=gaze]` tracks pointer (`r <= 1.5` units)                                                                                                                                                         | `180 ms` | `ease-in-out`                       | 1 per 4–9 s  | Motes hidden (`opacity: 0`)             |
| `hover`        | `[data-part=stage]`     | `companion-jelly-wobble`: `0%, 100%: scale(1, 1)`, `28%: scale(1.07, 0.93)`, `58%: scale(0.95, 1.05)`, `82%: scale(1.02, 0.98)`                                                                                                               | `460 ms` | `ease-out`                          | `1`          | Neutral blob                            |
| `listening`    | `[data-part=stage]`     | `companion-jelly-listen`: `0%: scale(1, 1) translateY(0)`, `60%: scale(1.07, 0.94) translateY(1.4px)`, `100%: scale(1.05, 0.96) translateY(1px)`                                                                                              | `340 ms` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | `1` (`both`) | `translateY(1px) scale(1.05, 0.96)`     |
| `working`      | `[data-part=body]`      | `companion-jelly-breathe`: `0%, 100%: scale(1.04, 0.96) rotate(-2.5deg)`, `50%: scale(0.96, 1.04) rotate(2.5deg)`                                                                                                                             | `2.8 s`  | `ease-in-out`                       | `infinite`   | Neutral blob                            |
| `working`      | `[data-part=accessory]` | `companion-motes-orbit`: `0%: rotate(0deg) scale(1) opacity(0.9)`, `100%: rotate(360deg) scale(1) opacity(0.9)`                                                                                                                               | `4.8 s`  | `linear`                            | `infinite`   | Motes visible (`scale(1) opacity(0.9)`) |
| `needs`        | `[data-part=stage]`     | `companion-needs-bounce`: `0%, 100%: translateY(0) scale(1, 1)`, `18%: translateY(-4px) scale(0.94, 1.08)`, `38%: translateY(0.8px) scale(1.1, 0.9)`, `60%: translateY(-2.5px) scale(0.96, 1.05)`, `80%: translateY(0.3px) scale(1.04, 0.96)` | `820 ms` | `ease-out`                          | `1`          | Static blob + amber `needs` dot         |
| `needs`        | `[data-part=needs]`     | `companion-badge-pop`: `0%: scale(0.2) opacity(0)`, `65%: scale(1.22) opacity(1)`, `100%: scale(1) opacity(1)`                                                                                                                                | `380 ms` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | `1` (`both`) | Amber dot `scale(1) opacity(1)`         |
| `reply`        | `[data-part=stage]`     | `companion-reply-squash-big`: `0%: scale(1, 1)`, `22%: scale(1.16, 0.84) translateY(2px)`, `52%: scale(0.9, 1.14) translateY(-2.5px)`, `78%: scale(1.04, 0.97)`, `100%: scale(1, 1)`                                                          | `600 ms` | `cubic-bezier(0.22, 1, 0.36, 1)`    | `1`          | Open smile mouth                        |
| `reply`        | `[data-part=accessory]` | `companion-motes-burst`: `0%: scale(0.55) rotate(0deg) opacity(0)`, `40%: scale(1.14) rotate(18deg) opacity(1)`, `100%: scale(1.26) rotate(32deg) opacity(0)`                                                                                 | `560 ms` | `ease-out`                          | `1` (`both`) | Motes hidden (`opacity: 0`)             |
| `error`        | `[data-part=stage]`     | `companion-jelly-shudder`: `0%, 100%: translateX(0) scale(1, 1)`, `22%: translateX(-2px) scale(0.92, 1.08)`, `48%: translateX(2px) scale(1.06, 0.94)`, `74%: translateX(-1px) scale(0.97, 1.03)`                                              | `460 ms` | `ease-in-out`                       | `1`          | `danger` body, `line` eyes, frown       |

---

## Renderer and schema changes

### 1. `packages/contracts/src/companion-skin.ts`

Extend `CompanionAvatarParams` strictly backward-compatibly (`onExcessProperty: "error"` stays
intact; omitting `motion` still decodes and defaults to `"default"`):

- Add exported literal schema:
  ```ts
  export const CompanionAvatarMotion = Schema.Literals([
    "default",
    "orbital",
    "springy",
    "morph",
    "mechanical",
    "jelly",
  ]);
  export type CompanionAvatarMotion = typeof CompanionAvatarMotion.Type;
  ```
- Expand `CompanionAvatarParams` fields:
  - `shape`: add `"diamond"` (`["circle", "squircle", "square", "blob", "diamond"]`)
  - `eyes`: add `"ring"`, `"visor"` (`["dot", "line", "arc", "ring", "visor", "none"]`)
  - `accessory`: add `"orbit"`, `"ears"`, `"halo"`, `"motes"`
    (`["none", "antenna", "leaf", "headphones", "orbit", "ears", "halo", "motes"]`)
  - `motion`: `Schema.optionalKey(CompanionAvatarMotion)`

No changes to `CompanionState`, `CompanionColours`, `CompanionTokenRole` or `CompanionSkinV2`
top-level shape. `DescribedCompanionSkin` inherits the extended `CompanionAvatarParams`
automatically.

### 2. `apps/web/src/lib/timers.ts`

To obey `gram/no-timer` (no raw `requestAnimationFrame` in component code), add one small helper:

```ts
export function createFrameCoalescer(run: () => void): {
  readonly schedule: () => void;
  readonly cancel: () => void;
};
```

It stores a single pending `raf` handle, ignores redundant `schedule()` calls within the same frame,
and cancels cleanly on detach.

### 3. `apps/web/src/companion/avatar-face.tsx`

#### Six-layer transform hierarchy

Nest SVG groups so concurrent motions (blink + pointer tracking, working spin + hover lift, body
morph + reply squash) never overwrite each other's `transform`:

1. `<svg data-avatar-motion={motion} ...>` — holds CSS custom properties `--gaze-x`, `--gaze-y`.
2. `<g data-part="stage">` — whole-avatar one-shots (`hover`, `needs`, `reply`, `error`).
3. `<g data-part="accessory">` — accessory motion (`orbit`, `halo`, `motes`, `antenna`, or
   independent `<g data-part="ear-left">` / `<g data-part="ear-right">` for `ears`).
4. `<g data-part="body">` (or `<g data-part="body-morph">` when `motion === "morph"`) — body
   geometry + `working` breathe/pulse + shape crossfade layers.
5. `<g data-part="eyes">` → `<g data-part="gaze">` — WAAPI blink on `eyes`, bounded pointer
   translation on `gaze` (`translate(var(--gaze-x, 0px), var(--gaze-y, 0px))`).
6. `<circle data-part="needs">` — amber attention dot with one-shot `companion-badge-pop`.

#### New SVG geometry (`viewBox="0 0 40 40"`)

- **`Body` (`diamond`):** `<rect x={6.5} y={6.5} width={27} height={27} rx={7} transform="rotate(45 20 20)" fill={fill} />`.
- **Morph stack (`motion === "morph"`):** render all four shapes (`diamond`, `circle`, `squircle`,
  `square`) inside `<g data-part="body-morph">`, each wrapped in `<g data-morph-shape="..." data-active={active || undefined}>` so CSS crossfades `opacity` and `transform` between them with
  zero `d` animation.
- **`Eyes` (`ring` & `visor`):**
  - `ring` (when `state !== "error"`): sclera `<circle cx={x} cy={y} r={4.2} fill={ink} />` at
    `x = 13.5, 26.5`; pupils inside `<g data-part="gaze">` as `<circle cx={x} cy={y} r={2.1} fill={body} />` (max gaze `1.8` keeps pupils strictly inside sclera).
  - `visor` (when `state !== "error"`): slit `<rect x={9} y={y - 3} width={22} height={6} rx={3} fill={ink} />`; scanner dot inside `<g data-part="gaze">` as `<circle cx={20} cy={y} r={2.1} fill={body} />` (max gaze `|dx| <= 2, |dy| <= 0.8`).
  - `dot`, `line`, `arc`: wrap rendered eye primitives inside `<g data-part="gaze">` so the eye pair
    tracks the pointer as a unit (`r <= 1.8` / `1.6` / `1.5`).
  - In `error` state, all eye kinds draw `line` (existing behaviour) and reset gaze to `(0, 0)`.
- **`Accessory` additions & updates:**
  - `antenna`: add `data-part="accessory"`, `data-part="knob"` on knob, plus concentric
    `<circle data-part="knob-ping" cx={20} cy={-5.5} r={4.5} fill="none" stroke={accent} strokeWidth={1.4} />` (invisible except during `listening` one-shot).
  - `orbit`: `<g data-part="accessory" className="companion-face-orbit">` with subtle ring
    `<circle cx={20} cy={20} r={21.2} fill="none" stroke={accent} strokeWidth={1.3} opacity={0.45} />`
    and `<g data-part="satellites">` holding `<circle cx={41.2} cy={20} r={2.1} fill={accent} />`
    and `<circle cx={-1.2} cy={20} r={1.5} fill={accent} />`.
  - `ears`: `<g data-part="accessory" className="companion-face-ears">` with
    `<g data-part="ear-left">` (`M5 12 L7 -3 Q9 -6 12 -3 L16 6 Z` in `body`, inner
    `M7.8 9 L9 -0.5 L13.2 5.5 Z` in `ink`) and mirrored `<g data-part="ear-right">`.
  - `halo`: `<g data-part="accessory" className="companion-face-halo">` with three 45° arcs at
    `r=21.5`, `stroke={accent}`, `strokeWidth={1.8}`, `strokeLinecap="round"`, spaced at 120°.
  - `motes`: `<g data-part="accessory" className="companion-face-motes">` with three `<circle>`
    motes in `accent` at `(20, -1.5)` `r=2.1`, `(38.6, 30.8)` `r=1.7`, `(1.4, 30.8)` `r=1.5`.
- **Working glow ring suppression:** when `params.accessory` is `"orbit"`, `"halo"`, or `"motes"`,
  skip the default `r=19.5` `.companion-face-glow` circle so the accessory itself carries the
  working state cleanly without visual clutter at 40 px.

#### Pointer eye tracking hook (no raw `useEffect` / `requestAnimationFrame`)

- Active when `moving && motion !== "default" && params.eyes !== "none" && state !== "error"`.
- Implemented via `useSubscription` + `listen` (`apps/web/src/lib/effects.ts`) and
  `createFrameCoalescer` (`apps/web/src/lib/timers.ts`):
  - Listen to `window` `pointermove` (store latest `{ clientX, clientY }` in a ref and call
    `coalescer.schedule()`), `document` `pointerleave`, and `window` `blur`.
  - Inside the coalesced frame callback, compute vector from `root.current.getBoundingClientRect()`
    centre to pointer, divide by `120` px response radius, clamp magnitude to `maxOffset`
    (`<= 2` SVG units; for `visor`, clamp `|dx| <= 2` and `|dy| <= 0.8`), and set
    `--gaze-x` / `--gaze-y` in `px` on `root.current.style`.
  - On `pointerleave`, `blur`, or effect cleanup (`intensity === "still"` or `state === "error"`),
    cancel pending frame and clear `--gaze-x` / `--gaze-y` to `0px`.
- Gate the existing WAAPI `popsOn` animation in `ParamsFace` to `motion === "default"` so the four
  legacy built-ins stay unchanged while the five animated presets run their own CSS one-shots.

### 4. `apps/web/src/companion/companion-skin.ts` & `apps/web/src/settings/companion-section.tsx`

- Export `ORBIT`, `PIP`, `PRISM`, `SPARK`, `MOCHI` in `companion-skin.ts` and append them to
  `BUILT_IN_SKINS` after `[PEBBLE, GRAM_FACE, SPROUT, BEACON]` (`PEBBLE` remains default index 0).
- In `skinFromParams`, map `shape === "blob" || shape === "diamond"` to `avatar.shape: "circle"`.
- In `settings/companion-section.tsx`, add `"diamond"` to `SHAPES`, `"ring"` and `"visor"` to
  `EYES`, `"orbit"`, `"ears"`, `"halo"` and `"motes"` to `ACCESSORIES`, and a `Motion style`
  `Choices` row for `params.motion`.

### 5. `apps/web/src/styles/companion.css`

- **Transform origins (always set, independent of motion):**
  - `[data-part=stage]`, `[data-part=body]`, `[data-part=body-morph] > g`,
    `.companion-face-orbit`, `.companion-face-halo`, `.companion-face-motes`:
    `transform-origin: 20px 20px` (for `reply` squash-and-stretch on `springy`/`jelly`,
    `transform-origin: 20px 36px` so the squash plants on the base).
  - `[data-part=accessory]` when `antenna`: `transform-origin: 20px 2px`; `[data-part=knob-ping]`:
    `transform-origin: 20px -5.5px`.
  - `[data-part=ear-left]`: `transform-origin: 10px 7px`;
    `[data-part=ear-right]`: `transform-origin: 30px 7px`.
  - `[data-part=needs]`: `transform-origin: 33px 7px`.
- **Static poses (apply even when `still` or Reduced/Off):**
  - `[data-part=gaze]`: `transform: translate(var(--gaze-x, 0px), var(--gaze-y, 0px));` with
    explicit reset `.companion-face[data-intensity="still"] [data-part=gaze], :root:not([data-motion="full"]) .companion-face [data-part=gaze] { transform: none; }`.
  - `[data-part=body-morph] > g`: inactive `opacity: 0; transform: scale(0.84) rotate(18deg);`,
    `[data-active]` `opacity: 1; transform: scale(1) rotate(0deg);`.
  - `orbital` resting ring `-28deg`, `listening` `-18deg`; `springy` `listening` ears `±12deg`,
    `error` ears `±28deg`; `mechanical` `listening` antenna `-8deg scaleY(1.16)`, `error` antenna
    `22deg`; `morph` `halo` opacity (`0.35` idle, `0.75` hover/listening, `1` working) and
    `listening` visor `scaleX(1.12)`; `jelly` `listening` stage `translateY(1px) scale(1.05, 0.96)`
    and `motes` hidden outside `working`/`reply`.
- **Animated rules (strictly gated under `[data-motion="full"] .companion-face:not([data-intensity="still"])`):**
  - Short compositor-only return transitions (`transition: transform 200ms ease-out, opacity 200ms ease-out`)
    on `[data-part=body-morph] > g`, `[data-part=ear-left]`, `[data-part=ear-right]`,
    `[data-part=accessory]`, and `[data-part=eyes]`.
  - All `@keyframes` listed in the five tables above, touching only `transform` and `opacity`.
  - Guard accessory `hover` one-shots (`companion-ear-flick`, `companion-antenna-boing`) with
    `[data-state="idle"][data-hover]:not([data-listening])` so hover never fights `working`,
    `listening` or `error` accessory animations.

### 6. Implementation verification checklist

When implementing this design in a follow-up turn:

- `skin-import.test.ts` contrast test passes automatically for all 9 `BUILT_IN_SKINS`.
- Unit tests verify: `decodeCompanionSkin` accepts both legacy v2 skins (without `motion`) and all
  5 new skins; pointer gaze clamps within `<= 2` SVG units and resets on `still` / `error` /
  `pointerleave`; `bun run check:scaffold` and `bun run lint` pass (`gram/no-raw-effect`,
  `gram/no-timer`, `gram/no-comment`).
- Visually inspect all 5 avatars across all 7 `AVATAR_POSES` at 40 px and 64 px in both dark and
  light modes, and with Settings → Motion set to Reduced/Off.
