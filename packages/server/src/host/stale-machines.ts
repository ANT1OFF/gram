import { DAY_MS } from "../zone-time.ts";

/** How long a worker's machine may be offline and still be listed: a day. */
export const OFFLINE_LISTED_FOR_MS = DAY_MS;

/**
 * Whether a machine is a worker's machine (`onDemand: "worker"`) offline for longer than
 * `OFFLINE_LISTED_FOR_MS`, by `offlineFor` (`ListedMachine`): it is no longer listed. Only the
 * listing: its record, key and stop marks are kept, so it can still dial in, resume and be
 * placed on by name, and it is listed again once it is back. A machine a person joined is always
 * listed, however long it is away.
 */
export const offlineTooLong = (machine: {
  readonly onDemand?: string | undefined;
  readonly onlineSince?: number | undefined;
  readonly offlineFor?: number | undefined;
}): boolean =>
  machine.onDemand === "worker" &&
  machine.onlineSince === undefined &&
  machine.offlineFor !== undefined &&
  machine.offlineFor > OFFLINE_LISTED_FOR_MS;
