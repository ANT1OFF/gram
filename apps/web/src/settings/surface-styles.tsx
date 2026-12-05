import { composite, contrastRatio, derivePalette, isGradientId, type Palette } from "@gram/themes";
import { XIcon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { ColorField } from "@/components/ui/color-field";
import { Input } from "@/components/ui/input";
import type { ShownGradient } from "@/theme/backdrop-gradient";
import { themeStore, useThemeStore } from "@/theme/store";
import { lookById, SURFACE_LOOKS } from "@/theme/surface-looks";
import { effectiveSurfaces, lookGround, textOn } from "@/theme/surface-style";
import {
  formatSurfaceStyles,
  parseSurfaceStyles,
  SURFACE_BLUR,
  SURFACE_PARTS,
  SURFACE_PRESETS_MOST,
  surfaceLook,
  type SurfacePreset,
  type SurfacePart,
  type SurfaceStyle,
  type SurfaceStyles,
} from "@/theme/theme";
import { switchTheme } from "@/theme/transition";

import { SettingRow } from "./fields";

/** The top bar follows the sidebar, so the two bars are edited as one. */
const EDITED_PARTS = ["card", "sidebar"] as const satisfies readonly SurfacePart[];

const PART_LABELS: Record<SurfacePart, string> = {
  card: "Cards",
  sidebar: "Sidebar and top bar",
  topbar: "Top bar",
};

const PART_FILL: Record<SurfacePart, "surface-1" | "surface-3"> = {
  card: "surface-3",
  sidebar: "surface-1",
  topbar: "surface-1",
};

type Patch = { color?: string | null; opacity?: number | null; blur?: number | null };

const patched = (style: SurfaceStyle | undefined, patch: Patch): SurfaceStyle => {
  const next: SurfaceStyle = { ...style };
  if (patch.color === null) delete next.color;
  else if (patch.color !== undefined) next.color = patch.color;
  if (patch.opacity === null) delete next.opacity;
  else if (patch.opacity !== undefined) next.opacity = patch.opacity;
  if (patch.blur === null) delete next.blur;
  else if (patch.blur !== undefined) next.blur = patch.blur;
  return next;
};

const save = (styles: SurfaceStyles, look: string | undefined) =>
  themeStore.getState().setTheme({ surfaceStyles: formatSurfaceStyles(styles, look) });

/** Settings → Appearance: a colour, an opacity and a blur for cards, the sidebar and the top bar. */
export function SurfaceStylesRow({
  stored,
  palette,
  shown,
}: {
  stored: string | undefined;
  palette: Palette | undefined;
  shown: ShownGradient | undefined;
}) {
  if (!palette) return null;
  const effective = effectiveSurfaces(stored, palette, shown);
  const { colors } = derivePalette(shown?.palette ?? palette);
  const fills = SURFACE_PARTS.map((part) => effective[part]?.color ?? colors[PART_FILL[part]]);
  return (
    <SettingRow
      label="Surface colours"
      description="Colour, opacity and blur for cards, the sidebar and the top bar."
      keywords={[
        "card",
        "sidebar",
        "top bar",
        "title bar",
        "opacity",
        "blur",
        "colour",
        "color",
        "transparency",
        "preset",
        "tuner",
      ]}
      testId="surface-styles"
      {...(stored ? { onReset: () => switchTheme({ surfaceStyles: "" }) } : {})}
      detail={<SurfaceEditor stored={stored} palette={palette} shown={shown} />}
    >
      <div className="flex items-center gap-2">
        <div className="flex overflow-hidden rounded-md border border-border-subtle" aria-hidden>
          {fills.map((fill, index) => (
            <span key={index} className="block h-6 w-5" style={{ background: fill }} />
          ))}
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => themeStore.getState().setSurfaceTuner(true)}
          data-testid="surface-tuner-open"
        >
          Tune over the app
        </Button>
      </div>
    </SettingRow>
  );
}

/**
 * The surface controls: a built-in look to start from, saved sets to put back or add to, then each
 * part's colour, opacity and blur. Every change applies at once, here and in the floating tuner.
 */
export function SurfaceEditor({
  stored,
  palette,
  shown,
}: {
  stored: string | undefined;
  palette: Palette;
  shown: ShownGradient | undefined;
}) {
  const own = parseSurfaceStyles(stored);
  const look = surfaceLook(stored);
  const effective = effectiveSurfaces(stored, palette, shown);
  const drawn = shown?.palette ?? palette;
  const { colors } = derivePalette(drawn);
  const set = (part: SurfacePart, patch: Patch) =>
    save({ ...own, [part]: patched(own[part], patch) }, look);
  return (
    <div className="flex flex-col gap-4">
      <SurfaceLooks current={look} palette={palette} shown={shown} />
      <SurfacePresets stored={stored ?? ""} />
      {EDITED_PARTS.map((part) => (
        <Part
          key={part}
          part={part}
          style={effective[part] ?? {}}
          own={own[part] ?? {}}
          fill={effective[part]?.color ?? colors[PART_FILL[part]]}
          palette={drawn}
          onChange={(patch) => set(part, patch)}
        />
      ))}
    </div>
  );
}

/**
 * The built-in looks, each drawn for this palette and gradient: picking one starts the parts from
 * it and clears the person's own values; None leaves only theirs.
 */
function SurfaceLooks({
  current,
  palette,
  shown,
}: {
  current: string | undefined;
  palette: Palette;
  shown: ShownGradient | undefined;
}) {
  const ground = lookGround(palette, shown);
  const chosen = lookById(current)?.id;
  return (
    <div
      className="flex flex-col gap-2 text-meta text-muted-foreground"
      data-testid="surface-looks"
    >
      <span className="font-medium text-foreground">Looks</span>
      <div role="group" aria-label="Surface looks" className="grid grid-cols-3 gap-1.5">
        <LookButton
          name="None"
          hint="Gram's own surfaces, with only your changes."
          pressed={chosen === undefined}
          stripes={[ground.surface1, ground.surface1, ground.surface3]}
          onPick={() => save({}, undefined)}
        />
        {SURFACE_LOOKS.map((look) => {
          const made = look.make(ground);
          return (
            <LookButton
              key={look.id}
              name={look.name}
              hint={look.hint}
              pressed={chosen === look.id}
              stripes={[made.sidebar, made.sidebar, made.card].map((style, index) =>
                composite(
                  style.color ?? ground.surface1,
                  (style.opacity ?? 100) / 100,
                  index === 2 ? ground.middle : ground.top,
                ),
              )}
              onPick={() => save({}, look.id)}
            />
          );
        })}
      </div>
    </div>
  );
}

function LookButton({
  name,
  hint,
  pressed,
  stripes,
  onPick,
}: {
  name: string;
  hint: string;
  pressed: boolean;
  stripes: readonly string[];
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      title={hint}
      aria-pressed={pressed}
      aria-description={hint}
      onClick={onPick}
      className="flex items-center gap-2 rounded-md border border-border px-1.5 py-1 text-start text-foreground outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:border-foreground aria-pressed:bg-accent"
    >
      <span
        aria-hidden
        className="flex h-5 shrink-0 overflow-hidden rounded-sm border border-border-subtle"
      >
        {stripes.map((stripe, index) => (
          <span key={index} className="block h-full w-2" style={{ background: stripe }} />
        ))}
      </span>
      <span className="truncate">{name}</span>
    </button>
  );
}

const keep = (next: SurfacePreset[]) => themeStore.getState().setSurfacePresets(next);

/** The person's saved surface sets: one click puts one back; the current one saves under a name. */
function SurfacePresets({ stored }: { stored: string }) {
  const presets = useThemeStore((state) => state.surfacePresets);
  const backdrop = useThemeStore((state) => state.backdrop);
  const [name, setName] = useState("");
  const trimmed = name.trim();
  const add = () => {
    if (!trimmed) return;
    const rest = presets.filter((preset) => preset.name !== trimmed);
    keep(
      [
        ...rest,
        { name: trimmed, styles: stored, ...(isGradientId(backdrop) ? { backdrop } : {}) },
      ].slice(-SURFACE_PRESETS_MOST),
    );
    setName("");
  };
  return (
    <div
      className="flex flex-col gap-2 text-meta text-muted-foreground"
      data-testid="surface-presets"
    >
      <span className="font-medium text-foreground">Saved sets</span>
      {presets.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {presets.map((preset) => (
            <li
              key={preset.name}
              className="flex items-center overflow-hidden rounded-md border border-border"
            >
              <button
                type="button"
                aria-pressed={preset.styles === stored}
                onClick={() =>
                  switchTheme({
                    surfaceStyles: preset.styles,
                    ...(preset.backdrop ? { backdrop: preset.backdrop } : {}),
                  })
                }
                className="px-2 py-1 text-foreground outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:bg-accent aria-pressed:font-medium"
              >
                {preset.name}
              </button>
              <button
                type="button"
                aria-label={`Remove ${preset.name}`}
                onClick={() => keep(presets.filter((other) => other.name !== preset.name))}
                className="border-s border-border px-1.5 py-1 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <XIcon aria-hidden className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <span>None yet. Tune the parts below, then save them under a name.</span>
      )}
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <Input
          value={name}
          maxLength={40}
          placeholder="Name this set"
          aria-label="Name for the current surface set"
          onChange={(event) => setName(event.target.value)}
          className="w-44"
        />
        <Button size="sm" variant="outline" type="submit" disabled={!trimmed}>
          {presets.some((preset) => preset.name === trimmed) ? "Replace" : "Save current"}
        </Button>
      </form>
    </div>
  );
}

function Part({
  part,
  style,
  own,
  fill,
  palette,
  onChange,
}: {
  part: SurfacePart;
  style: SurfaceStyle;
  own: SurfaceStyle;
  fill: string;
  palette: Palette;
  onChange: (patch: Patch) => void;
}) {
  const label = PART_LABELS[part];
  const ratio = contrastRatio(textOn(fill, palette).fg, fill);
  return (
    <fieldset
      className="flex flex-col gap-2 text-meta text-muted-foreground"
      data-testid={`surface-${part}`}
    >
      <legend className="pb-1 font-medium text-foreground">{label}</legend>
      <div className="flex flex-wrap items-center gap-3">
        <span className="w-16">Colour</span>
        <ColorField
          label={`${label} colour`}
          value={fill}
          onChange={(color) => onChange({ color })}
        />
        <span className="tabular-nums">Text {ratio.toFixed(1)}:1</span>
        {own.color && (
          <Button size="sm" variant="ghost" onClick={() => onChange({ color: null })}>
            Default
          </Button>
        )}
      </div>
      <Slider
        label="Opacity"
        name={`${label} opacity`}
        value={style.opacity}
        own={own.opacity !== undefined}
        least={0}
        most={100}
        fallback={100}
        unit="%"
        onChange={(opacity) => onChange({ opacity })}
      />
      <Slider
        label="Blur"
        name={`${label} blur`}
        value={style.blur}
        own={own.blur !== undefined}
        least={SURFACE_BLUR.least}
        most={SURFACE_BLUR.most}
        fallback={SURFACE_BLUR.least}
        unit="px"
        onChange={(blur) => onChange({ blur })}
      />
    </fieldset>
  );
}

function Slider({
  label,
  name,
  value,
  own,
  least,
  most,
  fallback,
  unit,
  onChange,
}: {
  label: string;
  name: string;
  value: number | undefined;
  own: boolean;
  least: number;
  most: number;
  fallback: number;
  unit: string;
  onChange: (value: number | null) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label htmlFor={id} className="w-16">
        {label}
      </label>
      <input
        id={id}
        type="range"
        min={least}
        max={most}
        step={1}
        value={value ?? fallback}
        aria-label={name}
        aria-valuetext={value === undefined ? "Default" : `${value} ${unit}`}
        className="w-40 accent-primary"
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="w-16 tabular-nums">
        {value === undefined ? "Default" : `${value}${unit}`}
      </span>
      {own && (
        <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
          Default
        </Button>
      )}
    </div>
  );
}
