import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";

const COMPANION_CHANNEL_PREFIX = "gram:companion-";

type IpcEvent = IpcMainEvent | IpcMainInvokeEvent;

/**
 * `trusted`, with the companion window held to the companion's own channels. In the app's process
 * (macOS, Windows) that window shares the app's preload and origin, so the sender's origin alone
 * would let it open links, install updates or change login items; its session tells it apart, and
 * from there only `gram:companion-*` answers, as in the companion's own process on Linux.
 */
export const companionChannelsOnly =
  (trusted: (event: IpcEvent) => boolean, companionSession: () => unknown) =>
  (event: IpcEvent, channel: string): boolean =>
    trusted(event) &&
    (event.sender.session !== companionSession() || channel.startsWith(COMPANION_CHANNEL_PREFIX));
