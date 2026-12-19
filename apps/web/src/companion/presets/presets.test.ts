import { describe, expect, it } from "vitest";

import { BUILT_IN_SKINS, DEFAULT_SKIN_ID, MOTE, PEBBLE } from "../companion-skin";
import { skinContrastProblems } from "../skin-contrast";
import bundle from "./companion-presets.json";
import {
  PRESETS_MAX,
  PRESETS_SCHEMA,
  presetsDocument,
  readPresets,
  SHIPPED_PRESETS,
} from "./presets";

describe("the presets Gram ships", () => {
  it("all read, with nothing left out", () => {
    const set = readPresets(bundle);
    expect(set.problems).toEqual([]);
    expect(set.skins.length).toBeGreaterThan(0);
    expect(set.skins.length).toBeLessThanOrEqual(PRESETS_MAX);
  });

  it("have unique ids and each reads on Gram's glass in every mode", () => {
    expect(new Set(SHIPPED_PRESETS.map((skin) => skin.id)).size).toBe(SHIPPED_PRESETS.length);
    for (const skin of SHIPPED_PRESETS) expect(skinContrastProblems(skin, {})).toEqual([]);
  });

  it("are what the picker offers, with the default icon first", () => {
    expect(BUILT_IN_SKINS[0]?.id).toBe(DEFAULT_SKIN_ID);
    expect(BUILT_IN_SKINS.map((skin) => skin.id).toSorted()).toEqual(
      [...new Set([MOTE.id, PEBBLE.id, ...SHIPPED_PRESETS.map((skin) => skin.id)])].toSorted(),
    );
  });
});

describe("readPresets", () => {
  it("round-trips a document", () => {
    const set = readPresets(presetsDocument(SHIPPED_PRESETS));
    expect(set.problems).toEqual([]);
    expect(set.skins).toEqual(SHIPPED_PRESETS);
  });

  it("refuses what isn't a presets file", () => {
    expect(readPresets(null).skins).toEqual([]);
    expect(readPresets({ presets: [] }).problems[0]).toContain(PRESETS_SCHEMA);
    expect(readPresets({ schema: PRESETS_SCHEMA, presets: "x" }).problems).toHaveLength(1);
  });

  it("leaves out a skin that fails and names it, keeping the rest", () => {
    const [first] = SHIPPED_PRESETS;
    const set = readPresets({
      schema: PRESETS_SCHEMA,
      presets: [first, { schema: "gram.companion-skin/2", id: "X" }, first],
    });
    expect(set.skins).toHaveLength(1);
    expect(set.problems.some((p) => p.startsWith("Preset 2"))).toBe(true);
    expect(set.problems.some((p) => p.includes("used twice"))).toBe(true);
  });

  it("keeps only the most it allows", () => {
    const [first] = SHIPPED_PRESETS;
    const many = Array.from({ length: PRESETS_MAX + 2 }, (_, n) => ({
      ...first,
      id: `copy-${n}`,
    }));
    const set = readPresets({ schema: PRESETS_SCHEMA, presets: many });
    expect(set.skins).toHaveLength(PRESETS_MAX);
    expect(set.problems.some((p) => p.includes(String(PRESETS_MAX)))).toBe(true);
  });
});
