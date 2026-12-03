import {
  kitFromParams,
  type CompanionAvatarParams,
  type CompanionMotionIntensity,
} from "@gram/contracts";
import { useMemo } from "react";

import type { AvatarSignals } from "./companion-model";
import type { TokenRole } from "./companion-skin";
import { KitFace } from "./kit/kit-face";

/** The roles a face paints with. Needs and error always use their own amber and red. */
export interface FaceRoles {
  readonly body: TokenRole;
  readonly ink: TokenRole;
  readonly accent: TokenRole;
}

/**
 * A tier 2 avatar from `params`: the kit drawn from `kitFromParams`, so Pebble, Gram, Sprout and
 * Beacon draw through the one kit renderer with their accessory in `fg-muted`.
 */
export function ParamsFace({
  params,
  roles,
  signals,
  size,
  intensity,
}: {
  params: CompanionAvatarParams;
  roles: FaceRoles;
  signals: AvatarSignals;
  size: number;
  intensity: CompanionMotionIntensity;
}) {
  const kit = useMemo(() => kitFromParams(params), [params]);
  return (
    <KitFace
      kit={kit}
      roles={{ ...roles, accessory: "fg-muted", outline: roles.ink, texture: roles.ink }}
      signals={signals}
      size={size}
      intensity={intensity}
    />
  );
}
