import type { WidgetData } from "@gram/contracts";
import { useMemo, useSyncExternalStore } from "react";

import { Dialog } from "./dialog-shell";
import { readWidgetTheme, svgDataUrl, themedSvg, type WidgetTheme, widgetSize } from "./widget-svg";

const subscribeToTheme = (onChange: () => void) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true });
  observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  return () => observer.disconnect();
};

let shownTheme: { readonly key: string; readonly theme: Partial<WidgetTheme> } = {
  key: "{}",
  theme: {},
};

const themeSnapshot = (): Partial<WidgetTheme> => {
  const theme = readWidgetTheme(document.documentElement);
  const key = JSON.stringify(theme);
  if (key !== shownTheme.key) shownTheme = { key, theme };
  return shownTheme.theme;
};

/**
 * A chart or diagram from the `show_widget` app tool. It is an `<img>`, never inline markup: there an
 * SVG is a static image whose scripts don't run and which can't load or link to anything.
 */
export function WidgetCard({ widget }: { widget: WidgetData }) {
  const theme = useSyncExternalStore(subscribeToTheme, themeSnapshot);
  const src = useMemo(() => svgDataUrl(themedSvg(widget.svg, theme)), [widget.svg, theme]);
  const { width, height } = useMemo(() => widgetSize(widget.svg), [widget.svg]);
  return (
    <figure
      data-testid="widget"
      className="my-2 flex max-w-full flex-col gap-1.5 rounded-md border border-edge bg-card p-2"
    >
      <Dialog.Root>
        <Dialog.Trigger
          aria-label={`Open ${widget.title}`}
          className="block cursor-zoom-in self-start rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <img
            src={src}
            alt={widget.title}
            style={{ width, aspectRatio: `${width} / ${height}` }}
            className="max-w-full"
          />
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 scrim transition-opacity duration-(--dur-fast) data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
          <Dialog.Popup
            data-testid="widget-full"
            data-surface="overlay"
            className="fixed inset-6 z-50 flex flex-col gap-3 rounded-lg border border-edge bg-popover p-4 text-popover-foreground shadow-overlay transition-[opacity,scale] duration-(--dur-fast) data-[ending-style]:scale-98 data-[ending-style]:opacity-0 data-[starting-style]:scale-98 data-[starting-style]:opacity-0"
          >
            <Dialog.Title className="truncate font-heading text-reading font-medium">
              {widget.title}
            </Dialog.Title>
            <img src={src} alt={widget.title} className="min-h-0 flex-1 object-contain" />
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
      <figcaption className="truncate text-meta text-muted-foreground">{widget.title}</figcaption>
    </figure>
  );
}
