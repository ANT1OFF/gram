import type {
  AppToolApprovalResolution,
  PermissionMode,
  RequestId,
  ThreadId,
} from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

/** Why one answer of `respondMany` wasn't given, in words a row of the inbox can show. */
export const respondFailure = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause);
  const tag =
    typeof error === "object" && error !== null && "_tag" in error ? error._tag : undefined;
  if (tag === "RequestNotFound") return "That request has already been answered.";
  if (tag === "ThreadNotFound") return "That thread is closed.";
  return error instanceof Error && error.message !== "" ? error.message : "The answer failed.";
};

/** How a card of the server's own was settled, as its caller and the log keep it. */
export const approvalResolution = (
  threadId: ThreadId,
  requestId: RequestId,
  toolName: string,
  origin: AppToolApprovalResolution["origin"],
  reason: string,
  permissionMode?: PermissionMode,
) =>
  Effect.gen(function* () {
    const resolution = {
      threadId,
      requestId,
      origin,
      reason,
      resolvedAt: yield* Clock.currentTimeMillis,
      ...(permissionMode === undefined ? {} : { permissionMode }),
    };
    yield* Effect.logInfo("app tool approval resolved").pipe(
      Effect.annotateLogs({ ...resolution, toolName }),
      Effect.catchCause(() =>
        Effect.sync(() => {
          if (origin === "runtime" && !resolution.reason.endsWith("-cleanup-failed")) {
            resolution.reason += "-cleanup-failed";
          }
        }),
      ),
    );
    return resolution;
  });
