import type { BrowserWindow } from "electron";

import { Channels } from "@gram/shell/channels";
import { watchPresence, type PresenceMonitor } from "@gram/shell/modules/device";

/**
 * Tells every app window whether the person is at the machine, as the operating system says it
 * (asleep, locked, switched out or idle count as away), whenever that changes. Returns what it
 * says now, `null` where the system can't tell: what `systemPresence.get` answers.
 */
export const shareSystemPresence = (
  monitor: PresenceMonitor,
  windows: () => readonly BrowserWindow[],
): (() => boolean | null) => {
  const watched = watchPresence(monitor);
  const now = () => (watched.known() ? watched.present() : null);
  watched.onChange(() => {
    const present = now();
    for (const win of windows()) {
      if (!win.webContents.isDestroyed())
        win.webContents.send(Channels.systemPresenceChanged, present);
    }
  });
  return now;
};
