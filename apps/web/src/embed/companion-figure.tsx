import type { ReactElement } from "react";

import { CompanionFigure as Drawn } from "@/companion/companion-figure";
import { signalsOfPose } from "@/companion/companion-model";
import { BUILT_IN_SKINS, MOTE } from "@/companion/companion-skin";

/** The companions Gram ships, by id and name, in the order a picker shows them. */
export const COMPANION_FIGURES: readonly { readonly id: string; readonly name: string }[] =
  BUILT_IN_SKINS.map(({ id, name }) => ({ id, name }));

/** What a companion is doing, as its figure shows it. */
export type CompanionFigurePose =
  | "idle"
  | "hover"
  | "listening"
  | "working"
  | "needs"
  | "reply"
  | "error";

export interface CompanionFigureProps {
  /** One of `COMPANION_FIGURES`. Mote when left out, or when no figure has the id. */
  readonly figure?: string | undefined;
  /** What it is doing. "needs" is amber and "error" red in every figure; only "working" loops. */
  readonly pose?: CompanionFigurePose | undefined;
  readonly size?: number | undefined;
  /** Its name to a screen reader, where it stands alone. Decoration when left out. */
  readonly label?: string | undefined;
}

/**
 * One of Gram's companions, for an embedding app that has an assistant of its own. It draws the
 * faces Gram's own companion wears and follows Settings → Motion.
 */
export function CompanionFigure({
  figure,
  pose = "idle",
  size = 40,
  label,
}: CompanionFigureProps): ReactElement {
  const skin = BUILT_IN_SKINS.find((one) => one.id === figure) ?? MOTE;
  return (
    <span
      className="inline-grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
      {...(label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
    >
      <Drawn skin={skin} signals={signalsOfPose(pose)} size={size} />
    </span>
  );
}
