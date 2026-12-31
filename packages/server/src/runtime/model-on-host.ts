import type { ModelRef } from "@gram/contracts";
import { HostFailed } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import { STOPPING } from "../host/stop.ts";

const REDIAL_RETRY = Schedule.spaced("1 second").pipe(Schedule.upTo({ duration: "2 minutes" }));

/**
 * The model wanted for a session on another machine, starting with `unsure`, one the session may
 * not have yet. `set` asks for it now; when the machine doesn't answer, the wish stays, and
 * `settled`, run before each message, asks again for as long as a message waits for its machine.
 */
export const modelOnHost = (
  apply: (model: ModelRef) => Effect.Effect<void, HostFailed>,
  unsure: ModelRef | undefined,
) =>
  Effect.gen(function* () {
    const wanted = yield* Ref.make(unsure);
    const ask = Effect.gen(function* () {
      const model = yield* Ref.get(wanted);
      if (model === undefined) return;
      yield* apply(model);
      yield* Ref.update(wanted, (now) => (now === model ? undefined : now));
    });
    return {
      settled: ask.pipe(
        Effect.retry({ schedule: REDIAL_RETRY, while: (error) => error.message !== STOPPING }),
        Effect.catchDefect(() =>
          Effect.fail(new HostFailed({ message: "The agent refused the thread's model." })),
        ),
      ),
      set: (model: ModelRef) => Ref.set(wanted, model).pipe(Effect.andThen(ask)),
    };
  });
