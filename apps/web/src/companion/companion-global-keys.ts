import type { CompanionGlobalKeys } from "@gram/contracts";
import { create } from "zustand";

import { useExternalSync } from "@/lib/effects";

import { useCompanionSetupReady } from "./companion-setup-storage";
import { useCompanion } from "./companion-store";
import { desktopCompanion } from "./desktop-companion";

/**
 * What the shell made of the keys last handed to it: which another app holds, so Customize can
 * say so beside them. Not kept.
 */
export const useGlobalKeysTaken = create<{
  readonly taken: readonly (keyof CompanionGlobalKeys)[];
}>()(() => ({ taken: [] }));

/**
 * The keys as the shell should hold them: one chord for one command, so a talk key set to the
 * summon key is not held twice (the summon wins), and off stays off.
 */
export const heldKeys = (keys: CompanionGlobalKeys): CompanionGlobalKeys => ({
  summon: keys.summon,
  talk: keys.talk !== undefined && keys.talk === keys.summon ? undefined : keys.talk,
});

/**
 * In the companion's own window, where Customize sets them: hands the shell the companion's keys
 * from any app, and again when they change, but only once the setup the shell carried is in, so it
 * never holds a key the person turned off or moved in the app's window. The shell holds them only
 * while the companion is open and lets them go when it closes. Where the desktop gives apps no such
 * keys (Wayland), the person binds `gram --companion=<command>` or a Hyprland `event` in their
 * compositor instead, and the shell answers `unsupported`.
 */
export function useCompanionGlobalKeys(): void {
  const summon = useCompanion((s) => s.globalKeys.summon);
  const talk = useCompanion((s) => s.globalKeys.talk);
  const ready = useCompanionSetupReady((s) => s.ready);
  const bridge = desktopCompanion();
  const own = bridge?.isWindow === true;
  useExternalSync(() => {
    const set = own && ready ? desktopCompanion()?.setGlobalKeys : undefined;
    if (set === undefined) return undefined;
    let live = true;
    void set(heldKeys({ summon, talk })).then(
      (result) => {
        if (!live) return;
        const taken = result.kind === "registered" ? result.failed : [];
        useGlobalKeysTaken.setState({ taken });
        if (taken.length > 0) console.warn("companion: global keys another app holds", taken);
      },
      (error: unknown) => console.error("companion: global keys", error),
    );
    return () => {
      live = false;
    };
  }, [own, ready, summon, talk]);
}
