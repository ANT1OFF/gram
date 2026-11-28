import { skinContrastProblems } from "@/companion/skin-contrast";
import { presetsDocument, readPresets } from "@/companion/presets/presets";

/** The most a save may send, in characters. */
export const PRESETS_BODY_MAX = 512 * 1024;

/** What a save was: the text to write, or why not and the status to answer with. */
export type PresetsCheck =
  | { readonly ok: true; readonly text: string; readonly count: number }
  | { readonly ok: false; readonly status: number; readonly message: string };

/**
 * Checks a save's body the way Gram reads the file it ships: strict skin decoding, unique ids, at
 * most the allowed count, and every skin legible on Gram's surfaces. Nothing is written unless
 * every skin passes, so a bad save can't leave Gram with fewer companions than it had.
 */
export function checkPresetsBody(body: string): PresetsCheck {
  if (body.length > PRESETS_BODY_MAX)
    return { ok: false, status: 413, message: "That set is too large." };
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, status: 400, message: "That isn't JSON." };
  }
  const set = readPresets(parsed);
  const contrast = set.skins.flatMap((skin) =>
    skinContrastProblems(skin, {}).map((problem) => `${skin.name}: ${problem}`),
  );
  const problems = [...set.problems, ...contrast];
  if (problems.length > 0) return { ok: false, status: 422, message: problems.join(" ") };
  if (set.skins.length === 0)
    return { ok: false, status: 422, message: "A set needs at least one companion." };
  return {
    ok: true,
    text: `${JSON.stringify(presetsDocument(set.skins), null, 2)}\n`,
    count: set.skins.length,
  };
}
