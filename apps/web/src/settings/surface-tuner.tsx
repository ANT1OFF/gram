import { XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { listen, useSubscription } from "@/lib/effects";
import { renderedPalette } from "@/theme/backdrop";
import { shownGradientFor } from "@/theme/shown-gradient";
import { themeStore, useThemeStore } from "@/theme/store";

import { SurfaceEditor } from "./surface-styles";
import { useThemeAttributes } from "./use-theme-prefs";

/**
 * The surface controls floating over the app, so cards, the sidebar and the top bar change where
 * the person is looking. Opened from Settings → Appearance; Escape or the cross closes it.
 */
const close = () => themeStore.getState().setSurfaceTuner(false);

export function SurfaceTuner() {
  const open = useThemeStore((state) => state.surfaceTuner);
  if (!open) return null;
  return <TunerPanel />;
}

function TunerPanel() {
  const { prefs, attrs, palettes } = useThemeAttributes();
  const palette = renderedPalette(attrs, palettes);
  useSubscription(
    () =>
      listen(window, "keydown", (event) => {
        if (event.key === "Escape") close();
      }),
    [],
  );
  if (!palette) return null;
  return (
    <section
      aria-label="Surface tuner"
      data-testid="surface-tuner"
      className="fixed right-4 bottom-4 z-50 flex max-h-[calc(100dvh-2rem)] w-[30rem] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-overlay backdrop-blur-2xl"
    >
      <header className="flex items-center justify-between border-b border-border px-3 py-2">
        <h2 className="text-body font-medium">Surface tuner</h2>
        <Button size="icon-sm" variant="ghost" aria-label="Close surface tuner" onClick={close}>
          <XIcon aria-hidden />
        </Button>
      </header>
      <div className="overflow-y-auto p-3">
        <SurfaceEditor
          stored={prefs.surfaceStyles}
          palette={palette}
          shown={shownGradientFor(prefs, palette)}
        />
      </div>
    </section>
  );
}
