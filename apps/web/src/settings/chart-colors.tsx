import {
  CHART_COLORS,
  CHART_SLOTS,
  CHART_TEMPLATES,
  chartColors,
  derivePalette,
  type Mode,
  type Palette,
} from "@gram/themes";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { ColorField } from "@/components/ui/color-field";
import { hostTheme } from "@/theme/host-theme";
import { themeStore } from "@/theme/store";
import { formatChartColors, parseChartColors, type ThemePrefs } from "@/theme/theme";
import { switchTheme } from "@/theme/transition";

import { SettingRow } from "./fields";

const setWithoutCrossfade = (patch: Partial<ThemePrefs>) => themeStore.getState().setTheme(patch);

function ChartTemplates({ stored, mode }: { stored: string; mode: Mode }) {
  return (
    <div
      className="flex flex-col gap-2 text-meta text-muted-foreground"
      data-testid="chart-templates"
    >
      <span className="font-medium text-foreground">Templates</span>
      <div
        role="group"
        aria-label="Chart colour templates"
        className="grid gap-1.5 @min-[36rem]/row:grid-cols-3"
      >
        <ChartTemplate
          name="Gram's own"
          hint="The accent first, then Gram's eight for this mode."
          colors={["var(--accent)", ...CHART_COLORS[mode]]}
          pressed={stored === ""}
          onPick={() => switchTheme({ chartColors: "" })}
        />
        {CHART_TEMPLATES.map((template) => {
          const value = formatChartColors(template.colors);
          return (
            <ChartTemplate
              key={template.name}
              name={template.name}
              hint={template.hint}
              colors={template.colors}
              pressed={stored === value}
              onPick={() => switchTheme({ chartColors: value })}
            />
          );
        })}
      </div>
    </div>
  );
}

function ChartTemplate({
  name,
  hint,
  colors,
  pressed,
  onPick,
}: {
  name: string;
  hint: string;
  colors: readonly string[];
  pressed: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      title={hint}
      aria-pressed={pressed}
      aria-description={hint}
      onClick={onPick}
      className="flex items-center gap-2 rounded-md border border-border px-2 py-1.5 text-start text-foreground outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:border-foreground aria-pressed:bg-accent"
    >
      <span
        aria-hidden
        className="flex h-4 shrink-0 overflow-hidden rounded-sm border border-border-subtle"
      >
        {colors.map((color, index) => (
          <span key={index} className="block h-full w-2" style={{ background: color }} />
        ))}
      </span>
      <span className="truncate">{name}</span>
    </button>
  );
}

/** Settings → Appearance: chart series colours, from a template or one by one. */
export function ChartColors({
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
          <div className="flex flex-col gap-4">
            <ChartTemplates stored={stored ?? ""} mode={palette.mode} />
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
