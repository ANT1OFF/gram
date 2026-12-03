import type { ShellNavigationGroup, ShellPalette, ShellPaletteEntry } from "@/embed/contract";
import type { PaletteItem } from "./palette-items";
import { go } from "./recent-destinations";

const entryItem =
  (kind: "place" | "action", open: (to: string) => void) =>
  (entry: ShellPaletteEntry): PaletteItem => ({
    id: `${kind}:embed:${entry.id}`,
    label: entry.label,
    ...(entry.hint === undefined ? {} : { hint: entry.hint }),
    ...(entry.keywords === undefined ? {} : { keywords: entry.keywords.join(" ") }),
    icon: "command",
    run: entry.to === undefined ? entry.run : () => open(entry.to),
  });

/**
 * The embedding app's rows in the palette: its navigation's rows under Go to (each remembered as a
 * recent destination), its `palette.places` and its `palette.actions`. `open` moves the window to
 * a path under the app.
 */
export const embedPaletteItems = (
  navigation: readonly ShellNavigationGroup[],
  palette: ShellPalette,
  open: (to: string) => void,
): { destinations: PaletteItem[]; places: PaletteItem[]; actions: PaletteItem[] } => ({
  destinations: navigation.flatMap((group) =>
    group.items.map((item) => {
      const id = `go:embed:${group.id}/${item.id}`;
      return {
        id,
        label: item.label,
        ...(group.label === undefined ? {} : { hint: group.label, keywords: group.label }),
        icon: "command" as const,
        run: go(id, () => open(item.to)),
      };
    }),
  ),
  places: (palette.places ?? []).map(entryItem("place", open)),
  actions: (palette.actions ?? []).map(entryItem("action", open)),
});
