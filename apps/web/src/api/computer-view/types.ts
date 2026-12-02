import type { ComputerViewEvent } from "@gram/contracts";

/** What the feed yields: the server's events, and `dropped` each time the connection to it is lost. */
export type ComputerViewFeedEvent = ComputerViewEvent | { readonly type: "dropped" };

/** `computerView.*`: the private screen an agent uses in the background, to watch and to stop. */
export interface ComputerViewApi {
  /**
   * The screen now, then each change and frame, reopened after a dropped connection. Throws when
   * the server can run no private screen, or is older than this.
   */
  computerViewFeed(signal: AbortSignal): AsyncIterable<ComputerViewFeedEvent>;
  /** Ends the screen and everything running on it. */
  computerViewStop(): Promise<void>;
}
