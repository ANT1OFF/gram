/**
 * A generated icon for anything with an id (an agent, a bot, a project): a pebble, a flat shape in
 * one colour with ink eyes, drawn from the entity's id. Whoever may edit the entity can pick its
 * parts instead, and give it something to wear; wear is never drawn.
 *
 * A spec is only part ids from the lists below, never markup, so an app may store one a person
 * picked and hand it back: `parseIdenticonSpec` takes nothing else.
 */

export const IDENTICON_SHAPES = [
  "pebble",
  "stone",
  "bean",
  "bloom",
  "tile",
  "hexa",
  "egg",
  "dome",
  "lens",
  "clover",
  "bun",
  "kite",
] as const;
export const IDENTICON_EYES = [
  "dot",
  "oval",
  "pill",
  "bean",
  "slit",
  "block",
  "lid",
  "seed",
] as const;
/** Both eyes alike, the far one smaller as the face turns toward the pip, or one big, one small. */
export const IDENTICON_SIZINGS = ["even", "turn", "odd"] as const;
export const IDENTICON_HUES = [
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
export const IDENTICON_WEAR = ["none", "cap", "beanie", "hardhat", "sunglasses", "grad"] as const;

export interface IdenticonSpec {
  shape: (typeof IDENTICON_SHAPES)[number];
  eyes: (typeof IDENTICON_EYES)[number];
  sizing: (typeof IDENTICON_SIZINGS)[number];
  hue: (typeof IDENTICON_HUES)[number];
  wear: (typeof IDENTICON_WEAR)[number];
}

/** Every part and the ids it takes, for a server that checks a spec before it keeps one. */
export const IDENTICON_PARTS = {
  shape: IDENTICON_SHAPES,
  eyes: IDENTICON_EYES,
  sizing: IDENTICON_SIZINGS,
  hue: IDENTICON_HUES,
  wear: IDENTICON_WEAR,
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

/** The icon for a seed (an entity's id): the same seed always draws the same one, wearing nothing. */
export function drawIdenticon(seed: string): IdenticonSpec {
  const rnd = mulberry32(hash(seed));
  return {
    shape: weighted(rnd, IDENTICON_SHAPES),
    eyes: weighted(rnd, IDENTICON_EYES, { dot: 3, oval: 3, pill: 3, bean: 3 }),
    sizing: weighted(rnd, IDENTICON_SIZINGS, { even: 3, turn: 3, odd: 1 }),
    hue: weighted(rnd, IDENTICON_HUES),
    wear: "none",
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const oneOf = <T extends string>(ids: readonly T[], value: unknown): T | undefined =>
  ids.find((id) => id === value);

const specOf = (value: unknown): IdenticonSpec | undefined => {
  if (!isRecord(value)) return undefined;
  if (!Object.keys(value).every((key) => key in IDENTICON_PARTS)) return undefined;
  const shape = oneOf(IDENTICON_SHAPES, value["shape"]);
  const eyes = oneOf(IDENTICON_EYES, value["eyes"]);
  const sizing = oneOf(IDENTICON_SIZINGS, value["sizing"]);
  const hue = oneOf(IDENTICON_HUES, value["hue"]);
  const wear = oneOf(IDENTICON_WEAR, value["wear"]);
  if (
    shape === undefined ||
    eyes === undefined ||
    sizing === undefined ||
    hue === undefined ||
    wear === undefined
  )
    return undefined;
  return { shape, eyes, sizing, hue, wear };
};

/**
 * A spec from stored or sent JSON: every part present and one of its known ids, and nothing else.
 * Anything else is `undefined`, and the icon is drawn from the seed instead. A spec saved before
 * there was one set (`{ companion, professional, pebble }`) gives its pebble, if it had one.
 */
export function parseIdenticonSpec(value: unknown): IdenticonSpec | undefined {
  if (isRecord(value) && "companion" in value) return specOf(value["pebble"]);
  return specOf(value);
}
