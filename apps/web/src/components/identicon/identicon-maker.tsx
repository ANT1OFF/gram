import { useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DialogShell } from "@/thread/dialog-shell";

import { Identicon, type IdenticonState, type IdenticonTone } from "./identicon";
import {
  drawIdenticon,
  IDENTICON_PARTS,
  type CompanionSpec,
  type IdenticonLook,
  type IdenticonSpec,
  type ProfessionalSpec,
} from "./spec";

export interface IdenticonMakerProps {
  /** Whether it shows; it stays mounted and plays its closing fade. */
  open: boolean;
  /** The dialog's title, e.g. "PR reviewer's icon". */
  title: string;
  seed: string;
  name: string;
  /** The spec saved for it now, if anyone picked one; left out, the one drawn from `seed`. */
  spec: IdenticonSpec | undefined;
  /** The set the person sees: the maker changes that one and keeps the other as it is. */
  look: IdenticonLook;
  tone?: IdenticonTone;
  /** While a save or a reset is under way: its buttons wait. */
  busy?: boolean;
  /** Why the last save or reset failed, in words. */
  error?: string | undefined;
  onSave: (spec: IdenticonSpec) => void;
  /** Given while a picked spec is saved: Reset to random, back to the one drawn from `seed`. */
  onReset?: (() => void) | undefined;
  onClose: () => void;
}

type Group =
  | { set: "companion"; key: keyof CompanionSpec; label: string }
  | { set: "professional"; key: keyof ProfessionalSpec; label: string };

const COMPANION_GROUPS: readonly Group[] = [
  { set: "companion", key: "style", label: "Style" },
  { set: "companion", key: "kind", label: "Kind" },
  { set: "companion", key: "eyes", label: "Eyes" },
  { set: "companion", key: "mouth", label: "Mouth" },
  { set: "companion", key: "cheeks", label: "Cheeks" },
  { set: "companion", key: "extra", label: "Extra" },
  { set: "companion", key: "hue", label: "Colour" },
];

const professionalGroups = (form: ProfessionalSpec["form"]): readonly Group[] => [
  { set: "professional", key: "form", label: "Style" },
  ...(form === "mark" ? [{ set: "professional", key: "mark", label: "Mark" } as const] : []),
  ...(form === "bot" || form === "orb"
    ? [{ set: "professional", key: "eyes", label: "Eyes" } as const]
    : []),
  { set: "professional", key: "colour", label: "Colour" },
];

const idsOf = (group: Group): readonly string[] =>
  group.set === "companion"
    ? IDENTICON_PARTS.companion[group.key]
    : IDENTICON_PARTS.professional[group.key];

const withPart = (spec: IdenticonSpec, group: Group, id: string): IdenticonSpec =>
  group.set === "companion"
    ? { ...spec, companion: { ...spec.companion, [group.key]: id } }
    : { ...spec, professional: { ...spec.professional, [group.key]: id } };

const partOf = (spec: IdenticonSpec, group: Group): string =>
  group.set === "companion" ? spec.companion[group.key] : spec.professional[group.key];

const SIZES = [64, 40, 24, 16];
const POSES: readonly [IdenticonState | undefined, string][] = [
  [undefined, "Idle"],
  ["working", "Running"],
  ["needs", "Needs someone"],
  ["failed", "Failed"],
];

const PHONE_BOTTOM_SHEET = cn(
  "w-[min(40rem,94vw)]",
  "phone:top-auto phone:bottom-0 phone:left-0 phone:w-full phone:max-h-[92dvh] phone:translate-x-0",
  "phone:rounded-b-none phone:pb-[max(--spacing(5),env(safe-area-inset-bottom))]",
);

/**
 * Change an entity's icon: Randomize, then a thumbnail per part, with the icon at its sizes and in
 * its states above. Save keeps both sets (the one changed here and the other as it was); Reset to
 * random goes back to the one drawn from its id. On a phone it is a sheet from the bottom.
 */
export function IdenticonMaker({
  open,
  title,
  seed,
  name,
  spec,
  look,
  tone = "deep",
  busy = false,
  error,
  onSave,
  onReset,
  onClose,
}: IdenticonMakerProps) {
  const [draft, setDraft] = useState<IdenticonSpec>(() => spec ?? drawIdenticon(seed));
  const [draws, setDraws] = useState(0);
  const randomize = () => {
    const next = drawIdenticon(`${seed}:${draws + 1}`);
    setDraws(draws + 1);
    setDraft(
      look === "professional"
        ? { ...draft, professional: next.professional }
        : { ...draft, companion: next.companion },
    );
  };
  const groups =
    look === "professional" ? professionalGroups(draft.professional.form) : COMPANION_GROUPS;
  const other = look === "professional" ? "companion" : "professional icon";
  return (
    <DialogShell
      open={open}
      title={title}
      onClose={onClose}
      className={PHONE_BOTTOM_SHEET}
      testId="identicon-maker"
    >
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="outline" onClick={randomize} disabled={busy}>
          Randomize
        </Button>
        <span className="text-caption text-muted-foreground">
          Changes the {look === "professional" ? "professional icon" : "companion"}; its {other}{" "}
          stays.
        </span>
      </div>
      <div className="flex flex-wrap items-end justify-center gap-x-7 gap-y-4 rounded-lg bg-muted px-4 pt-4 pb-3">
        <div className="flex items-end gap-3.5">
          {SIZES.map((size) => (
            <figure key={size} className="m-0 flex flex-col items-center gap-1">
              <Identicon seed={seed} name={name} spec={draft} size={size} look={look} tone={tone} />
              <figcaption className="text-caption text-muted-foreground">{size}</figcaption>
            </figure>
          ))}
        </div>
        <div className="flex items-end gap-3.5">
          {POSES.map(([state, words]) => (
            <figure key={words} className="m-0 flex flex-col items-center gap-1">
              <Identicon
                seed={seed}
                name={name}
                spec={draft}
                size={32}
                look={look}
                tone={tone}
                state={state}
              />
              <figcaption className="text-caption text-muted-foreground">{words}</figcaption>
            </figure>
          ))}
        </div>
      </div>
      {groups.map((group) => (
        <fieldset
          key={group.key}
          className="m-0 flex min-w-0 flex-col gap-2 border-0 border-t border-edge p-0 pt-3"
        >
          <legend className="pb-1 text-meta font-medium">{group.label}</legend>
          <div className="flex flex-wrap gap-1.5">
            {idsOf(group).map((id) => {
              const pressed = partOf(draft, group) === id;
              return (
                <button
                  key={id}
                  type="button"
                  title={id}
                  aria-label={`${group.label}: ${id}`}
                  aria-pressed={pressed}
                  disabled={busy}
                  onClick={() => setDraft(withPart(draft, group, id))}
                  className={cn(
                    "grid size-11.5 cursor-pointer place-items-center rounded-lg border border-edge bg-background p-0 outline-none focus-visible:focus-ring",
                    pressed && "border-transparent ring-2 ring-focus",
                  )}
                >
                  <Identicon
                    seed={seed}
                    name={name}
                    spec={withPart(draft, group, id)}
                    size={36}
                    look={look}
                    tone={tone}
                  />
                </button>
              );
            })}
          </div>
        </fieldset>
      ))}
      {error !== undefined && (
        <p role="alert" className="text-meta text-destructive">
          {error}
        </p>
      )}
      <div className="sticky -bottom-5 -mx-5 -mb-5 flex flex-wrap items-center gap-2 border-t border-edge bg-popover px-5 py-3">
        {onReset !== undefined && (
          <Button size="sm" variant="ghost" onClick={onReset} disabled={busy}>
            Reset to random
          </Button>
        )}
        <span className="grow" />
        <Button size="sm" variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button size="sm" onClick={() => onSave(draft)} disabled={busy}>
          Save
        </Button>
      </div>
    </DialogShell>
  );
}
