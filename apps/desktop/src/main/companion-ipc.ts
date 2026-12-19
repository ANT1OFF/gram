import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";

import { Channels } from "@gram/shell/channels";

type IpcEvent = IpcMainEvent | IpcMainInvokeEvent;

const COMPANION_CHANNEL_PREFIX = "gram:companion-";

/**
 * What the companion window uses beyond its own channels: its nudges' notifications, and
 * dictation on the app's speech process with the models already installed (fetching or removing
 * one stays with Settings, as in the companion's own process on Linux).
 */
export const COMPANION_SHARED_CHANNELS: ReadonlySet<string> = new Set([
  Channels.notify,
  Channels.notificationWithdraw,
  Channels.speechOpen,
  Channels.speechPrewarm,
  Channels.speechShutdown,
  Channels.speechModelStatus,
  Channels.microphoneAccess,
  Channels.microphoneRequest,
  Channels.microphoneSettings,
]);

/** Whether the companion window may use `channel`. */
export const companionChannel = (channel: string): boolean =>
  channel.startsWith(COMPANION_CHANNEL_PREFIX) || COMPANION_SHARED_CHANNELS.has(channel);

/**
 * `trusted`, with the companion window held to the companion's channels. In the app's process
 * (macOS, Windows) that window shares the app's preload and origin, so the sender's origin alone
 * would let it open links, install updates or change login items; its session tells it apart, and
 * from there only `companionChannel` answers, as in the companion's own process on Linux.
 */
export const companionChannelsOnly =
  (trusted: (event: IpcEvent) => boolean, companionSession: () => unknown) =>
  (event: IpcEvent, channel: string): boolean =>
    trusted(event) && (event.sender.session !== companionSession() || companionChannel(channel));
