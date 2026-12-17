import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";

import {
  COVERS_EYES,
  PEBBLE_HUE_ANGLES,
  PEBBLES,
  PebbleEyes,
  PebbleSadMouth,
  PebbleShutEyes,
  PebbleWear,
} from "./pebble-parts";
import { drawIdenticon, type IdenticonSpec } from "./spec";

/** When the icon turns and floats: never, while it or its row is hovered, or all the time. */
export type IdenticonMotion = "off" | "hover" | "always";

/**
 * What the entity is doing, shown by the face itself: it reads left to right and bobs while
 * working, looks to a pulsing dot and blinks twice when it needs someone, and shuts its eyes and
 * frowns when it failed. Idle, it blinks and glances around.
 */
export type IdenticonState = "working" | "needs" | "failed";

export interface IdenticonProps {
  /** The entity's id: the icon is drawn from it when there is no `spec`. */
  seed: string;
  /** A spec someone picked (`parseIdenticonSpec`); left out, the one drawn from `seed`. */
  spec?: IdenticonSpec | undefined;
  /** Its size in px; the drawing is a 40 px box scaled to it. */
  size: number;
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
  }
}

const phaseOf = (seed: string) => {
  let h = 0;
  for (const ch of seed) h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 997;
  return ((h * 1.73) % 5.5).toFixed(2);
};

function Pip({ state }: { state: IdenticonState | undefined }) {
  if (state !== "needs" && state !== "failed") return null;
  return <circle className="i-pip" data-pip={state} cx="35" cy="5" r="4.2" strokeWidth="2.4" />;
}

/**
 * A generated icon for an entity: a flat pebble in its own colour with ink eyes, and something to
 * wear if someone picked it, drawn from its id unless someone picked one (`spec`). Lighter in dark
 * mode, and still when the person or the system asks for less motion.
 */
export function Identicon({
  seed,
  spec,
  size,
  motion = "hover",
  state,
  label,
  className,
  testId,
}: IdenticonProps) {
  const drawn = spec ?? drawIdenticon(seed);
  const k = PEBBLES[drawn.shape];
  const f = k.face;
  const style: CSSProperties = { "--d": `${phaseOf(seed)}s`, "--h": PEBBLE_HUE_ANGLES[drawn.hue] };
  return (
    <svg
      className={cn("gram-identicon", className)}
      data-state={state}
      data-turn={motion}
      data-testid={testId}
      width={size}
      height={size}
      viewBox="0 0 40 40"
      style={style}
      {...(label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
    >
      <g className="i-float">
        <g className="i-body">
          <path d={k.d} className="i-pb" />
          <g className="i-feat">
            {COVERS_EYES.has(drawn.wear) ? null : state === "failed" ? (
              <PebbleShutEyes face={f} />
            ) : (
              <g className="i-gaze">
                <g className="i-eyes">
                  <PebbleEyes eyes={drawn.eyes} sizing={drawn.sizing} face={f} />
                </g>
              </g>
            )}
            {state === "failed" ? <PebbleSadMouth face={f} /> : null}
            <PebbleWear wear={drawn.wear} shape={k} />
          </g>
        </g>
      </g>
      <Pip state={state} />
    </svg>
  );
}
