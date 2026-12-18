import { useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DialogShell } from "@/thread/dialog-shell";

import { Identicon, type IdenticonState } from "./identicon";
import { drawIdenticon, IDENTICON_PARTS, type IdenticonSpec } from "./spec";

export interface IdenticonMakerProps {
  /** Whether it shows; it stays mounted and plays its closing fade. */
  open: boolean;
  /** The dialog's title, e.g. "PR reviewer's icon". */
  title: string;
  seed: string;
  /** The spec saved for it now, if anyone picked one; left out, the one drawn from `seed`. */
  spec: IdenticonSpec | undefined;
  /** While a save or a reset is under way: its buttons wait. */
  busy?: boolean;
  /** Why the last save or reset failed, in words. */
  error?: string | undefined;
  onSave: (spec: IdenticonSpec) => void;
  /** Given while a picked spec is saved: Reset to random, back to the one drawn from `seed`. */
  onReset?: (() => void) | undefined;
  onClose: () => void;
}

const GROUPS: readonly { key: keyof IdenticonSpec; label: string }[] = [
  { key: "shape", label: "Shape" },
  { key: "eyes", label: "Eyes" },
  { key: "sizing", label: "Eye sizes" },
  { key: "hue", label: "Colour" },
  { key: "wear", label: "Wear" },
];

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
 * Change an entity's icon: Randomize (which keeps what it wears), then a thumbnail per part, with
 * the icon at its sizes and in its states above. Save keeps it; Reset to random goes back to the
 * one drawn from its id. On a phone it is a sheet from the bottom.
 */
export function IdenticonMaker({
  open,
  title,
  seed,
  spec,
  busy = false,
  error,
  onSave,
  onReset,
  onClose,
}: IdenticonMakerProps) {
  const [draft, setDraft] = useState<IdenticonSpec>(() => spec ?? drawIdenticon(seed));
  const [draws, setDraws] = useState(0);
  const randomize = () => {
    setDraws(draws + 1);
    setDraft({ ...drawIdenticon(`${seed}:${draws + 1}`), wear: draft.wear });
  };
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
          Draws a new shape, eyes and colour; what it wears stays.
        </span>
      </div>
      <div className="flex flex-wrap items-end justify-center gap-x-7 gap-y-4 rounded-lg bg-muted px-4 pt-4 pb-3">
        <div className="flex items-end gap-3.5">
          {SIZES.map((size) => (
            <figure key={size} className="m-0 flex flex-col items-center gap-1">
              <Identicon seed={seed} spec={draft} size={size} />
              <figcaption className="text-caption text-muted-foreground">{size}</figcaption>
            </figure>
          ))}
        </div>
        <div className="flex items-end gap-3.5">
          {POSES.map(([state, words]) => (
            <figure key={words} className="m-0 flex flex-col items-center gap-1">
              <Identicon seed={seed} spec={draft} size={32} state={state} />
              <figcaption className="text-caption text-muted-foreground">{words}</figcaption>
            </figure>
          ))}
        </div>
      </div>
      {GROUPS.map((group) => (
        <fieldset
          key={group.key}
          className="m-0 flex min-w-0 flex-col gap-2 border-0 border-t border-edge p-0 pt-3"
        >
          <legend className="pb-1 text-meta font-medium">{group.label}</legend>
          <div className="flex flex-wrap gap-1.5">
            {IDENTICON_PARTS[group.key].map((id) => {
              const pressed = draft[group.key] === id;
              const next = { ...draft, [group.key]: id };
              return (
                <button
                  key={id}
                  type="button"
                  title={id}
                  aria-label={`${group.label}: ${id}`}
                  aria-pressed={pressed}
                  disabled={busy}
                  onClick={() => setDraft(next)}
                  className={cn(
                    "grid size-11.5 cursor-pointer place-items-center rounded-lg border border-edge bg-background p-0 outline-none focus-visible:focus-ring",
                    pressed && "border-transparent ring-2 ring-focus",
                  )}
                >
                  <Identicon seed={seed} spec={next} size={36} />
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
