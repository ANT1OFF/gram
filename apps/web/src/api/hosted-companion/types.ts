import type {
  HostedCompanionEvent,
  HostedCompanionSay,
  HostedCompanionTarget,
  HostedCompanionWhere,
} from "@gram/contracts";

/** What the feed yields: the server's events, and `dropped` each time the connection to it is lost. */
export type HostedCompanionFeedEvent = HostedCompanionEvent | { readonly type: "dropped" };

/** `hostedCompanion.*`: the companion a hosted server keeps for the person, through the desktop app. */
export interface HostedCompanionApi {
  /** Those in reach: none outside the desktop app, or on a server older than this. */
  hostedCompanions(): Promise<readonly HostedCompanionTarget[]>;
  /** The companion now, then again each time it changed, reopened after a dropped connection. */
  hostedCompanionFeed(
    where: HostedCompanionWhere,
    signal: AbortSignal,
  ): AsyncIterable<HostedCompanionFeedEvent>;
  /** Sends it a message. Throws with why it wasn't taken; the same `key` can be sent again. */
  tellHostedCompanion(say: HostedCompanionSay): Promise<void>;
}
