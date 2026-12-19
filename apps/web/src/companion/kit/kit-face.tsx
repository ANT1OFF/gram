import {
  kitBodyBox,
  kitExpression,
  kitPivots,
  type CompanionKit,
  type CompanionMotionIntensity,
  type KitBodyKind,
  type KitEyes,
  type KitPoint,
  type KitTarget,
} from "@gram/contracts";
import { useId, useMemo, useRef, type CSSProperties, type ReactNode } from "react";

import { useExternalSync } from "@/lib/effects";
import { useRepeatingTimeout } from "@/lib/timers";

import { nextBlinkDelay, type AvatarSignals } from "../companion-model";
import type { TokenRole } from "../companion-skin";
import {
  planMotion,
  poseOf,
  presetFrames,
  type KitMotionPlan,
  type KitPivot,
  type KitPose,
} from "./motion";
import {
  accessoryPlace,
  BodyLayer,
  drawAccessory,
  EyesLayer,
  MarkShape,
  MouthShape,
  type KitPaint,
} from "./parts";
import { useGaze } from "./use-gaze";

/** The token roles a kit paints with. Needs and error keep their own amber and red. */
export interface KitRoles {
  readonly body: TokenRole;
  readonly ink: TokenRole;
  readonly accent: TokenRole;
  readonly accessory: TokenRole;
  readonly outline: TokenRole;
  readonly texture: TokenRole;
}

const paint = (role: TokenRole) => `var(--${role})`;

interface Pivots {
  readonly centre: KitPoint;
  readonly foot: KitPoint;
}

const originOf = (pivot: KitPivot, own: KitPoint, pivots: Pivots) => {
  const p = pivot === "centre" ? pivots.centre : pivot === "foot" ? pivots.foot : own;
  return `${Math.round(p.x * 100) / 100}px ${Math.round(p.y * 100) / 100}px`;
};

function Moving({
  target,
  plan,
  own,
  pivots,
  side = 1,
  children,
}: {
  target: KitTarget;
  plan: KitMotionPlan;
  own: KitPoint;
  pivots: Pivots;
  side?: 1 | -1;
  children: ReactNode;
}) {
  const settle = plan.settles[target];
  const loop = plan.loops.find((l) => l.target === target);
  const gesture = plan.oneShots.find((s) => s.target === target && s.layer === "motion");
  const poseStyle: CSSProperties = {
    transformOrigin: originOf(settle?.pivot ?? "own", own, pivots),
    transform: settle === undefined ? undefined : side === 1 ? settle.transform : settle.mirror,
  };
  const motionStyle = Object.assign<CSSProperties, Readonly<Record<string, string>>>(
    { transformOrigin: originOf(loop?.pivot ?? gesture?.pivot ?? "own", own, pivots) },
    loop?.vars ?? {},
  );
  return (
    <g data-kit-pose={target} data-side={side} style={poseStyle}>
      <g data-kit-motion={target} data-side={side} data-loop={loop?.name} style={motionStyle}>
        {children}
      </g>
    </g>
  );
}

const expressed = (kit: CompanionKit, pose: KitPose): CompanionKit => {
  if (pose === "idle") return kit;
  const e = kitExpression(kit, pose);
  const eyes: KitEyes =
    kit.eyes.kind === "none"
      ? kit.eyes
      : {
          ...kit.eyes,
          kind: e.eyes ?? kit.eyes.kind,
          size: (kit.eyes.size ?? 1) * (e.eyeScale ?? 1),
          y: (kit.eyes.y ?? 0) + (e.lookY ?? 0),
        };
  const brows =
    kit.brows === undefined || kit.brows.kind === "none" || e.brows === undefined
      ? kit.brows
      : { ...kit.brows, kind: e.brows };
  return {
    ...kit,
    eyes,
    ...(brows === undefined ? {} : { brows }),
    mouth:
      kit.mouth.kind === "none" || e.mouth === undefined
        ? kit.mouth
        : { ...kit.mouth, kind: e.mouth },
  };
};

const morphKinds = (kit: CompanionKit): KitBodyKind[] => {
  const kinds = new Set<KitBodyKind>([kit.body.kind]);
  for (const tracks of Object.values(kit.motion.states))
    for (const track of tracks ?? [])
      if (track.preset === "morph" && track.morphTo) kinds.add(track.morphTo);
  return [...kinds];
};

const cancelKit = (root: Element) => {
  for (const animation of root.getAnimations({ subtree: true }))
    if (animation.id.startsWith("kit-")) animation.cancel();
};

/**
 * A composed avatar (avatar-kit.md): body, eyes, brows, mouth, accessories and mark from the kit's
 * part libraries, painted in token roles. At rest it holds a still pose with a blink now and then;
 * entering a pose plays its tracks once through the Web Animations API, and only Working loops,
 * in CSS. `intensity` `still` holds every part still.
 */
export function KitFace({
  kit,
  roles,
  signals,
  size,
  intensity,
}: {
  kit: CompanionKit;
  roles: KitRoles;
  signals: AvatarSignals;
  size: number;
  intensity: CompanionMotionIntensity;
}) {
  const { state, hover, listening } = signals;
  const root = useRef<SVGSVGElement>(null);
  const before = useRef<{ pose: KitPose; morph: KitBodyKind }>({
    pose: "idle",
    morph: kit.body.kind,
  });
  const id = useId().replace(/[^a-zA-Z0-9_-]/gu, "");
  const pose = poseOf(signals);
  const moving = intensity !== "still";
  const error = state === "error";
  const colours: KitPaint = {
    body: error ? paint("danger") : paint(roles.body),
    ink: error ? paint("surface-1") : paint(roles.ink),
    accent: paint(roles.accent),
    accessory: paint(roles.accessory),
    outline: error ? paint("surface-1") : paint(roles.outline),
    texture: paint(roles.texture),
  };
  const plan = useMemo(() => planMotion(kit, intensity, pose), [kit, intensity, pose]);
  const face = useMemo(() => expressed(kit, pose), [kit, pose]);
  const pivots = kitPivots(face.body, face.eyes, face.mouth);
  const active = plan.morph ?? kit.body.kind;
  const box = kitBodyBox(kit.body);
  const gazeOn = moving && !error && kit.eyes.kind !== "none" && kit.motion.gaze?.enabled === true;
  useGaze(root, gazeOn, face.eyes, kit.motion.gaze?.range ?? 1.6);

  useRepeatingTimeout(
    moving &&
      kit.motion.blink !== false &&
      kit.eyes.kind !== "none" &&
      pose !== "working" &&
      !error,
    () => nextBlinkDelay(Math.random()),
    () => {
      const svg = root.current;
      if (svg === null) return;
      if (kit.motion.fidget === true && pose === "idle" && Math.random() < 0.3) {
        const fidget = Math.random() < 0.5 ? "look" : "wiggle";
        svg
          .querySelector<SVGGElement>(`[data-kit-motion="${fidget === "look" ? "eyes" : "stage"}"]`)
          ?.animate(presetFrames(fidget, 0.5, Math.random() < 0.5 ? 1 : -1), {
            duration: fidget === "look" ? 900 : 620,
            easing: "ease-in-out",
            id: "kit-fidget",
          });
        return;
      }
      svg
        .querySelector<SVGGElement>("[data-part=blink]")
        ?.animate(
          [{ transform: "scaleY(1)" }, { transform: "scaleY(0.1)" }, { transform: "scaleY(1)" }],
          { duration: 180, easing: "ease-in-out", id: "blink" },
        );
    },
  );

  useExternalSync(() => {
    const svg = root.current;
    const was = before.current;
    before.current = { pose, morph: active };
    if (svg === null || !moving) return;
    cancelKit(svg);
    for (const shot of plan.oneShots) {
      const attr = shot.layer === "pose" ? "data-kit-pose" : "data-kit-motion";
      for (const el of svg.querySelectorAll<SVGGElement>(`[${attr}="${shot.target}"]`)) {
        const side = el.dataset.side === "-1" ? -1 : 1;
        el.animate(side === 1 ? shot.frames : shot.mirrorFrames, {
          duration: shot.duration,
          easing: shot.easing,
          fill: shot.hold ? "forwards" : "none",
          id: `kit-${shot.target}`,
        });
      }
    }
    if (was.morph !== active) {
      const k = intensity === "lively" ? 1 : 0.6;
      const out = svg.querySelector<SVGGElement>(`[data-morph="${was.morph}"]`);
      const into = svg.querySelector<SVGGElement>(`[data-morph="${active}"]`);
      const options = {
        duration: plan.morphMs || 320,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        id: "kit-morph",
      };
      out?.animate(
        [
          { transform: "none", opacity: 1 },
          { transform: `rotate(${18 * k}deg) scale(0.84)`, opacity: 0 },
        ],
        options,
      );
      into?.animate(
        [
          { transform: `rotate(${-18 * k}deg) scale(0.84)`, opacity: 0 },
          { transform: "none", opacity: 1 },
        ],
        options,
      );
    }
    if (pose === "needs" && was.pose !== "needs")
      svg
        .querySelector<SVGCircleElement>("[data-part=needs]")
        ?.animate(
          [
            { transform: "scale(0.2)" },
            { offset: 0.6, transform: "scale(1.22)" },
            { transform: "scale(1)" },
          ],
          { duration: 380, easing: "ease-out", id: "kit-badge" },
        );
  }, [plan, pose, active, moving, intensity]);

  const drawn = kit.accessories.map((accessory, i) => {
    const place = accessoryPlace(accessory, kit.body);
    const drawing = drawAccessory(accessory, colours);
    const hidden =
      accessory.show === "working" &&
      pose !== "working" &&
      !plan.oneShots.some((s) => s.target === "accessory" && s.hold);
    const wrap = (node: ReactNode, layer: string) => (
      <g
        key={`${i}-${layer}`}
        data-part="accessory"
        data-kind={accessory.kind}
        data-hidden={hidden || undefined}
      >
        <Moving target="accessory" plan={plan} own={place.anchor} pivots={pivots}>
          <g transform={place.transform}>{node}</g>
        </Moving>
      </g>
    );
    if (drawing.halves !== undefined) {
      const s = accessory.scale ?? 1;
      const turn = ((accessory.tilt ?? 0) * Math.PI) / 180;
      return {
        behind: (
          <g key={`${i}-pair`} data-part="accessory" data-kind={accessory.kind}>
            {drawing.halves.map((half) => (
              <Moving
                key={half.side}
                target="accessory"
                plan={plan}
                pivots={pivots}
                side={half.side}
                own={{
                  x:
                    place.anchor.x +
                    s * (half.base.x * Math.cos(turn) - half.base.y * Math.sin(turn)),
                  y:
                    place.anchor.y +
                    s * (half.base.x * Math.sin(turn) + half.base.y * Math.cos(turn)),
                }}
              >
                <g transform={place.transform}>
                  <g
                    data-half={half.side === 1 ? "r" : "l"}
                    transform={`translate(${half.base.x} ${half.base.y})`}
                  >
                    {half.node}
                  </g>
                </g>
              </Moving>
            ))}
          </g>
        ),
        front: null,
      };
    }
    return {
      behind: drawing.behind === undefined ? null : wrap(drawing.behind, "behind"),
      front: drawing.front === undefined ? null : wrap(drawing.front, "front"),
    };
  });

  return (
    <svg
      ref={root}
      aria-hidden
      data-testid="companion-face"
      data-renderer="kit"
      data-state={state}
      data-pose={pose}
      data-hover={hover || undefined}
      data-listening={listening || undefined}
      data-intensity={intensity}
      data-gaze={gazeOn || undefined}
      className="companion-face"
      width={size}
      height={size}
      viewBox="0 0 40 40"
    >
      <Moving target="stage" plan={plan} own={pivots.centre} pivots={pivots}>
        <g data-layer="behind">{drawn.map((d) => d.behind)}</g>
        <g data-part="body">
          <Moving target="body" plan={plan} own={pivots.centre} pivots={pivots}>
            {morphKinds(kit).map((kind) => (
              <BodyLayer
                key={kind}
                kit={kit}
                kind={kind}
                id={id}
                paint={colours}
                error={error}
                active={kind === active}
              />
            ))}
          </Moving>
        </g>
        <g data-part="mark">
          <Moving target="mark" plan={plan} own={{ x: box.cx, y: box.cy }} pivots={pivots}>
            <MarkShape
              kit={kit}
              state={state}
              hover={hover}
              listening={listening}
              paint={colours}
              needs={paint("status-needs-mark")}
            />
          </Moving>
        </g>
        <g data-part="eyes">
          <Moving target="eyes" plan={plan} own={pivots.eyes} pivots={pivots}>
            <EyesLayer
              eyes={face.eyes}
              brows={face.brows}
              paint={colours}
              depth={kit.depth !== undefined && kit.depth !== "flat"}
              dilate={pose === "hover"}
            />
          </Moving>
        </g>
        <g data-part="mouth">
          <Moving target="mouth" plan={plan} own={pivots.mouth} pivots={pivots}>
            <g data-part="mouth-gaze">
              <MouthShape mouth={face.mouth} ink={colours.ink} />
            </g>
          </Moving>
        </g>
        <g data-layer="front">{drawn.map((d) => d.front)}</g>
      </Moving>
      {state === "needs" && kit.mark.kind !== "state" && kit.mark.kind !== "cross" && (
        <circle
          data-part="needs"
          cx={33}
          cy={7}
          r={4.5}
          fill={paint("status-needs-mark")}
          stroke={paint("surface-1")}
          strokeWidth={1.5}
        />
      )}
    </svg>
  );
}
