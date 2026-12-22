import { PRESET_PALETTES } from "@gram/themes";

import type { ThemeStore } from "@/theme/store";
import { MODE_PREFS } from "@/theme/theme";

import type { PersonLook, PersonLookHandle } from "./contract";

const builtIn = new Set<string>(PRESET_PALETTES.map((palette) => palette.id));

const lookOf = ({ mode, palette }: PersonLook): PersonLook => ({
  mode,
  ...(palette !== undefined && builtIn.has(palette) ? { palette } : {}),
});

const same = (a: PersonLook, b: PersonLook) => a.mode === b.mode && a.palette === b.palette;

/** The person's mode and palette in `theme`, for an embedding app that keeps them itself. */
export function personLook(
  theme: Pick<ThemeStore, "getState" | "subscribe" | "setState">,
): PersonLookHandle {
  const get = () => lookOf(theme.getState());
  let applying = false;
  return {
    get,
    set: (look) => {
      if (!MODE_PREFS.includes(look.mode)) return;
      applying = true;
      try {
        theme.setState(lookOf(look));
      } finally {
        applying = false;
      }
    },
    onChange: (listener) => {
      let last = get();
      return theme.subscribe(() => {
        const next = get();
        if (same(last, next)) return;
        last = next;
        if (!applying) listener(next);
      });
    },
  };
}
