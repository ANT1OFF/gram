import type { ComputerViewEvent, ThreadId } from "@gram/contracts";

/** What the feed yields: the server's events, and `dropped` each time the connection to it is lost. */
export type ComputerViewFeedEvent = ComputerViewEvent | { readonly type: "dropped" };

/** `computerView.*`: the private screen an agent uses in the background, to watch and to stop. */
export interface ComputerViewApi {
  /**
   * The screen now, then each change and frame, reopened after a dropped connection. `frames`
   * false leaves the pictures out. Throws when the server can run no private screen, is older than
   * this, or keeps the screen from whoever asks.
   */
  computerViewFeed(signal: AbortSignal, frames?: boolean): AsyncIterable<ComputerViewFeedEvent>;
  /** Ends `threadId`'s screen and everything running on it; no other thread's. */
  computerViewStop(threadId: ThreadId): Promise<void>;
}
