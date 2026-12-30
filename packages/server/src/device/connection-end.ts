import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

/**
 * What a call on a device's connection comes to once that connection is over: the RPC client fails
 * it with an interruption, which no handler of errors sees and which would end the tool call too.
 */
export const whenConnectionEnds =
  <B>(instead: Effect.Effect<B>) =>
  <A, E, R>(call: Effect.Effect<A, E, R>): Effect.Effect<A | B, E, R> =>
    Effect.catchCauseIf(call, Cause.hasInterruptsOnly, () => instead);
