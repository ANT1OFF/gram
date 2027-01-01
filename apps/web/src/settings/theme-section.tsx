import { derivePalette, type Palette, type SemanticColors } from "@gram/themes";
import { useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { ChoiceCheck } from "@/components/choice-check";
import { Button } from "@/components/ui/button";
import { useLayoutSync } from "@/lib/effects";
import { lazyPart } from "@/lib/lazy-part";
import { SEGMENT, SEGMENT_SLAB } from "@/lib/selection";
import { cn } from "@/lib/utils";
import { SegmentSlab } from "@/motion/segment-slab";
import { renderedPalette } from "@/theme/backdrop";
import { hostTheme } from "@/theme/host-theme";
import { useLookDefaults } from "@/theme/look-defaults";
import { useThemeStore } from "@/theme/store";
import { CONTRAST_PREFS, DENSITY_PREFS, MODE_PREFS, MOTION_PREFS } from "@/theme/theme";
import { switchTheme, type Point } from "@/theme/transition";

import { OPTION_GROUP, SEGMENT_ROOMY, SettingRow } from "./fields";
import { SettingDescription } from "./help-tip";
import { GradientPaletteControl, LookRows } from "./look-section";
import { paletteChoices, type PaletteChoice } from "./palette-choices";
import { SearchScope, useSettingSearch } from "./search-scope";
import { GROUP_TITLE, SettingsGroup } from "./settings-group";
import { useThemeAttributes, useThemePrefs } from "./use-theme-prefs";

function originOf(event: MouseEvent<HTMLElement>): Point {
  if (event.detail > 0) return { x: event.clientX, y: event.clientY };
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/** Mode, density, contrast and motion: the look's choices that take no colour. */
export function ThemeRows() {
  const prefs = useThemePrefs();
  return (
    <SettingsGroup
      label="Theme"
      description="Light or dark, and how much room and motion the app uses."
      keywords={["appearance"]}
      testId="theme-settings"
    >
      <Segmented
        label="Mode"
        description="Follow the system, or stay light or dark."
        keywords={["dark", "light", "theme"]}
        value={prefs.mode}
        options={MODE_PREFS}
        onSelect={(mode, event) => switchTheme({ mode }, originOf(event))}
      />
      <Segmented
        label="Density"
        description="How much room rows and controls take."
        keywords={["compact", "comfortable", "spacing"]}
        value={prefs.density}
        options={DENSITY_PREFS}
        onSelect={(density) => switchTheme({ density })}
      />
      <Segmented
        label="Contrast"
        description="System uses more contrast when the OS asks for it."
        keywords={["accessibility"]}
        value={prefs.contrast}
        options={CONTRAST_PREFS}
        onSelect={(contrast, event) => switchTheme({ contrast }, originOf(event))}
      />
      <Segmented
        label="Motion"
        description="System is full motion unless the OS asks for less."
        keywords={["animation", "reduced", "transitions"]}
        value={prefs.motion}
        options={MOTION_PREFS}
        onSelect={(motion) => switchTheme({ motion })}
      />
    </SettingsGroup>
  );
}

const paletteEditor = lazyPart(() => import("./palette-editor"));

const PALETTE_HINT = "Each has a light and a dark version; Mode picks which one shows.";
const PALETTE_EDITOR_KEYWORDS = ["custom palette", "edit palette", "colour", "color", "seed"];

/**
 * The palette grid, its editor, and the accent and background over the palette. `children` sit
 * under the grid.
 */
export function PaletteSections({ children }: { children?: ReactNode }) {
  const [editing, setEditing] = useState(false);
  const panel = paletteEditor.useModule(editing);
  const editor = useRef<HTMLDivElement>(null);
  const editColours = () => {
    editor.current?.scrollIntoView({ block: "nearest" });
    setEditing(true);
  };
  useLayoutSync(() => {
    if (editing && panel) editor.current?.scrollIntoView({ block: "nearest" });
  }, [editing, panel]);
  const [gradientEditing, setGradientEditing] = useState(false);
  return (
    <>
      <PaletteControls
        onEditColours={editColours}
        gradientEditing={gradientEditing}
        onEditGradient={() => setGradientEditing(!gradientEditing)}
      >
        {children}
      </PaletteControls>
      {editing && (
        <div ref={editor} className="flex flex-col gap-2">
          <SearchScope label="Edit colours" keywords={PALETTE_EDITOR_KEYWORDS}>
            {panel ? <panel.PaletteEditor /> : <span role="status">Loading colours…</span>}
          </SearchScope>
          <Button
            size="sm"
            variant="ghost"
            className="self-start"
            onClick={() => setEditing(false)}
          >
            Done editing colours
          </Button>
        </div>
      )}
      <LookSection editing={gradientEditing} />
    </>
  );
}

function LookSection({ editing }: { editing: boolean }) {
  const { prefs, attrs, palettes } = useThemeAttributes();
  return (
    <LookRows
      editing={editing}
      prefs={prefs}
      mode={attrs["data-mode"] === "light" ? "light" : "dark"}
      palette={renderedPalette(attrs, palettes)}
    />
  );
}

function PaletteControls({
  onEditColours,
  gradientEditing,
  onEditGradient,
  children,
}: {
  onEditColours: () => void;
  gradientEditing: boolean;
  onEditGradient: () => void;
  children?: ReactNode;
}) {
  const { prefs, attrs, palettes } = useThemeAttributes();
  const defaults = useLookDefaults();
  const customPalettes = useThemeStore((s) => s.customPalettes);
  const choices = paletteChoices(prefs.palette, customPalettes, hostTheme(), defaults?.palette);
  const shownMode = attrs["data-mode"];
  return (
    <SearchScope label="Palette" className="flex flex-col gap-5">
      <div className="grid gap-6 @3xl:grid-cols-2">
        <Control
          label="Palette"
          keywords={["theme", "colour", "color", "custom palette", "edit palette"]}
          hint={PALETTE_HINT}
          hintFirst
        >
          <div className="grid grid-cols-2 gap-2 @md:grid-cols-3">
            {choices.map((choice) => (
              <PaletteCard
                key={choice.id}
                choice={choice}
                palette={palettes.find((p) => p.id === shownHalf(choice, shownMode))}
                selected={
                  choice.ids.includes(prefs.palette) || choice.ids.includes(attrs["data-palette"])
                }
                onSelect={(event) =>
                  switchTheme({ palette: shownHalf(choice, attrs["data-mode"]) }, originOf(event))
                }
              />
            ))}
          </div>
          <Button size="xs" variant="ghost" className="self-start" onClick={onEditColours}>
            Edit colours…
          </Button>
        </Control>
        <GradientPaletteControl editing={gradientEditing} onEdit={onEditGradient} />
      </div>

      {children}
    </SearchScope>
  );
}

const shownHalf = (choice: PaletteChoice, mode: string) =>
  (mode === "light" ? choice.ids[0] : choice.ids.at(-1)) ?? choice.id;

function PaletteCard({
  choice,
  palette,
  selected,
  onSelect,
}: {
  choice: PaletteChoice;
  palette: Palette | undefined;
  selected: boolean;
  onSelect: (event: MouseEvent<HTMLElement>) => void;
}) {
  const colors = useMemo(
    () => (palette === undefined ? undefined : derivePalette(palette).colors),
    [palette],
  );
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      data-palette-choice={choice.id}
      className={cn(
        "flex flex-col gap-1.5 rounded-md border border-border p-1.5 text-left outline-none hover:bg-accent focus-visible:focus-ring",
        selected && "choice-selected hover:choice-selected",
      )}
    >
      {colors === undefined ? (
        <span aria-hidden className="flex h-3.5 overflow-hidden rounded-xs">
          {choice.swatch.map((hex, i) => (
            <span key={i} className="flex-1" style={{ backgroundColor: hex }} />
          ))}
        </span>
      ) : (
        <PaletteSample colors={colors} />
      )}
      <span className="flex items-center gap-1 px-0.5 text-body font-medium">
        {choice.name}
        <ChoiceCheck checked={selected} className="ml-auto" />
      </span>
      {choice.note && <span className="px-0.5 text-meta text-muted-foreground">{choice.note}</span>}
    </button>
  );
}

function SampleLine({ color, width }: { color: string; width: string }) {
  return <span className="block h-1 rounded-full" style={{ backgroundColor: color, width }} />;
}

function SampleDot({ color }: { color: string }) {
  return <span className="size-1 shrink-0 rounded-full" style={{ backgroundColor: color }} />;
}

function PaletteSample({ colors }: { colors: SemanticColors }) {
  return (
    <span
      aria-hidden
      data-testid="palette-sample"
      className="flex h-14 overflow-hidden rounded-xs border border-border"
      style={{ backgroundColor: colors["surface-2"] }}
    >
      <span
        className="flex w-[30%] flex-col gap-1 p-1"
        style={{ backgroundColor: colors["surface-1"] }}
      >
        <span
          className="flex items-center gap-0.5 rounded-2xs p-0.5"
          style={{ backgroundColor: colors.selection }}
        >
          <SampleDot color={colors["status-working"]} />
          <SampleLine color={colors.fg} width="70%" />
        </span>
        <span className="flex items-center gap-0.5 px-0.5">
          <SampleDot color={colors["status-needs-mark"]} />
          <SampleLine color={colors["fg-muted"]} width="60%" />
        </span>
        <span className="flex items-center gap-0.5 px-0.5">
          <SampleDot color={colors["fg-subtle"]} />
          <SampleLine color={colors["fg-muted"]} width="50%" />
        </span>
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1 p-1">
        <span
          className="ms-auto block h-2 w-3/5 rounded-2xs"
          style={{ backgroundColor: colors["surface-3"] }}
        />
        <SampleLine color={colors.fg} width="85%" />
        <SampleLine color={colors["fg-muted"]} width="65%" />
        <span className="mt-auto flex flex-col overflow-hidden rounded-2xs">
          <span
            className="flex h-2 items-center px-0.5"
            style={{ backgroundColor: colors["diff-add-bg"] }}
          >
            <SampleLine color={colors["diff-add-fg"]} width="70%" />
          </span>
          <span
            className="flex h-2 items-center px-0.5"
            style={{ backgroundColor: colors["diff-del-bg"] }}
          >
            <SampleLine color={colors["diff-del-fg"]} width="55%" />
          </span>
        </span>
      </span>
    </span>
  );
}

/** A block of choices under its own heading, found by Settings search. */
export function Control({
  label,
  hint,
  hintFirst = false,
  keywords,
  children,
}: {
  label: string;
  hint?: string;
  hintFirst?: boolean;
  keywords?: readonly string[];
  children: ReactNode;
}) {
  const search = useSettingSearch({ label, description: hint, keywords });
  return (
    <section {...search} className="flex flex-col gap-2">
      <h3 className={GROUP_TITLE}>{label}</h3>
      {hintFirst && hint && <SettingDescription>{hint}</SettingDescription>}
      {children}
      {!hintFirst && hint && <SettingDescription>{hint}</SettingDescription>}
    </section>
  );
}

/** One choice of a few, as a segmented row. */
export function Segmented<T extends string>({
  label,
  description,
  value,
  options,
  keywords,
  onSelect,
}: {
  label: string;
  description: string;
  value: T;
  options: readonly T[];
  keywords?: readonly string[];
  onSelect: (value: T, event: MouseEvent<HTMLElement>) => void;
}) {
  const slab = useId();
  return (
    <SettingRow label={label} description={description} {...(keywords ? { keywords } : {})}>
      <div role="group" aria-label={label} className={OPTION_GROUP}>
        {options.map((option) => (
          <Button
            key={option}
            size="sm"
            variant="ghost"
            aria-pressed={option === value}
            className={cn(SEGMENT, SEGMENT_ROOMY, "capitalize")}
            onClick={(event) => onSelect(option, event)}
          >
            {option === value && <SegmentSlab group={slab} className={SEGMENT_SLAB} />}
            {option}
          </Button>
        ))}
      </div>
    </SettingRow>
  );
}
