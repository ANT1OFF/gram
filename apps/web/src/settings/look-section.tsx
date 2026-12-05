import {
  ACCENTS,
  accentColor,
  CHART_SLOTS,
  chartColors,
  CUSTOM_GRADIENT_KEYS,
  customFrom,
  customGradient,
  DEFAULT_GRADIENT_TEXTURE,
  GRADIENT_CARDS,
  derivePalette,
  GRADIENT_TEXTURES,
  GRADIENTS,
  gradientAt,
  gradientCss,
  isGradientId,
  SURFACES_IDS,
  type AccentId,
  type CustomGradient,
  type Gradient,
  type Mode,
  type Palette,
  type SurfacesId,
  type GradientTexture,
} from "@gram/themes";
import { useId, useState, type ReactNode } from "react";

import { ChoiceCheck } from "@/components/choice-check";
import { Button } from "@/components/ui/button";
import { ColorField } from "@/components/ui/color-field";
import { SEGMENT, SEGMENT_SLAB } from "@/lib/selection";
import { cn } from "@/lib/utils";
import { SegmentSlab } from "@/motion/segment-slab";
import { gradientFor } from "@/theme/backdrop-gradient";
import { hostTheme } from "@/theme/host-theme";
import { shownGradientFor } from "@/theme/shown-gradient";
import { GRADIENT_PALETTES } from "@/theme/gradient-palettes";
import { themeStore, useThemeStore } from "@/theme/store";
import { lookById } from "@/theme/surface-looks";
import { lookGround } from "@/theme/surface-style";
import { renderedPalette } from "@/theme/backdrop";
import {
  formatChartColors,
  formatGradientColors,
  formatSurfaceStyles,
  parseChartColors,
  parseGradientColors,
  SIDEBAR_ICON_PREFS,
  SIDEBAR_PREFS,
  surfaceLook,
  type BackdropPref,
  type SidebarIconsPref,
  type SidebarPref,
  type ThemePrefs,
} from "@/theme/theme";
import { switchTheme } from "@/theme/transition";

import { OPTION_GROUP, SEGMENT_ROOMY, SettingRow, Toggle } from "./fields";
import { GROUP_TITLE, SettingsGroup } from "./settings-group";
import { SettingDescription } from "./help-tip";
import { useSettingSearch } from "./search-scope";
import { SurfaceStylesRow } from "./surface-styles";
import { useThemeAttributes } from "./use-theme-prefs";

const SURFACE_LABELS: Record<SurfacesId, string> = {
  solid: "Solid",
  frosted: "Frosted",
  clear: "See-through",
};
const SIDEBAR_LABELS: Record<SidebarPref, string> = { flush: "Straight", inset: "Rounded" };
const ICON_LABELS: Record<SidebarIconsPref, string> = { plain: "Plain", accent: "Accent" };

const CHOSEN = "ring-2 ring-foreground ring-offset-2 ring-offset-card";

const TEXTURE_LABELS: Record<GradientTexture, string> = {
  smooth: "Smooth",
  grain: "Fine grain",
  stipple: "Stipple",
  lines: "Fine lines",
  linen: "Linen",
};

const GRADIENT_KEY_LABELS: Record<keyof CustomGradient, string> = {
  top: "Top",
  middle: "Middle",
  bottom: "Bottom",
  glow: "Glow",
};

const setWithoutCrossfade = (patch: Partial<ThemePrefs>) => themeStore.getState().setTheme(patch);

export function LookRows({
  prefs,
  mode,
  palette,
  editing,
}: {
  prefs: ThemePrefs;
  mode: Mode;
  /** Whether the gradient's own settings show, opened from the gradient palettes' Edit. */
  editing: boolean;
  /** The palette rendered now, accent included; the gradient's depth and chart colours read it. */
  palette: Palette | undefined;
}) {
  const backdrop = prefs.backdrop ?? "off";
  const custom = parseGradientColors(prefs.gradientColors);
  const gradient = gradientFor(backdrop, custom);
  const shown = shownGradientFor(prefs, palette);
  return (
    <SettingsGroup
      label="Accent and background"
      description="An accent over the palette, the gradient behind the app, its surfaces and the sidebar."
      keywords={["appearance", "wallpaper"]}
      testId="look-settings"
    >
      <SettingRow
        label="Accent"
        description="Buttons, links, focus and the current place. Each has a light and a dark value."
        keywords={["colour", "color", "highlight"]}
      >
        <Accents value={prefs.accent} mode={mode} />
      </SettingRow>
      {editing && (
        <>
          <SettingRow
            label="Background gradient"
            description="A gradient behind the app, drawn for light and for dark."
            keywords={["wallpaper", "backdrop", "gradient", "colour", "color"]}
            testId="gradient-settings"
          >
            <Gradients value={backdrop} mode={mode} custom={custom} surfaces={prefs.surfaces} />
          </SettingRow>
          {gradient && (
            <>
              <Depth
                value={prefs.gradientDepth ?? "auto"}
                readable={shown?.readable ?? 0}
                shown={shown?.depth ?? 0}
              />
              <Toggle
                nested
                label="Colours from the gradient"
                description="Cards, quieter text and the accent take the gradient's colour."
                keywords={["match", "tint", "accent", "gradient"]}
                checked={prefs.gradientMatch ?? true}
                onChange={(gradientMatch) => switchTheme({ gradientMatch })}
                testId="gradient-match"
              />
              <Cards
                value={prefs.gradientCards}
                floor={shown?.cardsFloor ?? GRADIENT_CARDS.least}
              />
              <Choice
                label="Texture"
                description="A fine pattern over the gradient, or none. Grain keeps a long gradient from banding."
                keywords={["grain", "noise", "stipple", "lines", "linen", "pattern", "gradient"]}
                value={prefs.gradientTexture ?? DEFAULT_GRADIENT_TEXTURE}
                options={GRADIENT_TEXTURES}
                labels={TEXTURE_LABELS}
                onSelect={(gradientTexture) => switchTheme({ gradientTexture })}
              />
            </>
          )}
          {backdrop === "custom" && custom && <OwnGradient colors={custom} />}
          {backdrop !== "off" && (
            <Choice
              label="Surfaces"
              description={
                gradient
                  ? "How much of the gradient shows through the sidebar and the title bar."
                  : "How much of the background shows through cards, the sidebar and the title bar."
              }
              keywords={["transparency", "frosted", "glass", "see-through"]}
              value={prefs.surfaces ?? "solid"}
              options={SURFACES_IDS}
              labels={SURFACE_LABELS}
              onSelect={(surfaces) => switchTheme({ surfaces })}
            />
          )}
          <SurfaceStylesRow stored={prefs.surfaceStyles} palette={palette} shown={shown} />
        </>
      )}
      <ChartColors stored={prefs.chartColors} palette={shown?.palette ?? palette} />
      <Choice
        label="Sidebar"
        description="Flush with the window's edges, or a panel with round corners set in from them."
        keywords={["corners", "inset", "round"]}
        value={prefs.sidebar ?? "flush"}
        options={SIDEBAR_PREFS}
        labels={SIDEBAR_LABELS}
        onSelect={(sidebar) => switchTheme({ sidebar })}
      />
      <Choice
        label="Sidebar icons"
        description="In their row's colour, or all in the accent."
        keywords={["icon colour", "icon color"]}
        value={prefs.sidebarIcons ?? "plain"}
        options={SIDEBAR_ICON_PREFS}
        labels={ICON_LABELS}
        onSelect={(sidebarIcons) => switchTheme({ sidebarIcons })}
      />
    </SettingsGroup>
  );
}

const PREVIEW_DEPTH = 0.15;

const tileCss = (gradient: Gradient, mode: Mode) =>
  gradientCss(gradientAt(gradient, mode, gradient.mode === mode ? 0.6 : 0.4));

function Gradients({
  value,
  mode,
  custom,
  surfaces,
}: {
  value: BackdropPref;
  mode: Mode;
  custom: CustomGradient | undefined;
  surfaces: SurfacesId | undefined;
}) {
  const tile = "h-10 w-16 rounded-md border border-border-subtle";
  const startFrom = isGradientId(value) ? GRADIENTS.find((one) => one.id === value) : undefined;
  const own = custom ?? customFrom(startFrom ?? GRADIENTS[0]);
  return (
    <Radios label="Background gradient">
      <Radio
        label="None"
        checked={!isGradientId(value) && value !== "custom"}
        onSelect={() => switchTheme({ backdrop: "off" })}
        className={cn(tile, "grid place-items-center text-meta text-muted-foreground")}
      >
        None
      </Radio>
      {GRADIENTS.map((gradient) => (
        <Radio
          key={gradient.id}
          label={gradient.name}
          checked={value === gradient.id}
          onSelect={() => switchTheme({ backdrop: gradient.id, surfaces: surfaces ?? "frosted" })}
          className={tile}
          style={{ background: tileCss(gradient, mode) }}
        />
      ))}
      <Radio
        label="Your own"
        checked={value === "custom"}
        onSelect={() =>
          switchTheme({
            backdrop: "custom",
            gradientColors: formatGradientColors(own),
            surfaces: surfaces ?? "frosted",
          })
        }
        className={cn(tile, "grid place-items-center text-meta text-foreground")}
        style={{ background: tileCss(customGradient(own), mode) }}
      >
        <span aria-hidden className="rounded-sm bg-card/80 px-1">
          Own
        </span>
      </Radio>
    </Radios>
  );
}

/** Appearance's gradient palettes beside the palettes, and the Edit that opens their settings. */
export function GradientPaletteControl({
  editing,
  onEdit,
}: {
  editing: boolean;
  onEdit: () => void;
}) {
  const { prefs, attrs, palettes } = useThemeAttributes();
  const search = useSettingSearch({
    label: "Gradient palette",
    description: GRADIENT_PALETTE_HINT,
    keywords: ["gradient", "background", "glass", "surfaces", "sidebar", "top bar", "look"],
  });
  return (
    <section {...search} className="flex flex-col gap-2">
      <h3 className={GROUP_TITLE}>Gradient palette</h3>
      <SettingDescription>{GRADIENT_PALETTE_HINT}</SettingDescription>
      <GradientPaletteCards
        prefs={prefs}
        mode={attrs["data-mode"] === "light" ? "light" : "dark"}
        palette={renderedPalette(attrs, palettes)}
      />
      <Button
        size="xs"
        variant="ghost"
        className="self-start"
        aria-expanded={editing}
        onClick={onEdit}
      >
        {editing ? "Done editing gradient" : "Edit gradient…"}
      </Button>
    </section>
  );
}

const GRADIENT_PALETTE_HINT = "A gradient with a sidebar, top bar and cards made for it.";

const NO_GRADIENT_SWATCH =
  "repeating-linear-gradient(135deg, var(--surface-2) 0 6px, var(--surface-3) 6px 12px)";

function GradientPaletteCards({
  prefs,
  mode,
  palette,
}: {
  prefs: ThemePrefs;
  mode: Mode;
  palette: Palette | undefined;
}) {
  const saved = useThemeStore((state) => state.surfacePresets).filter((one) => one.backdrop);
  const tile = (gradientId: string | undefined, lookId: string | undefined) => {
    const gradient = GRADIENTS.find((one) => one.id === gradientId);
    if (!gradient) return NO_GRADIENT_SWATCH;
    const made = palette
      ? lookById(lookId)?.make(
          lookGround(palette, { gradient: gradientAt(gradient, mode, PREVIEW_DEPTH), palette }),
        )
      : undefined;
    const rail = made?.sidebar.color;
    const back = tileCss(gradient, mode);
    return rail ? `linear-gradient(to right, ${rail} 0 26%, transparent 26%), ${back}` : back;
  };
  const backdrop = prefs.backdrop ?? "off";
  const off = !isGradientId(backdrop) && backdrop !== "custom";
  const cards = [
    {
      key: "none",
      name: "None",
      checked: off,
      background: NO_GRADIENT_SWATCH,
      pick: () => switchTheme({ backdrop: "off", surfaceStyles: "" }),
    },
    ...GRADIENT_PALETTES.map((one) => {
      const styles = formatSurfaceStyles({}, one.look);
      return {
        key: one.id,
        name: one.name,
        checked: backdrop === one.gradient && prefs.surfaceStyles === styles,
        background: tile(one.gradient, one.look),
        pick: () =>
          switchTheme({
            backdrop: one.gradient,
            surfaceStyles: styles,
            surfaces: "frosted",
            gradientMatch: true,
          }),
      };
    }),
    ...saved.map((one) => ({
      key: `own-${one.name}`,
      name: one.name,
      checked: backdrop === one.backdrop && prefs.surfaceStyles === one.styles,
      background: tile(one.backdrop, surfaceLook(one.styles)),
      pick: () =>
        switchTheme({
          ...(one.backdrop ? { backdrop: one.backdrop } : {}),
          surfaceStyles: one.styles,
          surfaces: "frosted",
        }),
    })),
  ];
  return (
    <div className="grid grid-cols-2 gap-2 @md:grid-cols-3" data-testid="gradient-palettes">
      {cards.map((card) => (
        <button
          key={card.key}
          type="button"
          aria-pressed={card.checked}
          onClick={card.pick}
          className={cn(
            "flex flex-col gap-1.5 rounded-md border border-border p-1.5 text-left outline-none hover:bg-accent focus-visible:focus-ring",
            card.checked && "choice-selected hover:choice-selected",
          )}
        >
          <span
            aria-hidden
            className="block h-14 overflow-hidden rounded-xs border border-border"
            style={{ background: card.background }}
          />
          <span className="flex items-center gap-1 px-0.5 text-body font-medium">
            <span className="truncate">{card.name}</span>
            <ChoiceCheck checked={card.checked} className="ml-auto" />
          </span>
        </button>
      ))}
    </div>
  );
}

function Depth({
  value,
  readable,
  shown,
}: {
  value: number | "auto";
  readable: number;
  shown: number;
}) {
  const id = useId();
  const percent = Math.round(shown * 100);
  const auto = value === "auto";
  return (
    <SettingRow
      nested
      label="Depth"
      description={
        readable >= 1
          ? "How much of its own light and dark shows. Text reads at any depth."
          : `How much of its own light and dark shows. Past ${Math.round(readable * 100)}%, its far end eases so text reads.`
      }
      keywords={["strength", "intensity", "contrast", "gradient"]}
      htmlFor={id}
      testId="gradient-depth"
      {...(auto ? {} : { onReset: () => switchTheme({ gradientDepth: "auto" }) })}
    >
      <div className="flex items-center gap-3">
        <input
          id={id}
          type="range"
          min={0}
          max={100}
          step={1}
          value={percent}
          aria-valuetext={`${percent} %${auto ? ", automatic" : ""}`}
          className="w-36 accent-primary"
          onChange={(event) => setWithoutCrossfade({ gradientDepth: Number(event.target.value) })}
        />
        <span className="w-16 text-right text-meta text-muted-foreground tabular-nums">
          {auto ? `Auto ${percent}%` : `${percent}%`}
        </span>
      </div>
    </SettingRow>
  );
}

function Cards({ value, floor }: { value: number | undefined; floor: number }) {
  const id = useId();
  const percent = Math.max(floor, value ?? GRADIENT_CARDS.default);
  return (
    <SettingRow
      nested
      label="Cards"
      description={`From see-through to solid over the gradient. Text on them needs at least ${floor}%.`}
      keywords={["card", "opacity", "solid", "see-through", "transparent", "panel", "gradient"]}
      htmlFor={id}
      testId="gradient-cards"
      {...(value === undefined
        ? {}
        : { onReset: () => switchTheme({ gradientCards: GRADIENT_CARDS.default }) })}
    >
      <div className="flex items-center gap-3">
        <input
          id={id}
          type="range"
          min={GRADIENT_CARDS.least}
          max={GRADIENT_CARDS.most}
          step={1}
          value={percent}
          aria-valuetext={`${percent} % solid`}
          className="w-36 accent-primary"
          onChange={(event) => setWithoutCrossfade({ gradientCards: Number(event.target.value) })}
        />
        <span className="w-16 text-right text-meta text-muted-foreground tabular-nums">
          {percent}%
        </span>
      </div>
    </SettingRow>
  );
}

function OwnGradient({ colors }: { colors: CustomGradient }) {
  return (
    <SettingRow
      nested
      label="Your gradient"
      description="Its colours top to bottom, and a glow low on the right."
      keywords={["custom gradient", "own gradient", "colour", "color"]}
      testId="gradient-own"
      detail={
        <div className="grid gap-3 @min-[36rem]/row:grid-cols-2">
          {CUSTOM_GRADIENT_KEYS.map((key) => (
            <div key={key} className="flex items-center gap-3 text-meta text-muted-foreground">
              <span className="w-14">{GRADIENT_KEY_LABELS[key]}</span>
              <ColorField
                label={`Gradient ${GRADIENT_KEY_LABELS[key].toLowerCase()}`}
                value={colors[key]}
                onChange={(color) =>
                  setWithoutCrossfade({
                    gradientColors: formatGradientColors({ ...colors, [key]: color }),
                  })
                }
              />
            </div>
          ))}
        </div>
      }
    />
  );
}

function ChartColors({
  stored,
  palette,
}: {
  stored: string | undefined;
  palette: Palette | undefined;
}) {
  const chosen = parseChartColors(stored);
  const [open, setOpen] = useState(false);
  if (!palette) return null;
  const colors = chartColors(
    palette.mode,
    derivePalette(palette).colors.accent,
    chosen,
    hostTheme()?.chart?.[palette.mode],
  );
  const set = (slot: number, color: string | null) => {
    const next = [...chosen];
    next[slot] = color;
    setWithoutCrossfade({ chartColors: formatChartColors(next) });
  };
  return (
    <SettingRow
      label="Chart colours"
      description="Series colours for charts in apps that embed Gram. The first follows the accent."
      keywords={["graph", "chart", "series", "data", "colour", "color", "dashboard"]}
      testId="chart-colors"
      {...(chosen.some(Boolean) ? { onReset: () => switchTheme({ chartColors: "" }) } : {})}
      detail={
        open ? (
          <div className="grid gap-3 @min-[36rem]/row:grid-cols-2">
            {colors.map((color, slot) => (
              <div key={slot} className="flex items-center gap-3 text-meta text-muted-foreground">
                <span className="w-14 tabular-nums">Series {slot + 1}</span>
                <ColorField
                  label={`Chart colour ${slot + 1}`}
                  value={color}
                  onChange={(next) => set(slot, next)}
                />
                {chosen[slot] && (
                  <Button size="sm" variant="ghost" onClick={() => set(slot, null)}>
                    Default
                  </Button>
                )}
              </div>
            ))}
          </div>
        ) : undefined
      }
    >
      <div className="flex items-center gap-2">
        <div className="flex overflow-hidden rounded-md border border-border-subtle" aria-hidden>
          {colors.slice(0, CHART_SLOTS).map((color, slot) => (
            <span key={slot} className="block h-6 w-4" style={{ background: color }} />
          ))}
        </div>
        <Button size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Done" : "Customise"}
        </Button>
      </div>
    </SettingRow>
  );
}

function Accents({ value, mode }: { value: AccentId | "palette" | undefined; mode: Mode }) {
  return (
    <Radios label="Accent">
      <Radio
        label="The palette's own"
        checked={value === undefined || value === "palette"}
        onSelect={() => switchTheme({ accent: "palette" })}
        className="size-6 rounded-full border border-dashed border-border-strong"
      />
      {ACCENTS.map((accent) => (
        <Radio
          key={accent.id}
          label={accent.name}
          checked={value === accent.id}
          onSelect={() => switchTheme({ accent: accent.id })}
          className="size-6 rounded-full shadow-[inset_0_0_0_1px_var(--border-subtle)]"
          style={{ background: accentColor(accent.id, mode) }}
        />
      ))}
    </Radios>
  );
}

function Radios({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap justify-end gap-2">
      {children}
    </div>
  );
}

function Radio({
  label,
  checked,
  onSelect,
  className,
  style,
  children,
}: {
  label: string;
  checked: boolean;
  onSelect: () => void;
  className: string;
  style?: { background: string };
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-label={label}
      title={label}
      onClick={onSelect}
      className={cn(className, "outline-none focus-visible:focus-ring", checked && CHOSEN)}
      {...(style ? { style } : {})}
    >
      {children}
    </button>
  );
}

function Choice<T extends string>({
  label,
  description,
  keywords,
  value,
  options,
  labels,
  onSelect,
}: {
  label: string;
  description: string;
  keywords: readonly string[];
  value: T;
  options: readonly T[];
  labels: Record<T, string>;
  onSelect: (value: T) => void;
}) {
  const slab = useId();
  return (
    <SettingRow label={label} description={description} keywords={keywords}>
      <div role="group" aria-label={label} className={OPTION_GROUP}>
        {options.map((option) => (
          <Button
            key={option}
            size="sm"
            variant="ghost"
            aria-pressed={option === value}
            className={cn(SEGMENT, SEGMENT_ROOMY)}
            onClick={() => onSelect(option)}
          >
            {option === value && <SegmentSlab group={slab} className={SEGMENT_SLAB} />}
            {labels[option]}
          </Button>
        ))}
      </div>
    </SettingRow>
  );
}
