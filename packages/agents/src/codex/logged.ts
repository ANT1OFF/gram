import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

/** Logs a failure of work nobody waits for as `what`; being interrupted is no failure. */
export const failureLogged = (what: string) =>
  Effect.onError((cause: Cause.Cause<unknown>) =>
    Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logError(what, cause),
  );
