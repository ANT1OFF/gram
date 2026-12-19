import type { CompanionSetupEntry } from "@gram/contracts/desktop-bridge";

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
