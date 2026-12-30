import type { Thread } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

/** Hold the lookup that attributes a queued write until a round or flush returns. */
export const holdThreadLookup = (thread: Thread) => {
  const reading = Deferred.makeUnsafe<void>();
  const resume = Deferred.makeUnsafe<void>();
  let held = false;
  return {
    hold() {
      held = true;
    },
    threads: Effect.gen(function* () {
      if (held) {
        yield* Deferred.succeed(reading, undefined);
        yield* Deferred.await(resume);
      }
      return [thread];
    }),
    reading: Deferred.await(reading),
    release: Deferred.await(reading).pipe(Effect.andThen(Deferred.succeed(resume, undefined))),
  };
};
