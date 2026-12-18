import { useExternalSync } from "@/lib/effects";

import { useCompanion } from "./companion-store";
import { desktopCompanion } from "./desktop-companion";

/**
 * In the app's windows: registers the companion's keys from any app while the companion is on, and
 * releases them when it is turned off, so a person who never uses it loses no key to it (AltGr is
 * Control+Alt on Windows, and Control+Option+Space switches input sources on macOS). Where the
 * desktop gives apps no such keys (Wayland), the person binds `gram --companion=<command>` or a
 * Hyprland `event` in their compositor instead.
 */
export function useCompanionGlobalKeys(): void {
  const on = useCompanion((s) => s.on);
  const keys = useCompanion((s) => s.globalKeys);
  const bridge = desktopCompanion();
  const app = bridge !== undefined && !bridge.isWindow;
  useExternalSync(() => {
    const set = app ? desktopCompanion()?.setGlobalKeys : undefined;
    if (set === undefined) return;
    void set(on ? keys : {}).then(
      (result) => {
        if (result.kind === "registered" && result.failed.length > 0)
          console.warn("companion: global keys another app holds", result.failed);
      },
      (error: unknown) => console.error("companion: global keys", error),
    );
  }, [app, on, keys]);
}
