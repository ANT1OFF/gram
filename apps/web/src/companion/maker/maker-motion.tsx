import {
  KIT_BOUNDS,
  KIT_MOVING_POSES,
  KIT_PRESET_RULES,
  KIT_TARGETS,
  KIT_TRACKS_MAX,
  KitBodyKind,
  KitBrowKind,
  KitEasing,
  KitEyeKind,
  KitMouthKind,
  KitPreset,
  kitExpression,
  type CompanionKit,
  type CompanionMotionIntensity,
  type KitExpression,
  type KitMovingPose,
  type KitTarget,
  type KitTrack,
} from "@gram/contracts";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { withTracks } from "./draft";
import { Slider } from "./maker-parts";
import { inputCls } from "@/components/ui/input";

const POSE_WORDS: Readonly<Record<KitMovingPose, string>> = {
  hover: "Hover",
  listening: "Listening",
  working: "Working",
  needs: "Needs you",
  reply: "Reply",
  error: "Error",
};

const SELECT = cn(inputCls, "h-8 w-auto py-0 text-meta");

function Pick<T extends string>({
  label,
  value,
  options,
  testId,
  onPick,
}: {
  label: string;
  value: T;
  options: readonly T[];
  testId: string;
  onPick: (value: T) => void;
}) {
  return (
    <select
      aria-label={label}
      data-testid={testId}
      className={SELECT}
      value={value}
      onChange={(event) => {
        const next = options.find((o) => o === event.target.value);
        if (next !== undefined) onPick(next);
      }}
    >
      {options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  );
}

/** The presets a track on `target` may play in `pose`. */
export const presetsFor = (pose: KitMovingPose, target: KitTarget): KitTrack["preset"][] => [
  "none",
  ...KitPreset.literals.filter((preset) => {
    if (preset === "none") return false;
    const rule = KIT_PRESET_RULES[preset];
    return rule.poses.includes(pose) && rule.targets.includes(target);
  }),
];

function TrackRow({
  kit,
  pose,
  track,
  index,
  onTrack,
  onRemove,
}: {
  kit: CompanionKit;
  pose: KitMovingPose;
  track: KitTrack;
  index: number;
  onTrack: (track: KitTrack) => void;
  onRemove: () => void;
}) {
  const rule = track.preset === "none" ? undefined : KIT_PRESET_RULES[track.preset];
  const easings = rule?.easings ?? KitEasing.literals;
  const test = `companion-maker-track-${pose}-${index}`;
  const set = (next: Partial<KitTrack>) => {
    const { morphTo, ...rest } = { ...track, ...next };
    onTrack(rest.preset === "morph" ? { ...rest, morphTo: morphTo ?? otherShape(kit) } : rest);
  };
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-edge py-2" data-testid={test}>
      <Pick
        label="Part"
        value={track.target}
        options={KIT_TARGETS}
        testId={`${test}-target`}
        onPick={(target) => {
          const allowed = presetsFor(pose, target);
          set({
            target,
            preset: allowed.includes(track.preset) ? track.preset : (allowed[1] ?? "none"),
          });
        }}
      />
      <Pick
        label="Motion"
        value={track.preset}
        options={presetsFor(pose, track.target)}
        testId={`${test}-preset`}
        onPick={(preset) => {
          const next = preset === "none" ? undefined : KIT_PRESET_RULES[preset];
          const keep =
            track.easing !== undefined &&
            (next?.easings ?? KitEasing.literals).includes(track.easing);
          const { easing, ...rest } = track;
          set({ ...(keep && easing !== undefined ? { ...rest, easing } : rest), preset });
        }}
      />
      <Slider
        label="amount"
        bound={KIT_BOUNDS.track.intensity}
        value={track.intensity}
        testId={`${test}-intensity`}
        onChange={(intensity) => set({ intensity })}
      />
      <Slider
        label="speed"
        bound={KIT_BOUNDS.track.duration}
        value={track.duration}
        testId={`${test}-duration`}
        onChange={(duration) => set({ duration })}
      />
      <Pick
        label="Easing"
        value={track.easing ?? rule?.easing ?? "ease-out"}
        options={easings}
        testId={`${test}-easing`}
        onPick={(easing) => set({ easing })}
      />
      <label className="flex items-center gap-1 text-meta text-muted-foreground">
        <input
          type="checkbox"
          checked={track.flip === true}
          data-testid={`${test}-flip`}
          onChange={(event) => set({ flip: event.target.checked })}
        />
        Flip
      </label>
      {track.preset === "morph" && (
        <Pick
          label="Morph to"
          value={track.morphTo ?? otherShape(kit)}
          options={KitBodyKind.literals.filter((kind) => kind !== kit.body.kind)}
          testId={`${test}-morph`}
          onPick={(morphTo) => set({ morphTo })}
        />
      )}
      <Button
        size="sm"
        variant="ghost"
        aria-label="Remove motion"
        data-testid={`${test}-remove`}
        onClick={onRemove}
      >
        ×
      </Button>
    </div>
  );
}

const otherShape = (kit: CompanionKit) =>
  KitBodyKind.literals.find((kind) => kind !== kit.body.kind) ?? "circle";

const firstFree = (
  kit: CompanionKit,
  pose: KitMovingPose,
  tracks: readonly KitTrack[],
): KitTrack | undefined => {
  for (const target of KIT_TARGETS) {
    if (tracks.some((t) => t.target === target)) continue;
    if (target === "accessory" && kit.accessories.length === 0) continue;
    if (target === "mark" && kit.mark.kind === "none") continue;
    const preset = presetsFor(pose, target).find(
      (p) => p !== "none" && p !== "morph" && p !== "orbit" && p !== "burst",
    );
    if (preset !== undefined) return { target, preset, intensity: 0.7, duration: 1 };
  }
  return undefined;
};

function ExpressionRow({
  kit,
  pose,
  onKit,
}: {
  kit: CompanionKit;
  pose: KitMovingPose;
  onKit: (kit: CompanionKit) => void;
}) {
  const face = kitExpression(kit, pose);
  const set = (next: KitExpression) => {
    onKit({ ...kit, expressions: { ...kit.expressions, [pose]: { ...face, ...next } } });
  };
  const test = `companion-maker-face-${pose}`;
  return (
    <div
      className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground"
      data-testid={test}
    >
      <span>Face</span>
      {kit.eyes.kind !== "none" && (
        <Pick
          label="Eyes"
          value={face.eyes ?? kit.eyes.kind}
          options={KitEyeKind.literals.filter((k) => k !== "none")}
          testId={`${test}-eyes`}
          onPick={(eyes) => set({ eyes })}
        />
      )}
      {kit.brows !== undefined && kit.brows.kind !== "none" && (
        <Pick
          label="Brows"
          value={face.brows ?? kit.brows.kind}
          options={KitBrowKind.literals.filter((k) => k !== "none")}
          testId={`${test}-brows`}
          onPick={(brows) => set({ brows })}
        />
      )}
      {kit.mouth.kind !== "none" && (
        <Pick
          label="Mouth"
          value={face.mouth ?? kit.mouth.kind}
          options={KitMouthKind.literals.filter((k) => k !== "none")}
          testId={`${test}-mouth`}
          onPick={(mouth) => set({ mouth })}
        />
      )}
      <Slider
        label="look"
        bound={KIT_BOUNDS.expression.lookY}
        value={face.lookY}
        testId={`${test}-look`}
        onChange={(lookY) => set({ lookY })}
      />
      <Slider
        label="eye size"
        bound={KIT_BOUNDS.expression.eyeScale}
        value={face.eyeScale}
        testId={`${test}-eye-scale`}
        onChange={(eyeScale) => set({ eyeScale })}
      />
    </div>
  );
}

const INTENSITIES: readonly CompanionMotionIntensity[] = ["still", "calm", "lively"];

/**
 * The motion editor: per pose, up to four tracks, each a preset aimed at a part with its amount,
 * speed and easing, and the pose's face. Below, the blink, pointer gaze and how much it all moves.
 */
export function MotionEditor({
  kit,
  intensity,
  pose,
  onPose,
  onKit,
  onIntensity,
}: {
  kit: CompanionKit;
  intensity: CompanionMotionIntensity;
  pose: KitMovingPose;
  onPose: (pose: KitMovingPose) => void;
  onKit: (kit: CompanionKit) => void;
  onIntensity: (intensity: CompanionMotionIntensity) => void;
}) {
  const tracks = kit.motion.states[pose] ?? [];
  const next = firstFree(kit, pose, tracks);
  const gaze = kit.motion.gaze ?? { enabled: false, range: KIT_BOUNDS.gaze.range.default };
  return (
    <div className="flex flex-col gap-2" data-testid="companion-maker-motion">
      <div role="tablist" aria-label="Pose" className="flex flex-wrap gap-1">
        {KIT_MOVING_POSES.map((p) => (
          <Button
            key={p}
            size="sm"
            role="tab"
            variant={p === pose ? "secondary" : "ghost"}
            aria-selected={p === pose}
            data-testid={`companion-maker-motion-${p}`}
            onClick={() => onPose(p)}
          >
            {POSE_WORDS[p]}
          </Button>
        ))}
      </div>
      {tracks.map((track, index) => (
        <TrackRow
          key={`${pose}-${index}`}
          kit={kit}
          pose={pose}
          track={track}
          index={index}
          onTrack={(changed) =>
            onKit(
              withTracks(
                kit,
                pose,
                tracks.map((t, i) => (i === index ? changed : t)),
              ),
            )
          }
          onRemove={() =>
            onKit(
              withTracks(
                kit,
                pose,
                tracks.filter((_, i) => i !== index),
              ),
            )
          }
        />
      ))}
      <Button
        size="sm"
        variant="outline"
        className="self-start"
        disabled={tracks.length >= KIT_TRACKS_MAX || next === undefined}
        data-testid={`companion-maker-track-${pose}-add`}
        onClick={() => {
          if (next !== undefined) onKit(withTracks(kit, pose, [...tracks, next]));
        }}
      >
        Add motion
      </Button>
      <ExpressionRow kit={kit} pose={pose} onKit={onKit} />
      <div className="flex flex-wrap items-center gap-3 border-t border-edge pt-2 text-meta text-muted-foreground">
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={kit.motion.blink !== false}
            data-testid="companion-maker-blink"
            onChange={(event) =>
              onKit({ ...kit, motion: { ...kit.motion, blink: event.target.checked } })
            }
          />
          Blink
        </label>
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={kit.motion.fidget === true}
            data-testid="companion-maker-fidget"
            onChange={(event) =>
              onKit({ ...kit, motion: { ...kit.motion, fidget: event.target.checked } })
            }
          />
          Fidget now and then
        </label>
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={gaze.enabled}
            data-testid="companion-maker-gaze"
            onChange={(event) =>
              onKit({
                ...kit,
                motion: { ...kit.motion, gaze: { ...gaze, enabled: event.target.checked } },
              })
            }
          />
          Eyes follow the pointer
        </label>
        {gaze.enabled && (
          <Slider
            label="reach"
            bound={KIT_BOUNDS.gaze.range}
            value={gaze.range}
            testId="companion-maker-gaze-range"
            onChange={(range) =>
              onKit({ ...kit, motion: { ...kit.motion, gaze: { ...gaze, range } } })
            }
          />
        )}
        <Pick
          label="Intensity"
          value={intensity}
          options={INTENSITIES}
          testId="companion-maker-intensity"
          onPick={onIntensity}
        />
      </div>
    </div>
  );
}
