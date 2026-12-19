import {
  KIT_ACCESSORY_SLOTS,
  KIT_BOUNDS,
  KitAccessoryKind,
  KitBodyKind,
  KitBrowKind,
  KitEyeKind,
  KitMouthKind,
  KitRole,
  type CompanionKit,
  type KitAccessory,
  type KitBound,
} from "@gram/contracts";
import type { ReactNode } from "react";

import { CompanionFigure } from "@/companion/companion-figure";
import { signalsOfPose } from "@/companion/companion-model";
import { defaultModes, skinContrastProblems, type ModeColours } from "@/companion/skin-contrast";
import { cn } from "@/lib/utils";

import {
  accessoryOf,
  eyesAs,
  KIT_PAINTS,
  skinOfDraft,
  type KitDraft,
  type KitPaintPart,
} from "./draft";

const idle = signalsOfPose("idle");

/** A labelled slider over one kit number, within its bounds. */
export function Slider({
  label,
  bound,
  value,
  testId,
  onChange,
}: {
  label: string;
  bound: KitBound;
  value: number | undefined;
  testId: string;
  onChange: (value: number) => void;
}) {
  const shown = value ?? bound.default;
  return (
    <label className="flex items-center gap-2 text-meta text-muted-foreground">
      <span className="w-20 shrink-0">{label}</span>
      <input
        type="range"
        min={bound.min}
        max={bound.max}
        step={bound.step}
        value={shown}
        aria-valuetext={String(shown)}
        data-testid={testId}
        className="w-28 accent-primary"
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="w-10 text-end tabular-nums">{Math.round(shown * 100) / 100}</span>
    </label>
  );
}

function Thumbs<T extends string>({
  part,
  kinds,
  value,
  draft,
  swap,
  onPick,
}: {
  part: string;
  kinds: readonly T[];
  value: T;
  draft: KitDraft;
  swap: (kind: T) => CompanionKit;
  onPick: (kind: T) => void;
}) {
  return (
    <div role="group" aria-label={part} className="flex flex-wrap gap-1.5">
      {kinds.map((kind) => (
        <button
          key={kind}
          type="button"
          title={kind}
          aria-label={`${part}: ${kind}`}
          aria-pressed={kind === value}
          data-testid={`companion-maker-part-${part}-${kind}`}
          onClick={() => onPick(kind)}
          className={cn(
            "companion-glass grid size-12 place-items-center outline-none focus-visible:ring-2 focus-visible:ring-ring",
            kind === value && "ring-2 ring-ring",
          )}
        >
          <CompanionFigure
            skin={skinOfDraft({ ...draft, kit: swap(kind) })}
            signals={idle}
            size={30}
            motion="off"
          />
        </button>
      ))}
    </div>
  );
}

function Part({ label, children }: { label: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-2 border-t border-edge pt-3">
      <legend className="pb-1 text-body font-medium text-foreground">{label}</legend>
      {children}
    </fieldset>
  );
}

const Sliders = ({ children }: { children: ReactNode }) => (
  <div className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-x-4 gap-y-1">
    {children}
  </div>
);

const SLOTS = [0, 1] as const;

/** The part libraries: a thumbnail per kind of each part and a slider per number it takes. */
export function PartPickers({
  draft,
  onKit,
  lite = false,
}: {
  draft: KitDraft;
  onKit: (kit: CompanionKit) => void;
  /** Body, eyes, brows, mouth and one accessory: what a person wants, without the fine tuning. */
  lite?: boolean;
}) {
  const { kit } = draft;
  const B = KIT_BOUNDS;
  const brows = kit.brows ?? { kind: "none" as const };
  const texture = kit.texture ?? { kind: "none" as const };
  const accessory = (slot: 0 | 1, next: KitAccessory | undefined): CompanionKit => {
    const worn = [...kit.accessories];
    if (next === undefined) worn.splice(slot, 1);
    else worn[slot] = next;
    return { ...kit, accessories: worn.filter((a) => a !== undefined) };
  };
  return (
    <div className="flex flex-col gap-3" data-testid="companion-maker-parts">
      <Part label="Body">
        <Thumbs
          part="body"
          kinds={KitBodyKind.literals}
          value={kit.body.kind}
          draft={draft}
          swap={(kind) => ({ ...kit, body: { ...kit.body, kind } })}
          onPick={(kind) => onKit({ ...kit, body: { ...kit.body, kind } })}
        />
        <Sliders>
          {(["scale", "aspect", "y", "tilt", "roundness"] as const).map((key) => (
            <Slider
              key={key}
              label={key}
              bound={B.body[key]}
              value={kit.body[key]}
              testId={`companion-maker-body-${key}`}
              onChange={(value) => onKit({ ...kit, body: { ...kit.body, [key]: value } })}
            />
          ))}
        </Sliders>
      </Part>
      <Part label="Eyes">
        <Thumbs
          part="eyes"
          kinds={KitEyeKind.literals}
          value={kit.eyes.kind}
          draft={draft}
          swap={(kind) => ({ ...kit, eyes: eyesAs(kit.eyes, kind) })}
          onPick={(kind) => onKit({ ...kit, eyes: eyesAs(kit.eyes, kind) })}
        />
        <Sliders>
          {(["size", "spacing", "x", "y", "stroke", "tilt"] as const).map((key) => (
            <Slider
              key={key}
              label={key}
              bound={B.eyes[key]}
              value={kit.eyes[key]}
              testId={`companion-maker-eyes-${key}`}
              onChange={(value) => onKit({ ...kit, eyes: { ...kit.eyes, [key]: value } })}
            />
          ))}
          {(kit.eyes.kind === "ring" || kit.eyes.kind === "visor") && (
            <Slider
              label="pupil"
              bound={B.eyes.pupil}
              value={kit.eyes.pupil}
              testId="companion-maker-eyes-pupil"
              onChange={(pupil) => onKit({ ...kit, eyes: { ...kit.eyes, pupil } })}
            />
          )}
        </Sliders>
      </Part>
      <Part label="Brows">
        <Thumbs
          part="brows"
          kinds={KitBrowKind.literals}
          value={brows.kind}
          draft={draft}
          swap={(kind) => ({ ...kit, brows: { ...brows, kind } })}
          onPick={(kind) => onKit({ ...kit, brows: { ...brows, kind } })}
        />
        {brows.kind !== "none" && (
          <Sliders>
            {(["size", "y", "stroke", "tilt"] as const).map((key) => (
              <Slider
                key={key}
                label={key}
                bound={B.brows[key]}
                value={brows[key]}
                testId={`companion-maker-brows-${key}`}
                onChange={(value) => onKit({ ...kit, brows: { ...brows, [key]: value } })}
              />
            ))}
          </Sliders>
        )}
      </Part>
      <Part label="Mouth">
        <Thumbs
          part="mouth"
          kinds={KitMouthKind.literals}
          value={kit.mouth.kind}
          draft={draft}
          swap={(kind) => ({ ...kit, mouth: { ...kit.mouth, kind } })}
          onPick={(kind) => onKit({ ...kit, mouth: { ...kit.mouth, kind } })}
        />
        <Sliders>
          {(["width", "x", "y", "stroke", "curve", "tilt"] as const).map((key) => (
            <Slider
              key={key}
              label={key}
              bound={B.mouth[key]}
              value={kit.mouth[key]}
              testId={`companion-maker-mouth-${key}`}
              onChange={(value) => onKit({ ...kit, mouth: { ...kit.mouth, [key]: value } })}
            />
          ))}
        </Sliders>
      </Part>
      {SLOTS.filter((slot) => !lite || slot === 0).map((slot) => {
        const worn = kit.accessories[slot];
        if (slot === 1 && kit.accessories[0] === undefined) return null;
        const free = KitAccessoryKind.literals.filter(
          (kind) =>
            !kit.accessories.some(
              (a, i) => i !== slot && KIT_ACCESSORY_SLOTS[a.kind] === KIT_ACCESSORY_SLOTS[kind],
            ),
        );
        const kinds = ["none", ...free] as const;
        const pick = (kind: (typeof kinds)[number]) =>
          accessory(slot, kind === "none" ? undefined : accessoryOf(kind, worn));
        return (
          <Part key={slot} label={slot === 0 ? "Accessory" : "Second accessory"}>
            <Thumbs
              part={`accessory${slot + 1}`}
              kinds={kinds}
              value={worn?.kind ?? "none"}
              draft={draft}
              swap={pick}
              onPick={(kind) => onKit(pick(kind))}
            />
            {worn !== undefined && (
              <Sliders>
                {(["scale", "x", "y", "tilt", "stroke"] as const).map((key) => (
                  <Slider
                    key={key}
                    label={key}
                    bound={B.accessory[key]}
                    value={worn[key]}
                    testId={`companion-maker-accessory${slot + 1}-${key}`}
                    onChange={(value) => onKit(accessory(slot, { ...worn, [key]: value }))}
                  />
                ))}
              </Sliders>
            )}
          </Part>
        );
      })}
      {!lite && (
        <Part label="Mark, outline, depth and texture">
          <Thumbs
            part="mark"
            kinds={["state", "cross", "ring", "none"] as const}
            value={kit.mark.kind}
            draft={draft}
            swap={(kind) => ({ ...kit, mark: { ...kit.mark, kind } })}
            onPick={(kind) => onKit({ ...kit, mark: { ...kit.mark, kind } })}
          />
          <Thumbs
            part="outline"
            kinds={["none", "thin", "bold"] as const}
            value={kit.outline ?? "none"}
            draft={draft}
            swap={(outline) => ({ ...kit, outline })}
            onPick={(outline) => onKit({ ...kit, outline })}
          />
          <Thumbs
            part="depth"
            kinds={["flat", "soft", "deep"] as const}
            value={kit.depth ?? "flat"}
            draft={draft}
            swap={(depth) => ({ ...kit, depth })}
            onPick={(depth) => onKit({ ...kit, depth })}
          />
          <Thumbs
            part="texture"
            kinds={["none", "dots", "stripes", "gloss"] as const}
            value={texture.kind}
            draft={draft}
            swap={(kind) => ({ ...kit, texture: { ...texture, kind } })}
            onPick={(kind) => onKit({ ...kit, texture: { ...texture, kind } })}
          />
          {texture.kind !== "none" && (
            <Sliders>
              {(["opacity", "scale", "angle"] as const).map((key) => (
                <Slider
                  key={key}
                  label={key}
                  bound={B.texture[key]}
                  value={texture[key]}
                  testId={`companion-maker-texture-${key}`}
                  onChange={(value) => onKit({ ...kit, texture: { ...texture, [key]: value } })}
                />
              ))}
            </Sliders>
          )}
        </Part>
      )}
    </div>
  );
}

const checkModes = (() => {
  let modes: readonly ModeColours[] | undefined;
  return () => (modes ??= defaultModes());
})();

const PAINT_WORDS: Readonly<Record<KitPaintPart, string>> = {
  body: "Body",
  ink: "Ink",
  accent: "Accent",
  accessory: "Accessory",
  outline: "Outline",
  texture: "Texture",
};

/**
 * The colour matrix: each painted part against every role. A cell that would leave the avatar
 * under 3:1 somewhere is marked, and can still be picked.
 */
export function ColourMatrix({
  draft,
  onColours,
}: {
  draft: KitDraft;
  onColours: (colours: KitDraft["colours"]) => void;
}) {
  const checked = checkModes();
  const base = skinContrastProblems(skinOfDraft(draft), {}, checked).length;
  return (
    <table className="text-meta" data-testid="companion-maker-colours">
      <thead>
        <tr>
          <th />
          {KitRole.literals.map((role) => (
            <th key={role} className="px-1 pb-1 font-normal text-muted-foreground">
              {role}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {KIT_PAINTS.map((part) => (
          <tr key={part}>
            <th className="pe-2 text-start font-normal text-muted-foreground">
              {PAINT_WORDS[part]}
            </th>
            {KitRole.literals.map((role) => {
              const colours = { ...draft.colours, [part]: role };
              const worse =
                role !== draft.colours[part] &&
                skinContrastProblems(skinOfDraft({ ...draft, colours }), {}, checked).length > base;
              return (
                <td key={role} className="px-1 py-0.5 text-center">
                  <button
                    type="button"
                    title={worse ? `${role}: hard to see` : role}
                    aria-label={`${PAINT_WORDS[part]}: ${role}${worse ? " (low contrast)" : ""}`}
                    aria-pressed={role === draft.colours[part]}
                    data-testid={`companion-maker-colour-${part}-${role}`}
                    data-low={worse || undefined}
                    onClick={() => onColours(colours)}
                    className={cn(
                      "size-6 rounded-full border border-edge outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      role === draft.colours[part] && "ring-2 ring-ring",
                      worse && "opacity-40",
                    )}
                    style={{ background: `var(--${role})` }}
                  />
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
