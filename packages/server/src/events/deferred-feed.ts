import { deferringFeed, type ThreadFeedEvent } from "@gram/contracts";
import * as Stream from "effect/Stream";

/** A thread feed for a client that reads long tool output when its row opens (`deferOutputs`). */
export const deferredFeed = <E, R>(
  feed: Stream.Stream<ThreadFeedEvent, E, R>,
): Stream.Stream<ThreadFeedEvent, E, R> =>
  Stream.suspend(() => {
    const defer = deferringFeed();
    return feed.pipe(
      Stream.map(defer),
      Stream.filter((event) => event !== undefined),
    );
  });
