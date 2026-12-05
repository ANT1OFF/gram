import { contrastRatio, derivePalette, type Palette } from "@gram/themes";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { ColorField } from "@/components/ui/color-field";
import type { ShownGradient } from "@/theme/backdrop-gradient";
import { themeStore } from "@/theme/store";
import { effectiveSurfaces, textOn } from "@/theme/surface-style";
import {
  formatSurfaceStyles,
  parseSurfaceStyles,
  SURFACE_BLUR,
  SURFACE_PARTS,
  surfacesTuned,
  type SurfacePart,
  type SurfaceStyle,
  type SurfaceStyles,
} from "@/theme/theme";
import { switchTheme } from "@/theme/transition";

import { SettingRow, Toggle } from "./fields";

const PART_LABELS: Record<SurfacePart, string> = {
  card: "Cards",
  sidebar: "Sidebar",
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

const save = (styles: SurfaceStyles, tuned: boolean) =>
  themeStore.getState().setTheme({ surfaceStyles: formatSurfaceStyles(styles, tuned) });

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
  const [open, setOpen] = useState(false);
  if (!palette) return null;
  const own = parseSurfaceStyles(stored);
  const tuned = surfacesTuned(stored);
  const effective = effectiveSurfaces(stored, shown);
  const drawn = shown?.palette ?? palette;
  const { colors } = derivePalette(drawn);
  const set = (part: SurfacePart, patch: Patch) =>
    save({ ...own, [part]: patched(own[part], patch) }, tuned);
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
      ]}
      testId="surface-styles"
      {...(stored ? { onReset: () => switchTheme({ surfaceStyles: "" }) } : {})}
      detail={
        open ? (
          <div className="flex flex-col gap-4">
            {shown && (
              <Toggle
                nested
                label="Tuned to the gradient"
                description="A set made for each gradient, light and dark. Yours goes on top."
                checked={tuned}
                onChange={(next) => save(own, next)}
                testId="surfaces-tuned"
              />
            )}
            {SURFACE_PARTS.map((part, index) => (
              <Part
                key={part}
                part={part}
                style={effective[part] ?? {}}
                own={own[part] ?? {}}
                fill={fills[index] ?? colors[PART_FILL[part]]}
                palette={drawn}
                onChange={(patch) => set(part, patch)}
              />
            ))}
          </div>
        ) : undefined
      }
    >
      <div className="flex items-center gap-2">
        <div className="flex overflow-hidden rounded-md border border-border-subtle" aria-hidden>
          {fills.map((fill, index) => (
            <span key={index} className="block h-6 w-5" style={{ background: fill }} />
          ))}
        </div>
        <Button size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Done" : "Customise"}
        </Button>
      </div>
    </SettingRow>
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
