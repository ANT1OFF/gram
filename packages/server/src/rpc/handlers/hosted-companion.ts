import {
  type HostedCompanionEvent,
  HostedCompanionRpcs,
  HostedCompanionUnsent,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { HostedCompanions } from "../../embedding/hosted-companions.ts";
import { type Handlers, logDefects } from "./common.ts";

const BUFFERED = 4;

const hostedCompanionHandlers = Effect.gen(function* () {
  const companions = yield* HostedCompanions;
  return {
    "hostedCompanion.targets": () => Effect.promise(() => companions.targets()),
    "hostedCompanion.watch": (where) =>
      Stream.callback<HostedCompanionEvent>(
        (queue) =>
          Effect.acquireRelease(
            Effect.sync(() =>
              companions.watch(where, (event) => {
                Queue.offerUnsafe(queue, event);
              }),
            ),
            (end) => Effect.sync(end),
          ),
        { bufferSize: BUFFERED, strategy: "sliding" },
      ),
    "hostedCompanion.send": (say) =>
      Effect.promise(() => companions.send(say)).pipe(
        Effect.flatMap((problem) =>
          problem === undefined
            ? Effect.void
            : Effect.fail(new HostedCompanionUnsent({ message: problem.text, problem })),
        ),
      ),
  } satisfies Partial<Handlers>;
});

/** The `hostedCompanion.*` group's handler layer. */
export const HostedCompanionHandlersLive = HostedCompanionRpcs.toLayer(
  Effect.map(hostedCompanionHandlers, (handlers) =>
    HostedCompanionRpcs.of(logDefects(HostedCompanionRpcs, handlers)),
  ),
).pipe(Layer.provide(HostedCompanions.layer));
