import { COMPANION_SETUP_KEYS, type CompanionSetupEntry } from "@gram/contracts";

import { useSubscription } from "@/lib/effects";

import { shareSetup, takeSetup } from "./companion-setup-storage";
import { useCompanion } from "./companion-store";
import { desktopCompanion } from "./desktop-companion";

const reload = (entry: CompanionSetupEntry) =>
  entry.key === "gram.companion"
    ? useCompanion.persist.rehydrate()
    : import("./skin-store").then(({ useCompanionSkins }) => useCompanionSkins.persist.rehydrate());

/**
 * In the desktop app: takes the companion's setup as another window changes it (Setup in the
 * app's window, Customize in the companion's), and on opening, the latest the shell carried. An
 * app's window that finds none hands its own on, so the companion opens dressed as the app set it.
 */
export function useCompanionSetupRelay(): void {
  useSubscription(() => {
    const bridge = desktopCompanion();
    if (bridge?.onSetup === undefined) return () => undefined;
    const take = (entry: CompanionSetupEntry) => {
      if (takeSetup(entry)) void reload(entry);
    };
    const stop = bridge.onSetup(take);
    void bridge.latestSetup?.().then((latest) => {
      for (const entry of latest) take(entry);
      if (bridge.isWindow) return;
      for (const key of COMPANION_SETUP_KEYS) {
        const kept = globalThis.localStorage.getItem(key);
        if (kept !== null && !latest.some((entry) => entry.key === key)) shareSetup(key, kept);
      }
    });
    return stop;
  }, []);
}
