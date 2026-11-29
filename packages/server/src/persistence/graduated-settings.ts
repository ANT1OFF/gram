const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A stored settings row with its graduated `experimental` switches moved to their own names:
 * `experimental.voiceInput` to `voice.enabled`, `experimental.embedding` to `hosting.enabled`.
 * Answers `undefined` when there is nothing to move, including a row that isn't JSON: the read
 * that follows sets that aside as it would any unreadable row.
 *
 * It runs once as migration `0019_graduated_settings` and again on every read of the row, since
 * an older build run on the same data (a rollback) writes the old names and keeps the new ones as
 * keys it doesn't know. This build never writes an old name, so one that is there is the later
 * choice and wins over the new name's value, whatever that holds; a non-boolean old value moves
 * nothing. The whole `experimental` section goes, so this build's next write drops it.
 *
 * In `supplied`, the patch an embedding deployment supplies, the hosted features switch is never
 * moved, only dropped: neither name can be supplied.
 */
export const moveGraduatedSettings = (
  stored: string,
  row: "app" | "supplied",
): string | undefined => {
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || !("experimental" in value)) return undefined;
  const { experimental, ...rest } = value;
  const next: Record<string, unknown> = { ...rest };
  const old = isRecord(experimental) ? experimental : {};
  const moves =
    row === "app"
      ? ([
          ["voiceInput", "voice"],
          ["embedding", "hosting"],
        ] as const)
      : ([["voiceInput", "voice"]] as const);
  for (const [from, section] of moves) {
    const choice = old[from];
    if (typeof choice !== "boolean") continue;
    const held = next[section];
    next[section] = { ...(isRecord(held) ? held : {}), enabled: choice };
  }
  return JSON.stringify(next);
};
