import { useExternalSync } from "@/lib/effects";

import { useCompanion } from "./companion-store";
import { desktopCompanion } from "./desktop-companion";

/**
 * In the app's windows: hands the shell the companion's keys from any app, and again when they
 * change. The shell holds them only while the companion is open.
 * Where the desktop gives apps no such keys (Wayland), the person binds `gram --companion=<command>`
 * or a Hyprland `event` in their compositor instead.
 */
export function useCompanionGlobalKeys(): void {
  const keys = useCompanion((s) => s.globalKeys);
  const bridge = desktopCompanion();
  const app = bridge !== undefined && !bridge.isWindow;
  useExternalSync(() => {
    const set = app ? desktopCompanion()?.setGlobalKeys : undefined;
    if (set === undefined) return;
    void set(keys).then(
      (result) => {
        if (result.kind === "registered" && result.failed.length > 0)
          console.warn("companion: global keys another app holds", result.failed);
      },
      (error: unknown) => console.error("companion: global keys", error),
    );
  }, [app, keys]);
}
