import {
  KIT_BOUNDS,
  kitAccessoryAnchor,
  kitAccessoryTransform,
  kitBodyBox,
  kitBodyPath,
  kitBrowY,
  kitEyeCentres,
  kitMouthCentre,
  kitPupilRadius,
  kitRound,
  type CompanionKit,
  type KitAccessory,
  type KitBody,
  type KitBodyKind,
  type KitBrows,
  type KitEyes,
  type KitMouth,
  type KitPoint,
  type KitTexture,
} from "@gram/contracts";
import type { ReactNode } from "react";

import type { AvatarState } from "../companion-model";

const D = KIT_BOUNDS;

/** The paint a kit's parts take, as CSS colours from token roles. */
export interface KitPaint {
  readonly body: string;
  readonly ink: string;
  readonly accent: string;
  readonly accessory: string;
  readonly outline: string;
  readonly texture: string;
}

const r = kitRound;

function Texture({ texture, id, paint }: { texture: KitTexture; id: string; paint: string }) {
  const s = texture.scale ?? D.texture.scale.default;
  const opacity = texture.opacity ?? D.texture.opacity.default;
  const angle = texture.angle ?? D.texture.angle.default;
  switch (texture.kind) {
    case "none":
      return null;
    case "dots":
      return (
        <g data-part="texture" opacity={opacity}>
          <pattern id={`${id}-p`} patternUnits="userSpaceOnUse" width={r(5 * s)} height={r(5 * s)}>
            <circle cx={r(2.5 * s)} cy={r(2.5 * s)} r={r(0.8 * s)} fill={paint} />
          </pattern>
          <rect x={-10} y={-10} width={60} height={60} fill={`url(#${id}-p)`} />
        </g>
      );
    case "stripes":
      return (
        <g data-part="texture" opacity={opacity}>
          <pattern
            id={`${id}-p`}
            patternUnits="userSpaceOnUse"
            width={r(4 * s)}
            height={r(4 * s)}
            patternTransform={`rotate(${angle})`}
          >
            <rect width={r(1.4 * s)} height={r(4 * s)} fill={paint} />
          </pattern>
          <rect x={-10} y={-10} width={60} height={60} fill={`url(#${id}-p)`} />
        </g>
      );
    case "gloss":
      return (
        <ellipse
          data-part="texture"
          opacity={opacity}
          cx={13}
          cy={10}
          rx={9}
          ry={5}
          transform={`rotate(-30 13 10) translate(13 10) scale(${s}) translate(-13 -10)`}
          fill={paint}
        />
      );
  }
}

/** One drawn body: its path, the texture clipped to it and the outline inset inside it. */
export function BodyLayer({
  kit,
  kind,
  id,
  paint,
  error,
  active,
}: {
  kit: CompanionKit;
  kind: KitBodyKind;
  id: string;
  paint: KitPaint;
  error: boolean;
  active: boolean;
}) {
  const d = kitBodyPath(kit.body, kind);
  const box = kitBodyBox(kit.body, kind);
  const tilt = kit.body.tilt ?? 0;
  const width = kit.outline === "bold" ? 2.4 : kit.outline === "thin" ? 1.2 : 0;
  const clip = `${id}-${kind}`;
  const depth = kit.depth === "deep" ? 1 : kit.depth === "soft" ? 0.6 : 0;
  return (
    <g
      data-morph={kind}
      data-active={active || undefined}
      transform={tilt === 0 ? undefined : `rotate(${tilt} ${r(box.cx)} ${r(box.cy)})`}
    >
      <clipPath id={clip}>
        <path d={d} />
      </clipPath>
      <path d={d} fill={paint.body} />
      {!error && kit.texture !== undefined && (
        <g clipPath={`url(#${clip})`}>
          <Texture texture={kit.texture} id={clip} paint={paint.texture} />
        </g>
      )}
      {depth > 0 && (
        <g data-part="depth" clipPath={`url(#${clip})`}>
          <radialGradient id={`${clip}-v`} cx="0.4" cy="0.35" r="0.75">
            <stop offset="0.55" stopColor={paint.ink} stopOpacity={0} />
            <stop offset="1" stopColor={paint.ink} stopOpacity={0.26 * depth} />
          </radialGradient>
          <rect x={-10} y={-10} width={60} height={60} fill={`url(#${clip}-v)`} />
          <ellipse
            cx={r(box.cx - box.w * 0.2)}
            cy={r(box.top + box.h * 0.2)}
            rx={r(box.w * 0.2)}
            ry={r(box.h * 0.1)}
            transform={`rotate(-30 ${r(box.cx - box.w * 0.2)} ${r(box.top + box.h * 0.2)})`}
            fill={paint.ink}
            opacity={0.22 * depth}
          />
          <path d={d} fill="none" stroke={paint.ink} strokeOpacity={0.3 * depth} strokeWidth={2} />
        </g>
      )}
      {width > 0 && (
        <path
          data-part="outline"
          d={d}
          fill="none"
          stroke={paint.outline}
          strokeWidth={width * 2}
          clipPath={`url(#${clip})`}
        />
      )}
    </g>
  );
}

function glint(eyes: KitEyes, at: KitPoint, on: boolean, fill: string): ReactNode {
  if (!on) return null;
  const s = eyes.size ?? D.eyes.size.default;
  const big = eyes.kind === "ring" ? kitPupilRadius(eyes) : eyes.kind === "oval" ? 2 * s : 2.6 * s;
  return (
    <circle
      data-part="glint"
      cx={r(at.x + big * 0.35)}
      cy={r(at.y - big * 0.4)}
      r={r(Math.max(0.5, big * 0.3))}
      fill={fill}
    />
  );
}

function eyeShape(eyes: KitEyes, at: KitPoint, side: 1 | -1, paint: KitPaint): ReactNode {
  const s = eyes.size ?? D.eyes.size.default;
  const stroke = eyes.stroke ?? D.eyes.stroke.default;
  const tilt = (eyes.tilt ?? 0) * -side;
  const place = `translate(${r(at.x)} ${r(at.y)})${tilt === 0 ? "" : ` rotate(${tilt})`}`;
  switch (eyes.kind) {
    case "none":
    case "visor":
      return null;
    case "dot":
      return <circle cx={r(at.x)} cy={r(at.y)} r={r(2.6 * s)} fill={paint.ink} />;
    case "oval":
      return <ellipse transform={place} rx={r(2 * s)} ry={r(3.2 * s)} fill={paint.ink} />;
    case "glint":
      return (
        <g transform={place}>
          <circle r={r(2.8 * s)} fill={paint.ink} />
          <circle cx={r(0.9 * s)} cy={r(-0.9 * s)} r={r(0.9 * s)} fill={paint.body} />
        </g>
      );
    case "ring":
      return <circle cx={r(at.x)} cy={r(at.y)} r={r(kitPupilRadius(eyes))} fill={paint.body} />;
    case "line":
      return (
        <rect
          transform={place}
          x={r(-3 * s)}
          y={r(-stroke / 2)}
          width={r(6 * s)}
          height={stroke}
          rx={r(stroke / 2)}
          fill={paint.ink}
        />
      );
    case "arc":
      return (
        <path
          transform={place}
          d={`M${r(-3 * s)} 1q${r(3 * s)} ${r(-3.5 * s)} ${r(6 * s)} 0`}
          stroke={paint.ink}
          strokeWidth={stroke}
          strokeLinecap="round"
          fill="none"
        />
      );
    case "sleepy":
      return (
        <path
          transform={place}
          d={`M${r(-2.8 * s)} 0h${r(5.6 * s)}a${r(2.8 * s)} ${r(2.8 * s)} 0 0 1 ${r(-5.6 * s)} 0Z`}
          fill={paint.ink}
        />
      );
  }
}

/**
 * The eyes in their layers: the brows outside the gaze, the blink around both, and the gaze around
 * the whole eye, or only the pupil or scanner for ring and visor eyes.
 */
export function EyesLayer({
  eyes: drawn,
  brows,
  paint,
  depth,
  dilate,
}: {
  eyes: KitEyes;
  brows: KitBrows | undefined;
  paint: KitPaint;
  depth: boolean;
  dilate: boolean;
}) {
  if (drawn.kind === "none") return null;
  const eyes =
    dilate && (drawn.kind === "ring" || drawn.kind === "visor")
      ? { ...drawn, pupil: Math.min(0.7, (drawn.pupil ?? 0.5) * 1.25) }
      : drawn;
  const [l, rr] = kitEyeCentres(eyes);
  const s = eyes.size ?? D.eyes.size.default;
  const mid = { x: (l.x + rr.x) / 2, y: l.y };
  const tilt = eyes.tilt ?? 0;
  let sclera: ReactNode = null;
  let moving: ReactNode;
  if (eyes.kind === "visor") {
    const w = (eyes.spacing ?? D.eyes.spacing.default) + 10 * s;
    const place = `translate(${r(mid.x)} ${r(mid.y)})${tilt === 0 ? "" : ` rotate(${tilt})`}`;
    sclera = (
      <rect
        transform={place}
        x={r(-w / 2)}
        y={r(-3 * s)}
        width={r(w)}
        height={r(6 * s)}
        rx={r(3 * s)}
        fill={paint.ink}
      />
    );
    moving = <circle cx={r(mid.x)} cy={r(mid.y)} r={r(kitPupilRadius(eyes))} fill={paint.body} />;
  } else if (eyes.kind === "ring") {
    sclera = (
      <>
        <circle cx={r(l.x)} cy={r(l.y)} r={r(4.2 * s)} fill={paint.ink} />
        <circle cx={r(rr.x)} cy={r(rr.y)} r={r(4.2 * s)} fill={paint.ink} />
      </>
    );
    moving = (
      <>
        {eyeShape(eyes, l, -1, paint)}
        {eyeShape(eyes, rr, 1, paint)}
        {glint(eyes, l, depth, paint.ink)}
        {glint(eyes, rr, depth, paint.ink)}
      </>
    );
  } else {
    const shiny = depth && (eyes.kind === "dot" || eyes.kind === "oval");
    moving = (
      <>
        {eyeShape(eyes, l, -1, paint)}
        {eyeShape(eyes, rr, 1, paint)}
        {glint(eyes, l, shiny, paint.body)}
        {glint(eyes, rr, shiny, paint.body)}
      </>
    );
  }
  return (
    <>
      <Brows eyes={eyes} brows={brows} ink={paint.ink} />
      <g data-part="blink">
        {sclera}
        <g data-part="gaze">{moving}</g>
      </g>
    </>
  );
}

function Brows({ eyes, brows, ink }: { eyes: KitEyes; brows: KitBrows | undefined; ink: string }) {
  if (brows === undefined || brows.kind === "none") return null;
  const [l, rr] = kitEyeCentres(eyes);
  const y = kitBrowY(eyes, brows);
  const s = brows.size ?? D.brows.size.default;
  const tilt = brows.tilt ?? 0;
  const turn = brows.kind === "angry" ? 18 : brows.kind === "worried" ? -15 : 0;
  const d =
    brows.kind === "arched"
      ? `M${r(-3 * s)} 0q${r(3 * s)} -2 ${r(6 * s)} 0`
      : brows.kind === "worried"
        ? `M${r(-3 * s)} 0q${r(3 * s)} -1 ${r(6 * s)} 0`
        : `M${r(-3 * s)} 0h${r(6 * s)}`;
  const one = (x: number, side: 1 | -1) => (
    <path
      key={side}
      transform={`translate(${r(x)} ${r(y)}) rotate(${(turn - tilt) * -side})`}
      d={d}
      stroke={ink}
      strokeWidth={brows.stroke ?? D.brows.stroke.default}
      strokeLinecap="round"
      fill="none"
    />
  );
  return (
    <g data-part="brows">
      {one(l.x, -1)}
      {one(rr.x, 1)}
    </g>
  );
}

/** The mouth, drawn about its centre. */
export function MouthShape({ mouth, ink }: { mouth: KitMouth; ink: string }) {
  if (mouth.kind === "none") return null;
  const c = kitMouthCentre(mouth);
  const w = mouth.width ?? D.mouth.width.default;
  const k = mouth.curve ?? D.mouth.curve.default;
  const tilt = mouth.tilt ?? 0;
  const transform = tilt === 0 ? undefined : `rotate(${tilt} ${r(c.x)} ${r(c.y)})`;
  const line = {
    stroke: ink,
    strokeWidth: mouth.stroke ?? D.mouth.stroke.default,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    fill: "none",
    transform,
  };
  const x = (dx: number) => r(c.x + dx * w);
  switch (mouth.kind) {
    case "smile":
      return (
        <path d={`M${x(-5)} ${r(c.y - 1)}q${r(5 * w)} ${r(4.5 * k)} ${r(10 * w)} 0`} {...line} />
      );
    case "frown":
      return (
        <path d={`M${x(-5)} ${r(c.y + 1.5)}q${r(5 * w)} ${r(-3.5 * k)} ${r(10 * w)} 0`} {...line} />
      );
    case "flat":
      return <path d={`M${x(-4)} ${r(c.y)}h${r(8 * w)}`} {...line} />;
    case "open":
      return (
        <path
          d={`M${x(-5)} ${r(c.y - 1.5)}q${r(5 * w)} 6.5 ${r(10 * w)} 0Z`}
          fill={ink}
          transform={transform}
        />
      );
    case "grin":
      return (
        <path
          d={`M${x(-6)} ${r(c.y - 2)}h${r(12 * w)}q0 6 ${r(-6 * w)} 6q${r(-6 * w)} 0 ${r(-6 * w)} -6Z`}
          fill={ink}
          transform={transform}
        />
      );
    case "cat":
      return (
        <path
          d={`M${x(-5)} ${r(c.y - 1)}q${r(2.5 * w)} ${r(2.5 * k)} ${r(5 * w)} 0q${r(2.5 * w)} ${r(2.5 * k)} ${r(5 * w)} 0`}
          {...line}
        />
      );
    case "o":
      return <circle cx={r(c.x)} cy={r(c.y)} r={r(1.9 * w)} {...line} transform={undefined} />;
    case "wavy":
      return (
        <path
          d={`M${x(-6)} ${r(c.y)}q${r(1.5 * w)} ${r(-1.5 * k)} ${r(3 * w)} 0t${r(3 * w)} 0t${r(3 * w)} 0t${r(3 * w)} 0`}
          {...line}
        />
      );
  }
}

/** The state mark: Pebble's inner mark, or a ring drawn only while working. */
export function MarkShape({
  kit,
  state,
  hover,
  listening,
  paint,
  needs,
}: {
  kit: CompanionKit;
  state: AvatarState;
  hover: boolean;
  listening: boolean;
  paint: KitPaint;
  needs: string;
}) {
  const box = kitBodyBox(kit.body);
  const s = kit.mark.size ?? D.mark.size.default;
  const at = (node: ReactNode) => (
    <g transform={`translate(${r(box.cx)} ${r(box.cy)}) scale(${s})`}>{node}</g>
  );
  if (kit.mark.kind === "none") return null;
  if (kit.mark.kind === "ring")
    return state === "working" ? (
      <circle
        cx={r(box.cx)}
        cy={r(box.cy)}
        r={r(19.5 * (kit.body.scale ?? 1))}
        fill="none"
        stroke={paint.accent}
        strokeWidth={1.4}
      />
    ) : null;
  if (kit.mark.kind === "cross") {
    const fill = state === "needs" ? needs : paint.ink;
    return at(
      <g stroke={fill} strokeWidth={3.5} strokeLinecap="round" fill="none">
        <g transform="rotate(32)">
          <path d="M0 -9V-2.5M0 2.5V9" />
        </g>
        <path d="M0 -9V9" transform="rotate(-32)" />
      </g>,
    );
  }
  if (state === "working")
    return at(<rect x={-5} y={-5} width={10} height={10} rx={3} fill={paint.accent} />);
  const fill = state === "needs" ? needs : state === "reply" ? paint.accent : paint.ink;
  if (listening && state === "idle")
    return at(<rect x={-6} y={-3} width={12} height={6} rx={3} fill={fill} />);
  return at(<circle r={hover ? 5.6 : 5} fill={fill} />);
}

const EAR_CAT = "M-5 10L-3 -5Q-1 -8 2 -5L6 4Z";
const HORN = "M-2 2Q-4 -5 0 -8Q0 -3 3 2Z";

/** One half of a paired accessory: where its base sits, relative to the anchor. */
export interface KitHalf {
  readonly side: 1 | -1;
  readonly base: KitPoint;
  readonly node: ReactNode;
}

/** An accessory's geometry: what sits behind the body, what sits in front, and paired halves. */
export interface KitAccessoryDrawing {
  readonly behind?: ReactNode;
  readonly front?: ReactNode;
  readonly halves?: readonly KitHalf[];
}

const satellites = [2.1, 1.5, 1.2];

/** How an accessory is drawn at scale 1 about its anchor (avatar-kit.md §2, Accessories). */
export function drawAccessory(accessory: KitAccessory, paint: KitPaint): KitAccessoryDrawing {
  const stroke = accessory.stroke ?? D.accessory.stroke.default;
  const line = {
    stroke: paint.accessory,
    strokeWidth: stroke,
    strokeLinecap: "round" as const,
    fill: "none",
  };
  switch (accessory.kind) {
    case "antenna":
      return {
        behind: (
          <>
            <path d="M0 0V-6" {...line} />
            <circle cy={-7.5} r={2.4} fill={paint.accent} />
          </>
        ),
      };
    case "leaf":
      return {
        behind: (
          <>
            <path d="M0 1C0 -2 1 -4 3 -5" {...line} strokeWidth={stroke * 0.875} />
            <path d="M2 -4C5 -9 12 -9 14 -6C11 -1 6 0 2 -4Z" fill={paint.accent} />
          </>
        ),
      };
    case "ears": {
      const style = accessory.style ?? "cat";
      const ear =
        style === "round" ? (
          <>
            <circle cy={-2} r={5} fill={paint.body} />
            <circle cy={-2} r={2.6} fill={paint.ink} />
          </>
        ) : style === "bunny" ? (
          <>
            <rect x={-2.5} y={-9} width={5} height={12} rx={2.5} fill={paint.body} />
            <rect x={-1.2} y={-7} width={2.4} height={7} rx={1.2} fill={paint.ink} />
          </>
        ) : (
          <>
            <path d={EAR_CAT} fill={paint.body} strokeLinejoin="round" />
            <path d={EAR_CAT} fill={paint.ink} transform="translate(0.4 1.6) scale(0.5)" />
          </>
        );
      return {
        halves: [
          { side: -1, base: { x: -9, y: 0 }, node: <g transform="scale(-1 1)">{ear}</g> },
          { side: 1, base: { x: 9, y: 0 }, node: ear },
        ],
      };
    }
    case "horns":
      return {
        halves: [
          {
            side: -1,
            base: { x: -8, y: 0 },
            node: <path d={HORN} fill={paint.accessory} transform="scale(-1 1)" />,
          },
          { side: 1, base: { x: 8, y: 0 }, node: <path d={HORN} fill={paint.accessory} /> },
        ],
      };
    case "cap":
      return {
        front: (
          <>
            <path d="M-11 3A11 9 0 0 1 11 3Z" fill={paint.accessory} />
            <rect y={1} width={15} height={3} rx={1.5} fill={paint.accent} />
          </>
        ),
      };
    case "halo":
      return { behind: <ellipse cy={-5} rx={9} ry={2.5} {...line} stroke={paint.accent} /> };
    case "bow":
      return {
        front: (
          <g transform="translate(9 3)">
            <path d="M0 0L-5 -3L-5 3Z" fill={paint.accent} />
            <path d="M0 0L5 -3L5 3Z" fill={paint.accent} />
            <circle r={1.4} fill={paint.accessory} />
          </g>
        ),
      };
    case "headphones":
      return {
        behind: <path d="M-15 -1A15 15 0 0 1 15 -1" {...line} strokeWidth={stroke * 1.5} />,
        front: (
          <>
            <rect x={-19.5} y={-5} width={5} height={10} rx={2.2} fill={paint.accent} />
            <rect x={14.5} y={-5} width={5} height={10} rx={2.2} fill={paint.accent} />
          </>
        ),
      };
    case "orbit": {
      const count = Math.min(3, accessory.count ?? 2);
      return {
        behind: (
          <>
            <circle r={21.2} {...line} />
            {satellites.slice(0, count).map((radius, i) => {
              const angle = (i * 2 * Math.PI) / Math.max(count, 1);
              return (
                <circle
                  key={radius}
                  cx={r(21.2 * Math.cos(angle))}
                  cy={r(21.2 * Math.sin(angle))}
                  r={radius}
                  fill={paint.accent}
                />
              );
            })}
          </>
        ),
      };
    }
    case "motes": {
      const count = Math.max(2, Math.min(5, accessory.count ?? 3));
      return {
        front: (
          <>
            {Array.from({ length: count }, (_, i) => {
              const angle = -Math.PI / 2 + (i * 2 * Math.PI) / count;
              const radius = 2.1 - (0.7 * i) / Math.max(count - 1, 1);
              return (
                <circle
                  key={i}
                  cx={r(20.5 * Math.cos(angle))}
                  cy={r(20.5 * Math.sin(angle))}
                  r={r(radius)}
                  fill={paint.accent}
                />
              );
            })}
          </>
        ),
      };
    }
  }
}

/** Where an accessory sits and what it turns about, in viewBox units. */
export const accessoryPlace = (accessory: KitAccessory, body: KitBody) => ({
  transform: kitAccessoryTransform(accessory, body),
  anchor: (() => {
    const a = kitAccessoryAnchor(accessory, body);
    return { x: a.x + (accessory.x ?? 0), y: a.y + (accessory.y ?? 0) };
  })(),
});
