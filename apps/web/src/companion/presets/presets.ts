import { decodeCompanionSkin } from "@gram/contracts";

import type { CompanionSkin } from "../companion-skin";
import bundle from "./companion-presets.json";

/** The schema name of a presets file: the set of companions Gram ships. */
export const PRESETS_SCHEMA = "gram.companion-presets/1";

/** The most companions a shipped presets file may hold. */
export const PRESETS_MAX = 64;

/** What a presets file held: the skins that passed the strict checks, and why any didn't. */
export interface PresetSet {
  readonly skins: readonly CompanionSkin[];
  readonly problems: readonly string[];
}

/** A presets file as one JSON document. */
export const presetsDocument = (
  skins: readonly CompanionSkin[],
): { readonly schema: typeof PRESETS_SCHEMA; readonly presets: readonly CompanionSkin[] } => ({
  schema: PRESETS_SCHEMA,
  presets: skins,
});

/**
 * Reads a presets file: each skin through the same strict decode an import gets, with ids that are
 * unique and at most `PRESETS_MAX` of them. A skin that fails is left out and named in `problems`.
 */
export function readPresets(value: unknown): PresetSet {
  if (value === null || typeof value !== "object" || !("presets" in value))
    return { skins: [], problems: ["This isn't a companion presets file."] };
  if (!("schema" in value) || value.schema !== PRESETS_SCHEMA)
    return { skins: [], problems: [`Presets files are ${PRESETS_SCHEMA}.`] };
  if (!Array.isArray(value.presets))
    return { skins: [], problems: ["The presets are not a list."] };
  const skins: CompanionSkin[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  value.presets.forEach((entry: unknown, index) => {
    if (skins.length >= PRESETS_MAX) {
      problems.push(`Only the first ${PRESETS_MAX} presets are kept.`);
      return;
    }
    const decoded = decodeCompanionSkin(entry);
    if (!decoded.ok) {
      problems.push(`Preset ${index + 1}: ${decoded.problems.join(" ")}`);
      return;
    }
    if (seen.has(decoded.skin.id)) {
      problems.push(`Preset ${index + 1}: the id "${decoded.skin.id}" is used twice.`);
      return;
    }
    seen.add(decoded.skin.id);
    skins.push(decoded.skin);
  });
  return { skins, problems: [...new Set(problems)] };
}

/** The presets Gram ships, read from `companion-presets.json` (written by the companion studio). */
export const SHIPPED_PRESETS: readonly CompanionSkin[] = readPresets(bundle).skins;
