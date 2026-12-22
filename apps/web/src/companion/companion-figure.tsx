import type { CompanionMarkFace, CompanionMotionIntensity } from "@gram/contracts";
import { Component, lazy, Suspense, useCallback, useMemo, useState, type ReactNode } from "react";

import { useMotionLevel } from "@/motion/hooks";
import type { ResolvedMotion } from "@/theme/theme";

import { ParamsFace } from "./avatar-face";
import type { AvatarSignals } from "./companion-model";
import { useCompanion } from "./companion-store";
import {
  ASTRA,
  fallbackParams,
  kitRolesOf,
  motionOf,
  PEBBLE,
  rolesOf,
  type CompanionSkin,
} from "./companion-skin";
import { DotFace } from "./dot-face";
import { KitFace } from "./kit/kit-face";
import type { RiveFailure } from "./rive-driver";
import { riveSkinsOn } from "./skin-store";

const RiveFace = lazy(() => import("./rive-face"));

class Guard extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: unknown) {
    console.error("companion: the skin failed to draw", error);
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function Fallback({
  skin,
  signals,
  size,
  intensity,
}: {
  skin: CompanionSkin;
  signals: AvatarSignals;
  size: number;
  intensity: CompanionMotionIntensity;
}) {
  const own = skin.fallback !== undefined && skin.fallback !== "pebble";
  return (
    <ParamsFace
      params={fallbackParams(skin)}
      roles={rolesOf(own ? skin : PEBBLE)}
      signals={signals}
      size={size}
      intensity={intensity}
    />
  );
}

function MarkFace({
  face,
  signals,
  size,
}: {
  face: CompanionMarkFace;
  signals: AvatarSignals;
  size: number;
}) {
  return (
    <svg
      aria-hidden
      data-testid="companion-face"
      data-renderer="faces"
      data-state={signals.state}
      className="companion-face"
      data-intensity={face.motion === "glow" ? "calm" : "still"}
      width={size}
      height={size}
      viewBox="0 0 40 40"
    >
      <circle cx={20} cy={20} r={18} fill={`var(--${face.body})`} />
      {face.mark.shape === "dot" ? (
        <circle cx={20} cy={20} r={5} fill={`var(--${face.mark.fill})`} />
      ) : (
        <rect
          className={face.motion === "glow" ? "companion-face-glow" : undefined}
          x={15}
          y={15}
          width={10}
          height={10}
          rx={3}
          fill={`var(--${face.mark.fill})`}
        />
      )}
    </svg>
  );
}

function SvgFace({ svg, signals, size }: { svg: string; signals: AvatarSignals; size: number }) {
  const url = useMemo(() => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, [svg]);
  return (
    <img
      alt=""
      aria-hidden
      draggable={false}
      data-testid="companion-face"
      data-renderer="svg"
      data-state={signals.state}
      src={url}
      width={size}
      height={size}
    />
  );
}

/**
 * The companion drawn in `skin`: Gram's parameter renderer, its dot figure (Mote), a skin's own faces (SVGs as inert
 * `<img>`s from blob URLs, never inlined), or a Rive file where this build draws Rive. Whatever
 * can't draw (a Rive file that fails or keeps the GPU busy at rest, Lottie, a render error) draws
 * the skin's fallback, Pebble unless it names its own, so the companion is never blank.
 * `motion` stands in for Settings → Motion in previews.
 */
export function CompanionFigure({
  skin,
  signals,
  size = skin.avatar.size,
  motion,
}: {
  skin: CompanionSkin;
  signals: AvatarSignals;
  size?: number;
  motion?: ResolvedMotion;
}) {
  const level = useMotionLevel();
  const still = useCompanion((s) => !s.animations);
  const intensity = motionOf(motion ?? (still ? "off" : level), skin.motion.intensity);
  const [failed, setFailed] = useState<{ id: string; reason: RiveFailure } | undefined>(undefined);
  const onFail = useCallback(
    (reason: RiveFailure) => {
      console.warn(`companion: drawing ${skin.name} as its fallback (${reason})`);
      setFailed({ id: skin.id, reason });
    },
    [skin.id, skin.name],
  );
  const fallback = <Fallback skin={skin} signals={signals} size={size} intensity={intensity} />;
  const { renderer } = skin;
  const drawn = (() => {
    if (skin === ASTRA)
      return {
        kind: "astra",
        node: (
          <span
            aria-hidden
            data-testid="companion-face"
            data-renderer="astra"
            data-state={signals.state}
            data-intensity={intensity}
            className="companion-astra"
            style={{ width: size, height: size }}
          />
        ),
      };
    switch (renderer.kind) {
      case "params":
        return {
          kind: "params",
          node: (
            <ParamsFace
              params={renderer.params}
              roles={rolesOf(skin)}
              signals={signals}
              size={size}
              intensity={intensity}
            />
          ),
        };
      case "kit":
        return {
          kind: "kit",
          node: (
            <KitFace
              kit={renderer.kit}
              roles={kitRolesOf(skin)}
              signals={signals}
              size={size}
              intensity={intensity}
            />
          ),
        };
      case "dots":
        return {
          kind: "dots",
          node: (
            <DotFace roles={rolesOf(skin)} signals={signals} size={size} intensity={intensity} />
          ),
        };
      case "faces": {
        const face = renderer.faces[signals.state] ?? renderer.faces.idle;
        if ("body" in face)
          return { kind: "faces", node: <MarkFace face={face} signals={signals} size={size} /> };
        const asset = skin.assets?.[face.svg];
        return asset?.kind === "svg"
          ? { kind: "faces", node: <SvgFace svg={asset.svg} signals={signals} size={size} /> }
          : { kind: "fallback", node: fallback };
      }
      case "rive":
        return riveSkinsOn() && intensity !== "still" && failed?.id !== skin.id
          ? {
              kind: "rive",
              node: (
                <Suspense fallback={fallback}>
                  <RiveFace skin={skin} size={size} signals={signals} onFail={onFail} />
                </Suspense>
              ),
            }
          : { kind: "fallback", node: fallback };
      case "lottie":
        return { kind: "fallback", node: fallback };
    }
  })();
  return (
    <span
      data-testid="companion-figure"
      data-skin={skin.id}
      data-drawn={drawn.kind}
      className="companion-figure pointer-events-none grid place-items-center"
    >
      <Guard key={skin.id} fallback={fallback}>
        {drawn.node}
      </Guard>
    </span>
  );
}
