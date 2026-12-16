/**
 * A generated icon for anything with an id (an agent, a bot, a project): two sets drawn from the
 * same seed, so every entity has both and a person's setting picks which they see.
 *
 * - The companion: a soft toy figure in one hue (a style, a kind, eyes, a mouth, cheeks, an extra).
 * - The professional icon: a mark, a bot, an orb or the entity's initials on a quieter tile.
 *
 * A spec is only part ids from the lists below, never markup, so an app may store one a person
 * picked and hand it back: `parseIdenticonSpec` takes nothing else.
 */

export const COMPANION_STYLES = ["toy", "clay", "line", "sticker", "mono"] as const;
export const COMPANION_KINDS = [
  "robot",
  "frog",
  "cat",
  "bear",
  "bunny",
  "ghost",
  "drop",
  "sprout",
  "mushroom",
  "cloud",
  "star",
  "flame",
  "planet",
] as const;
export const COMPANION_EYES = ["bead", "big", "happy", "sleepy", "wink"] as const;
export const COMPANION_MOUTHS = ["smile", "open", "o", "cat", "none"] as const;
export const COMPANION_CHEEKS = ["none", "blush"] as const;
export const COMPANION_EXTRAS = ["none", "bow", "flower", "sparkle"] as const;
export const COMPANION_HUES = [
  "red",
  "orange",
  "yellow",
  "lime",
  "mint",
  "teal",
  "sky",
  "blue",
  "purple",
  "pink",
] as const;

export const PROFESSIONAL_FORMS = ["mark", "bot", "monogram", "orb"] as const;
export const PROFESSIONAL_MARKS = [
  "orbit",
  "rings",
  "stack",
  "spark",
  "facet",
  "rise",
  "hex",
  "nodes",
  "leaf",
  "grid",
  "wave",
] as const;
export const PROFESSIONAL_EYES = ["pill", "dot", "arc", "line", "square"] as const;
export const PROFESSIONAL_COLOURS = [
  "navy",
  "slate",
  "teal",
  "forest",
  "olive",
  "amber",
  "rust",
  "plum",
  "indigo",
  "graphite",
] as const;

export interface CompanionSpec {
  style: (typeof COMPANION_STYLES)[number];
  kind: (typeof COMPANION_KINDS)[number];
  eyes: (typeof COMPANION_EYES)[number];
  mouth: (typeof COMPANION_MOUTHS)[number];
  cheeks: (typeof COMPANION_CHEEKS)[number];
  extra: (typeof COMPANION_EXTRAS)[number];
  hue: (typeof COMPANION_HUES)[number];
}

export interface ProfessionalSpec {
  form: (typeof PROFESSIONAL_FORMS)[number];
  mark: (typeof PROFESSIONAL_MARKS)[number];
  eyes: (typeof PROFESSIONAL_EYES)[number];
  colour: (typeof PROFESSIONAL_COLOURS)[number];
}

export interface IdenticonSpec {
  companion: CompanionSpec;
  professional: ProfessionalSpec;
}

/** Which of the two sets a person sees. */
export type IdenticonLook = "companion" | "professional";

/** Every part and the ids it takes, for a server that checks a spec before it keeps one. */
export const IDENTICON_PARTS = {
  companion: {
    style: COMPANION_STYLES,
    kind: COMPANION_KINDS,
    eyes: COMPANION_EYES,
    mouth: COMPANION_MOUTHS,
    cheeks: COMPANION_CHEEKS,
    extra: COMPANION_EXTRAS,
    hue: COMPANION_HUES,
  },
  professional: {
    form: PROFESSIONAL_FORMS,
    mark: PROFESSIONAL_MARKS,
    eyes: PROFESSIONAL_EYES,
    colour: PROFESSIONAL_COLOURS,
  },
} as const;

const mulberry32 = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const hash = (text: string) => {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 16777619);
  return h >>> 0;
};

const weighted = <T extends string>(
  rnd: () => number,
  ids: readonly [T, ...T[]],
  weights: Partial<Record<T, number>> = {},
): T => {
  const weightOf = (id: T) => weights[id] ?? 1;
  let x = rnd() * ids.reduce((sum, id) => sum + weightOf(id), 0);
  for (const id of ids) {
    x -= weightOf(id);
    if (x < 0) return id;
  }
  return ids[0];
};

/** Both icons for a seed (an entity's id): the same seed always draws the same two. */
export function drawIdenticon(seed: string): IdenticonSpec {
  const rnd = mulberry32(hash(seed));
  const kind = weighted(rnd, COMPANION_KINDS);
  const companion: CompanionSpec = {
    style: weighted(rnd, COMPANION_STYLES, { toy: 3, clay: 2, line: 2, sticker: 2, mono: 1 }),
    kind,
    eyes: weighted(rnd, COMPANION_EYES, { bead: 5, big: 2, happy: 2, sleepy: 1, wink: 1 }),
    mouth: weighted(rnd, COMPANION_MOUTHS, {
      smile: 5,
      open: 2,
      o: 1,
      cat: kind === "cat" ? 3 : 1,
      none: 1,
    }),
    cheeks: weighted(rnd, COMPANION_CHEEKS, { none: 2, blush: 1 }),
    extra: weighted(rnd, COMPANION_EXTRAS, { none: 6, bow: 1, flower: 1, sparkle: 1 }),
    hue: weighted(rnd, COMPANION_HUES),
  };
  const professional: ProfessionalSpec = {
    form: weighted(rnd, PROFESSIONAL_FORMS, { mark: 3, bot: 3, monogram: 2, orb: 2 }),
    mark: weighted(rnd, PROFESSIONAL_MARKS),
    eyes: weighted(rnd, PROFESSIONAL_EYES, { pill: 3, dot: 2, arc: 1, line: 1, square: 1 }),
    colour: weighted(rnd, PROFESSIONAL_COLOURS),
  };
  return { companion, professional };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const oneOf = <T extends string>(ids: readonly T[], value: unknown): T | undefined =>
  ids.find((id) => id === value);

const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));

const companionOf = (value: unknown): CompanionSpec | undefined => {
  if (!isRecord(value) || !onlyKeys(value, Object.keys(IDENTICON_PARTS.companion)))
    return undefined;
  const parts = IDENTICON_PARTS.companion;
  const style = oneOf(parts.style, value["style"]);
  const kind = oneOf(parts.kind, value["kind"]);
  const eyes = oneOf(parts.eyes, value["eyes"]);
  const mouth = oneOf(parts.mouth, value["mouth"]);
  const cheeks = oneOf(parts.cheeks, value["cheeks"]);
  const extra = oneOf(parts.extra, value["extra"]);
  const hue = oneOf(parts.hue, value["hue"]);
  if (
    style === undefined ||
    kind === undefined ||
    eyes === undefined ||
    mouth === undefined ||
    cheeks === undefined ||
    extra === undefined ||
    hue === undefined
  )
    return undefined;
  return { style, kind, eyes, mouth, cheeks, extra, hue };
};

const professionalOf = (value: unknown): ProfessionalSpec | undefined => {
  if (!isRecord(value) || !onlyKeys(value, Object.keys(IDENTICON_PARTS.professional)))
    return undefined;
  const parts = IDENTICON_PARTS.professional;
  const form = oneOf(parts.form, value["form"]);
  const mark = oneOf(parts.mark, value["mark"]);
  const eyes = oneOf(parts.eyes, value["eyes"]);
  const colour = oneOf(parts.colour, value["colour"]);
  if (form === undefined || mark === undefined || eyes === undefined || colour === undefined)
    return undefined;
  return { form, mark, eyes, colour };
};

/**
 * A spec from stored or sent JSON: both sets, every part present and one of its known ids, and
 * nothing else. Anything else is `undefined`, and the icon is drawn from the seed instead.
 */
export function parseIdenticonSpec(value: unknown): IdenticonSpec | undefined {
  if (!isRecord(value)) return undefined;
  if (Object.keys(value).some((key) => key !== "companion" && key !== "professional"))
    return undefined;
  const companion = companionOf(value["companion"]);
  const professional = professionalOf(value["professional"]);
  return companion === undefined || professional === undefined
    ? undefined
    : { companion, professional };
}

/** Up to two letters for a name, for the professional set's monogram. */
export function identiconInitials(name: string): string {
  return name
    .split(/[\s/_-]+/u)
    .filter((word) => word !== "")
    .slice(0, 2)
    .map((word) => (Array.from(word)[0] ?? "").toLocaleUpperCase())
    .join("");
}
