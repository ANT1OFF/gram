import type { CompanionSurroundings } from "@gram/contracts/desktop-bridge";

import { hyprlandEventSocket, watchHyprlandEvents } from "./hyprland.ts";
import { screencastOf } from "./surroundings.ts";

/**
 * Follows screen-share events under Hyprland (`socket`) from when Gram starts, so a share begun
 * before the companion window opens is known to it, and keeps what the companion's page was last
 * told, so a page that loads or reloads later is told it at once. A share already going before Gram
 * started has no event: the companion's first look at the monitors sees it instead.
 */
export function createSurroundingsRelay(socket: string | undefined) {
  let sharing = false;
  let told: CompanionSurroundings | undefined;
  const stop =
    socket === undefined
      ? undefined
      : watchHyprlandEvents(hyprlandEventSocket(socket), (line) => {
          sharing = screencastOf(line) ?? sharing;
        });
  return {
    sharing: () => sharing,
    tell: (next: CompanionSurroundings) => {
      told = next;
    },
    latest: () => told,
    forget: () => {
      told = undefined;
    },
    stop: () => stop?.(),
  };
}
