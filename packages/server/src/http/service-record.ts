import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { HttpServerResponse } from "../platform/unstable.ts";
import { profileStartRecordOf } from "../thread-profiles/routes.ts";
import { SERVICE_ROLE } from "./fronted-identity.ts";
import { MACHINES_JOBS_GET_PATH, MACHINES_STOP_STATUS_PATH } from "./host-stop-routes.ts";
import { MACHINES_LIST_PATH } from "./machine-routes.ts";

const SERVICE_READS: ReadonlySet<string> = new Set([
  MACHINES_LIST_PATH,
  MACHINES_STOP_STATUS_PATH,
  MACHINES_JOBS_GET_PATH,
]);

/**
 * Records a fronting platform's own call and how it ended, as a member's is. A read that was
 * answered isn't recorded: a platform polls them, up to once a second while a machine is away, so
 * they would fill the record with nothing done, and the database would never be at rest for whoever
 * copies it when it changes.
 */
export const recordServiceCall = <E>(
  store: Pick<ThreadStore["Service"], "appendActorEvents"> | undefined,
  service: { readonly id: string; readonly name: string; readonly path: string },
  exit: Exit.Exit<HttpServerResponse.HttpServerResponse, E>,
): Effect.Effect<void> => {
  const answered = Exit.isSuccess(exit) ? exit.value : undefined;
  if (store === undefined || (answered?.status === 200 && SERVICE_READS.has(service.path)))
    return Effect.void;
  return store
    .appendActorEvents([
      {
        at: Date.now(),
        actor: { id: service.id, name: service.name, role: SERVICE_ROLE },
        action: service.path,
        data:
          answered !== undefined
            ? { status: answered.status, ...profileStartRecordOf(answered) }
            : Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
              ? { interrupted: true }
              : { failed: true },
      },
    ])
    .pipe(
      Effect.asVoid,
      Effect.catchCause((cause) => Effect.logError("a service call went unrecorded", cause)),
    );
};
