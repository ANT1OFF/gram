import { useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { OptionGroup } from "@/settings/fields";
import { DialogShell } from "@/thread/dialog-shell";

import { Identicon, type IdenticonState, type IdenticonTone } from "./identicon";
import {
  drawIdenticon,
  drawPebble,
  IDENTICON_PARTS,
  type CompanionSpec,
  type IdenticonLook,
  type IdenticonSpec,
  type PebbleSpec,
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
  /**
   * The set the person sees: the maker changes that one and keeps the other as it is. On the
   * companion it also offers a pebble in its place, which everyone who sees companions then sees.
   */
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
  | { set: "professional"; key: keyof ProfessionalSpec; label: string }
  | { set: "pebble"; key: keyof PebbleSpec; label: string };

const COMPANION_GROUPS: readonly Group[] = [
  { set: "companion", key: "style", label: "Style" },
  { set: "companion", key: "kind", label: "Kind" },
  { set: "companion", key: "eyes", label: "Eyes" },
  { set: "companion", key: "mouth", label: "Mouth" },
  { set: "companion", key: "cheeks", label: "Cheeks" },
  { set: "companion", key: "extra", label: "Extra" },
  { set: "companion", key: "hue", label: "Colour" },
];

const PEBBLE_GROUPS: readonly Group[] = [
  { set: "pebble", key: "shape", label: "Shape" },
  { set: "pebble", key: "eyes", label: "Eyes" },
  { set: "pebble", key: "sizing", label: "Eye sizes" },
  { set: "pebble", key: "hue", label: "Colour" },
  { set: "pebble", key: "wear", label: "Wear" },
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
    : group.set === "pebble"
      ? IDENTICON_PARTS.pebble[group.key]
      : IDENTICON_PARTS.professional[group.key];

const withPart = (spec: IdenticonSpec, group: Group, id: string): IdenticonSpec => {
  if (group.set === "companion")
    return { ...spec, companion: { ...spec.companion, [group.key]: id } };
  if (group.set === "professional")
    return { ...spec, professional: { ...spec.professional, [group.key]: id } };
  return spec.pebble === undefined
    ? spec
    : { ...spec, pebble: { ...spec.pebble, [group.key]: id } };
};

const partOf = (spec: IdenticonSpec, group: Group): string | undefined =>
  group.set === "companion"
    ? spec.companion[group.key]
    : group.set === "pebble"
      ? spec.pebble?.[group.key]
      : spec.professional[group.key];

const withoutPebble = ({ companion, professional }: IdenticonSpec): IdenticonSpec => ({
  companion,
  professional,
});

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
 * random goes back to the one drawn from its id. On the companion, Companion or Pebble chooses
 * whether a pebble shows in its place. On a phone it is a sheet from the bottom.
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
  const [lastPebble, setLastPebble] = useState<PebbleSpec>(() => spec?.pebble ?? drawPebble(seed));
  const pebble = look === "companion" ? draft.pebble : undefined;
  const randomize = () => {
    const key = `${seed}:${draws + 1}`;
    const next = drawIdenticon(key);
    setDraws(draws + 1);
    if (pebble !== undefined) {
      const drawn = { ...drawPebble(key), wear: pebble.wear };
      setLastPebble(drawn);
      setDraft({ ...draft, pebble: drawn });
      return;
    }
    setDraft(
      look === "professional"
        ? { ...draft, professional: next.professional }
        : { ...draft, companion: next.companion },
    );
  };
  const choose = (kind: "companion" | "pebble") => {
    if (kind === "pebble") setDraft({ ...draft, pebble: lastPebble });
    else {
      if (draft.pebble !== undefined) setLastPebble(draft.pebble);
      setDraft(withoutPebble(draft));
    }
  };
  const groups =
    look === "professional"
      ? professionalGroups(draft.professional.form)
      : pebble !== undefined
        ? PEBBLE_GROUPS
        : COMPANION_GROUPS;
  const changes =
    look === "professional" ? "professional icon" : pebble !== undefined ? "pebble" : "companion";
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
          Changes the {changes}; its {other} stays.
        </span>
      </div>
      {look === "companion" && (
        <OptionGroup
          label="Icon"
          options={[
            { value: "companion", label: "Companion" },
            { value: "pebble", label: "Pebble" },
          ]}
          value={pebble !== undefined ? "pebble" : "companion"}
          onChange={choose}
          disabled={busy}
        />
      )}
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
