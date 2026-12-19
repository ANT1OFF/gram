import { CompanionFigure } from "@/companion/companion-figure";
import { AVATAR_POSES, signalsOfPose, type AvatarPose } from "@/companion/companion-model";
import { skinStyle, type CompanionSkin } from "@/companion/companion-skin";

/** Each pose's name where Gram shows them. */
export const POSE_WORDS: Readonly<Record<AvatarPose, string>> = {
  idle: "Idle",
  hover: "Hover",
  listening: "Listening",
  working: "Working",
  needs: "Needs you",
  reply: "Reply",
  error: "Error",
};

/** `skin` in every pose, each on the glass, side by side. */
export function PosePreview({ skin, testPrefix }: { skin: CompanionSkin; testPrefix: string }) {
  return (
    <div
      className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2"
      style={skinStyle(skin)}
      data-testid={testPrefix}
      data-skin={skin.id}
    >
      {AVATAR_POSES.map((pose) => (
        <figure
          key={pose}
          data-testid={`${testPrefix}-${pose}`}
          className="companion-glass flex flex-col items-center gap-2 px-2 py-3"
        >
          <CompanionFigure skin={skin} signals={signalsOfPose(pose)} />
          <figcaption className="text-meta text-muted-foreground">{POSE_WORDS[pose]}</figcaption>
        </figure>
      ))}
    </div>
  );
}
