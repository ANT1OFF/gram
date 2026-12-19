import { ComputerViewRpcs, InvalidState, type ComputerViewEvent } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { ComputerScreens, type ComputerScreensShape } from "../../computer/screens.ts";
import { CompanionReach, companionScreen } from "../companion-reach.ts";
import { logDefects, type Handlers } from "./common.ts";

const BUFFERED = 8;

const computerViewHandlers = Effect.gen(function* () {
  const screens = Option.getOrUndefined(yield* Effect.serviceOption(ComputerScreens));
  const live: Effect.Effect<ComputerScreensShape, InvalidState> = Effect.suspend(() => {
    const why =
      screens === undefined ? "This server runs no private screen." : screens.unavailable();
    return screens === undefined || why !== undefined
      ? Effect.fail(new InvalidState({ message: why ?? "This server runs no private screen." }))
      : Effect.succeed(screens);
  });
  return {
    "computerView.subscribe": ({ frames }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const watched = yield* live;
          const reach = yield* Effect.serviceOption(CompanionReach);
          let lastOwner: string | undefined;
          const events = Stream.callback<{
            readonly event: ComputerViewEvent;
            readonly owner: string | undefined;
          }>(
            (queue) =>
              Effect.acquireRelease(
                Effect.sync(() =>
                  watched.watch((event) => {
                    lastOwner = watched.owner() ?? lastOwner;
                    Queue.offerUnsafe(queue, { event, owner: lastOwner });
                  }, frames !== false),
                ),
                (end) => Effect.sync(end),
              ),
            { bufferSize: BUFFERED, strategy: "sliding" },
          );
          return Option.isNone(reach)
            ? Stream.map(events, (seen) => seen.event)
            : events.pipe(Stream.mapEffect(companionScreen(reach.value)), Stream.flattenIterable);
        }),
      ),
    "computerView.stop": ({ threadId }) =>
      live.pipe(
        Effect.flatMap((watched) => Effect.promise(() => watched.stop(threadId))),
        Effect.asVoid,
      ),
  } satisfies Partial<Handlers>;
});

/** The `computerView.*` group's handler layer. */
export const ComputerViewHandlersLive = ComputerViewRpcs.toLayer(
  Effect.map(computerViewHandlers, (handlers) =>
    ComputerViewRpcs.of(logDefects(ComputerViewRpcs, handlers)),
  ),
);
