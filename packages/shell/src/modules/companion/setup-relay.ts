import type { CompanionSetupEntry, CompanionSetupKey } from "@gram/contracts/desktop-bridge";

const SETUP_KEYS: Readonly<Record<CompanionSetupKey, true>> = {
  "gram.companion": true,
  "gram.companion-skins": true,
};

/** The longest setup text the shell carries, enough for a person's own skins. */
export const SETUP_MAX = 4 * 1024 * 1024;

/** `input` as a setup entry the shell carries, or `undefined` for anything else. */
export const readSetupEntry = (input: unknown): CompanionSetupEntry | undefined => {
  if (typeof input !== "object" || input === null) return undefined;
  const { key, value } = input as { key?: unknown; value?: unknown };
  const known = Object.keys(SETUP_KEYS).find((each): each is CompanionSetupKey => each === key);
  return known !== undefined && typeof value === "string" && value.length <= SETUP_MAX
    ? { key: known, value }
    : undefined;
};

/**
 * Carries the companion's setup between the app's windows and the companion's own, which keep
 * their storage apart: a change from one side goes to the other, and the latest of each key is
 * kept for a window that opens later and asks for it.
 */
export function createSetupRelay(send: {
  readonly toPage: (entry: CompanionSetupEntry) => void;
  readonly toApps: (entry: CompanionSetupEntry) => void;
}) {
  const latest = new Map<string, CompanionSetupEntry>();
  return {
    /** A change the companion's page made. */
    fromPage: (entry: CompanionSetupEntry) => {
      latest.set(entry.key, entry);
      send.toApps(entry);
    },
    /** A change one of the app's windows made. */
    fromApps: (entry: CompanionSetupEntry) => {
      latest.set(entry.key, entry);
      send.toPage(entry);
    },
    latest: (): readonly CompanionSetupEntry[] => [...latest.values()],
  };
}
