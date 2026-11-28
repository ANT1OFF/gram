import { PRESETS_MAX, presetsDocument, readPresets } from "@/companion/presets/presets";
import { PEBBLE, type CompanionSkin } from "@/companion/companion-skin";

/** Where the studio keeps a set that isn't saved to Gram yet, so a reload doesn't lose it. */
export const DRAFT_KEY = "gram.studio.draft";

/** The set as the text the presets file holds: what the studio saves and what it compares by. */
export const presetsText = (skins: readonly CompanionSkin[]): string =>
  `${JSON.stringify(presetsDocument(skins), null, 2)}\n`;

/** The skins in a presets file's text, or none when it can't be read. */
export function skinsOfText(text: string): readonly CompanionSkin[] {
  try {
    return readPresets(JSON.parse(text)).skins;
  } catch {
    return [];
  }
}

/** The set to start from: the unsaved draft when it still reads, else what Gram ships. */
export const startingSet = (
  saved: readonly CompanionSkin[],
  draft: string | null,
): readonly CompanionSkin[] => {
  const drafted = draft === null ? [] : skinsOfText(draft);
  return drafted.length > 0 ? drafted : saved;
};

/** An id that no skin in the set has, from `want`: `want`, then `want-2`, `want-3`. */
export function freeId(skins: readonly CompanionSkin[], want: string): string {
  const taken = new Set(skins.map((skin) => skin.id));
  if (!taken.has(want)) return want;
  for (let n = 2; ; n += 1) {
    const next = `${want.slice(0, 36)}-${n}`;
    if (!taken.has(next)) return next;
  }
}

/** The set with the skin of `id` replaced; one that isn't there is added at the end. */
export function withSkin(
  skins: readonly CompanionSkin[],
  id: string,
  skin: CompanionSkin,
): readonly CompanionSkin[] {
  const at = skins.findIndex((each) => each.id === id);
  return at < 0 ? [...skins, skin] : skins.map((each, index) => (index === at ? skin : each));
}

/** The set with `skin` added right after the skin of `after`, or last. */
export function withSkinAfter(
  skins: readonly CompanionSkin[],
  after: string,
  skin: CompanionSkin,
): readonly CompanionSkin[] {
  const at = skins.findIndex((each) => each.id === after);
  return at < 0 ? [...skins, skin] : [...skins.slice(0, at + 1), skin, ...skins.slice(at + 1)];
}

/** The set without the skin of `id`; the last skin is kept. */
export const withoutSkin = (
  skins: readonly CompanionSkin[],
  id: string,
): readonly CompanionSkin[] => (skins.length <= 1 ? skins : skins.filter((skin) => skin.id !== id));

/** The set with the skin of `id` moved `by` places, held inside the list. */
export function movedSkin(
  skins: readonly CompanionSkin[],
  id: string,
  by: number,
): readonly CompanionSkin[] {
  const from = skins.findIndex((skin) => skin.id === id);
  const to = Math.min(skins.length - 1, Math.max(0, from + by));
  if (from < 0 || to === from) return skins;
  const rest = skins.filter((_, index) => index !== from);
  const moved = skins[from];
  return moved === undefined ? skins : [...rest.slice(0, to), moved, ...rest.slice(to)];
}

/** A copy of `skin` under a new id and name, to start another companion from. */
export const copyOfSkin = (
  skins: readonly CompanionSkin[],
  skin: CompanionSkin,
): CompanionSkin => ({
  ...skin,
  id: freeId(skins, `${skin.id}-copy`.slice(0, 40)),
  name: `${skin.name} copy`.slice(0, 40),
});

/** A new companion to start from: Pebble under a free id. */
export const newSkin = (skins: readonly CompanionSkin[]): CompanionSkin => ({
  ...PEBBLE,
  id: freeId(skins, "new-companion"),
  name: "New companion",
});

/** Whether another skin fits in the set Gram ships. */
export const hasRoom = (skins: readonly CompanionSkin[]): boolean => skins.length < PRESETS_MAX;
