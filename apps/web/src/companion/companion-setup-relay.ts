import { COMPANION_SETUP_KEYS, type CompanionSetupEntry } from "@gram/contracts";
import { useSubscription } from "@/lib/effects";
import { sleep } from "@/lib/sleep";

import { useCompanionGlobalKeys } from "./companion-global-keys";
import {
  setupReady,
  shareSetup,
  takeSetup,
  useCompanionSetupReady,
} from "./companion-setup-storage";
import { useCompanion } from "./companion-store";
import { desktopCompanion } from "./desktop-companion";

/** How long the companion's window waits for the shell's setup before it goes on with its own. */
export const SETUP_WAIT_MS = 3000;

export { useCompanionSetupReady };

const reload = (entry: CompanionSetupEntry): Promise<void> =>
  entry.key === "gram.companion"
    ? Promise.resolve(useCompanion.persist.rehydrate())
    : import("./skin-store").then(({ useCompanionSkins }) => useCompanionSkins.persist.rehydrate());

/**
 * In the desktop app: takes the companion's setup as another window changes it (Setup in the
 * app's window, Customize in the companion's), and on opening, the latest the shell carried. An
 * app's window that finds none hands its own on, so the companion opens dressed as the app set it.
 */
export function useCompanionSetupRelay(): void {
  useSubscription(() => {
    const bridge = desktopCompanion();
    if (bridge?.onSetup === undefined) {
      setupReady();
      return () => undefined;
    }
    let live = true;
    const take = (entry: CompanionSetupEntry): Promise<void> =>
      takeSetup(entry) ? reload(entry) : Promise.resolve();
    const stop = bridge.onSetup((entry) => {
      void take(entry).catch((error: unknown) => console.error("companion: setup", error));
    });
    if (bridge.latestSetup === undefined) {
      setupReady();
      return stop;
    }
    void sleep(SETUP_WAIT_MS).then(() => {
      if (live) setupReady();
    });
    void bridge
      .latestSetup()
      .then(async (latest) => {
        await Promise.all(latest.map(take));
        if (bridge.isWindow || !live) return;
        for (const key of COMPANION_SETUP_KEYS) {
          const kept = globalThis.localStorage.getItem(key);
          if (kept !== null && !latest.some((entry) => entry.key === key)) shareSetup(key, kept);
        }
      })
      .catch((error: unknown) => console.error("companion: latest setup", error))
      .finally(() => {
        if (live) setupReady();
      });
    return () => {
      live = false;
      stop();
    };
  }, []);
}

/**
 * What each of the desktop app's roots runs for the companion, the app's window and the
 * companion's own alike: the setup carried between them, then the keys that reach the companion
 * from any app, held from the companion's window once its setup is in.
 */
export function useCompanionDesktopSetup(): void {
  useCompanionSetupRelay();
  useCompanionGlobalKeys();
}
