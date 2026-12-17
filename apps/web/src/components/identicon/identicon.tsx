import { useId, type CSSProperties } from "react";

import { cn } from "@/lib/utils";

import { Cheeks, Extra, Eyes, HUES, KINDS, Mouth } from "./companion-parts";
import {
  COVERS_EYES,
  PEBBLE_HUE_ANGLES,
  PEBBLES,
  PebbleEyes,
  PebbleSadMouth,
  PebbleShutEyes,
  PebbleWear,
} from "./pebble-parts";
import { COLOURS, DotEyes, MARKS } from "./professional-parts";
import {
  drawIdenticon,
  identiconInitials,
  type CompanionSpec,
  type IdenticonLook,
  type IdenticonSpec,
  type PebbleSpec,
  type ProfessionalSpec,
} from "./spec";

/** The professional set's tone: a coloured tile with a pale mark, or a pale tile with a deep one. */
export type IdenticonTone = "deep" | "soft";

/** When the icon turns and floats: never, while it or its row is hovered, or all the time. */
export type IdenticonMotion = "off" | "hover" | "always";

/**
 * What the entity is doing, shown by the face itself: it bobs while working, looks to a pulsing dot
 * when it needs someone, and slumps with crossed eyes when it failed.
 */
export type IdenticonState = "working" | "needs" | "failed";

export interface IdenticonProps {
  /** The entity's id: the icon is drawn from it when there is no `spec`. */
  seed: string;
  /** Its name, for the monogram and the label. */
  name: string;
  /** A spec someone picked (`parseIdenticonSpec`); left out, the one drawn from `seed`. */
  spec?: IdenticonSpec | undefined;
  /** Its size in px; the drawing is a 40 px box scaled to it. */
  size: number;
  look?: IdenticonLook;
  tone?: IdenticonTone;
  motion?: IdenticonMotion;
  state?: IdenticonState | undefined;
  /** Given, the icon is an image with this name; left out, it is decoration beside the name. */
  label?: string;
  className?: string;
  testId?: string;
}

declare module "react" {
  interface CSSProperties {
    "--d"?: string | undefined;
    "--h"?: number | undefined;
    "--h2"?: number | undefined;
    "--lift"?: number | undefined;
    "--grad"?: string | undefined;
    "--ph"?: number | undefined;
    "--pc"?: number | undefined;
    "--pl"?: number | undefined;
    "--sw"?: string | undefined;
    "--pitch"?: string | undefined;
  }
}

const safeId = (id: string) => `gi${id.replace(/[^a-zA-Z0-9_-]/gu, "")}`;

const phaseOf = (seed: string) => {
  let h = 0;
  for (const ch of seed) h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 997;
  return ((h * 1.73) % 5.5).toFixed(2);
};

function Pip({ state }: { state: IdenticonState | undefined }) {
  if (state !== "needs" && state !== "failed") return null;
  return <circle className="i-pip" data-pip={state} cx="35" cy="5" r="4.2" strokeWidth="2.4" />;
}

function Companion({
  c,
  id,
  state,
}: {
  c: CompanionSpec;
  id: string;
  state: IdenticonState | undefined;
}) {
  const k = KINDS[c.kind];
  const f = k.face;
  const look =
    state === "needs" ? "translate(.9 -.7)" : state === "working" ? "translate(0 -.6)" : undefined;
  const [sx, sy, srx, sry] = k.spec;
  return (
    <>
      <defs>
        <radialGradient id={`${id}-b`} cx=".36" cy=".3" r=".85" fx=".32" fy=".24">
          <stop offset="0" className="i-gl" />
          <stop offset=".55" className="i-gm" />
          <stop offset="1" className="i-gd" />
        </radialGradient>
        <filter id={`${id}-s`} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation=".7" />
        </filter>
        <filter id={`${id}-g`} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="1.1" />
        </filter>
      </defs>
      <g className="i-fit">
        <ellipse
          className="i-shade i-drop"
          cx="20"
          cy={Math.min(36.6, k.bottom + 1.4)}
          rx="8.6"
          ry="1.5"
          opacity=".32"
          filter={`url(#${id}-g)`}
        />
      </g>
      <g className="i-fit">
        <g className="i-float">
          <g className="i-body">
            <g className="i-under">
              {k.parts}
              <Extra kind={c.extra} of={k} />
            </g>
            {k.parts}
            <g className="i-spec">
              <ellipse
                className="i-glint"
                cx={sx}
                cy={sy}
                rx={srx}
                ry={sry}
                opacity=".5"
                transform={`rotate(-20 ${sx} ${sy})`}
                filter={`url(#${id}-s)`}
              />
            </g>
            <g className="i-feat">
              <Cheeks kind={c.cheeks} face={f} blur={`${id}-s`} />
              <g transform={look}>
                <g className="i-eyes">
                  <Eyes kind={state === "failed" ? "x" : c.eyes} face={f} />
                </g>
              </g>
              <Mouth kind={state === "failed" ? "sad" : c.mouth} face={f} />
            </g>
            <Extra kind={c.extra} of={k} />
          </g>
        </g>
      </g>
    </>
  );
}

function Pebble({ p, state }: { p: PebbleSpec; state: IdenticonState | undefined }) {
  const k = PEBBLES[p.shape];
  const f = k.face;
  const look =
    state === "needs" ? "translate(.8 -.8)" : state === "working" ? "translate(0 .6)" : undefined;
  const covered = COVERS_EYES.has(p.wear);
  return (
    <g className="i-float">
      <g className="i-body">
        <path d={k.d} className="i-pb" />
        <g className="i-feat">
          {covered ? null : state === "failed" ? (
            <>
              <PebbleShutEyes face={f} />
              <PebbleSadMouth face={f} />
            </>
          ) : (
            <g transform={look}>
              <g className="i-eyes">
                <PebbleEyes eyes={p.eyes} sizing={p.sizing} face={f} />
              </g>
            </g>
          )}
          <PebbleWear wear={p.wear} shape={k} />
        </g>
      </g>
    </g>
  );
}

function Professional({
  p,
  id,
  state,
  initials,
  small,
}: {
  p: ProfessionalSpec;
  id: string;
  state: IdenticonState | undefined;
  initials: string;
  small: boolean;
}) {
  const eyes = state === "failed" ? "x" : p.eyes;
  const look: readonly [number, number] =
    state === "needs" ? [1, -1] : state === "working" ? [0, -1] : [0, 0];
  const tile = (
    <>
      <rect x="4" y="4" width="32" height="32" rx="10" fill={`url(#${id}-t)`} />
      <rect
        className="i-rim"
        x="4.4"
        y="4.4"
        width="31.2"
        height="31.2"
        rx="9.6"
        fill="none"
        strokeWidth=".8"
      />
      <g className="i-spec">
        <ellipse
          cx="14"
          cy="9.4"
          rx="8"
          ry="2.6"
          className="i-glint"
          opacity=".16"
          filter={`url(#${id}-s)`}
        />
      </g>
    </>
  );
  let body;
  if (p.form === "orb")
    body = (
      <>
        <circle cx="20" cy="20.6" r="12.6" fill={`url(#${id}-o)`} />
        <g className="i-spec">
          <ellipse
            cx="14.8"
            cy="13.6"
            rx="4.4"
            ry="2"
            transform="rotate(-24 14.8 13.6)"
            className="i-glint"
            opacity=".5"
            filter={`url(#${id}-s)`}
          />
        </g>
        <DotEyes
          where="orb"
          kind={eyes}
          look={look}
          small={small}
          className="i-oe"
          glow={`${id}-s`}
        />
      </>
    );
  else if (p.form === "bot")
    body = (
      <>
        {tile}
        <rect x="8" y="12.8" width="24" height="13.6" rx="6.8" className="i-vis" />
        <DotEyes
          where="bot"
          kind={eyes}
          look={look}
          small={small}
          className="i-pe"
          glow={`${id}-s`}
        />
        <rect x="17.4" y="29" width="5.2" height="1.6" rx=".8" className="i-mk2" />
      </>
    );
  else if (p.form === "monogram")
    body = (
      <>
        {tile}
        <g className="i-feat">
          <g className="i-pulse">
            <text
              x="20"
              y={initials.length > 1 ? 24.4 : 25}
              className="i-mk i-mono"
              textAnchor="middle"
            >
              {initials}
            </text>
            <rect x="17" y="28.2" width="6" height="1.8" rx=".9" className="i-mk2" />
          </g>
        </g>
      </>
    );
  else
    body = (
      <>
        {tile}
        <g className="i-feat">
          <g className="i-pulse">{MARKS[p.mark]}</g>
        </g>
      </>
    );
  return (
    <>
      <defs>
        <linearGradient id={`${id}-t`} x1=".25" y1="0" x2=".6" y2="1">
          <stop offset="0" className="i-tt" />
          <stop offset="1" className="i-tb" />
        </linearGradient>
        <radialGradient id={`${id}-o`} cx=".36" cy=".3" r=".85" fx=".32" fy=".24">
          <stop offset="0" className="i-ol" />
          <stop offset=".55" className="i-om" />
          <stop offset="1" className="i-od" />
        </radialGradient>
        <filter id={`${id}-s`} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation=".8" />
        </filter>
        <filter id={`${id}-g`} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="1.1" />
        </filter>
      </defs>
      <ellipse
        className="i-pshade i-drop"
        cx="20"
        cy={p.form === "orb" ? 35.4 : 37}
        rx={p.form === "orb" ? 9.6 : 12}
        ry="1.6"
        filter={`url(#${id}-g)`}
      />
      <g className="i-float">{body}</g>
    </>
  );
}

/**
 * A generated icon for an entity: its companion or its professional icon (`look`), drawn from its
 * id unless someone picked one (`spec`). A spec with a pebble shows the pebble in place of the
 * companion. Lit from the top left in every style, painted from its
 * own hue in light and dark, and still when the person or the system asks for less motion.
 */
export function Identicon({
  seed,
  name,
  spec,
  size,
  look = "companion",
  tone = "deep",
  motion = "hover",
  state,
  label,
  className,
  testId,
}: IdenticonProps) {
  const id = safeId(useId());
  const drawn = spec ?? drawIdenticon(seed);
  const pro = look === "professional";
  const pebble = pro ? undefined : drawn.pebble;
  const phase = `${phaseOf(seed)}s`;
  let style: CSSProperties;
  if (pebble !== undefined) {
    style = { "--d": phase, "--h": PEBBLE_HUE_ANGLES[pebble.hue] };
  } else if (pro) {
    const [h, c, l] = COLOURS[drawn.professional.colour];
    style = { "--d": phase, "--ph": h, "--pc": c, "--pl": l };
  } else {
    const [h, lift] = HUES[drawn.companion.hue];
    style = {
      "--d": phase,
      "--h": h,
      "--lift": lift,
      "--h2": (h + 150) % 360,
      "--grad": `url(#${id}-b)`,
    };
  }
  return (
    <svg
      className={cn("gram-identicon", className)}
      data-set={pro ? "pro" : pebble !== undefined ? "pebble" : "companion"}
      data-style={pro || pebble !== undefined ? undefined : drawn.companion.style}
      data-form={pro ? drawn.professional.form : undefined}
      data-tone={pro ? tone : undefined}
      data-state={state}
      data-turn={motion}
      data-testid={testId}
      width={size}
      height={size}
      viewBox="0 0 40 40"
      style={style}
      {...(label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
    >
      {pebble !== undefined ? (
        <Pebble p={pebble} state={state} />
      ) : pro ? (
        <Professional
          p={drawn.professional}
          id={id}
          state={state}
          initials={identiconInitials(name)}
          small={size < 24}
        />
      ) : (
        <Companion c={drawn.companion} id={id} state={state} />
      )}
      <Pip state={state} />
    </svg>
  );
}
