import {
  effectiveCheckout,
  type HostId,
  hostOf,
  isLocalHost,
  type Thread,
  type WorkspaceId,
} from "@gram/contracts";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import type { WorkerHostsShape } from "../host/worker-host.ts";
import { sharedWorkspaceOf } from "./shared-workspace.ts";

interface SessionFolderDeps {
  readonly get: WorkerHostsShape["get"];
  readonly folderOf: (workspaceId: WorkspaceId) => Effect.Effect<string | undefined>;
  readonly round: (hostId: HostId, workspaceId: WorkspaceId) => Effect.Effect<unknown>;
  readonly keep: (hostId: HostId, workspaceId: WorkspaceId) => Effect.Effect<void>;
  readonly inStepBefore: (
    hostId: HostId,
    workspaceId: WorkspaceId,
  ) => Effect.Effect<boolean, unknown>;
  readonly openedOn: (
    hostId: HostId,
    workspaceId: WorkspaceId,
    hashesByPath: ReadonlyMap<string, string>,
  ) => void;
  readonly waits: {
    readonly round: Duration.Input;
    readonly firstCopy: Duration.Input;
    readonly here: Duration.Input;
  };
}

/** `SharedFoldersShape.forSession`. A folder that is still being brought back goes on in the scope. */
export const folderForSession = (deps: SessionFolderDeps) =>
  Effect.gen(function* () {
    const { waits } = deps;
    const scope = yield* Effect.scope;
    return (thread: Thread): Effect.Effect<string | undefined> =>
      Effect.gen(function* () {
        const workspaceId = sharedWorkspaceOf(thread);
        if (workspaceId === undefined || thread.role === "dream") return undefined;
        const checkout = effectiveCheckout(thread);
        if (isLocalHost(checkout)) return yield* deps.folderOf(workspaceId);
        const hostId = hostOf(checkout);
        const host = yield* deps.get(hostId).pipe(Effect.option);
        if (host._tag === "None" || host.value.shared === undefined) {
          yield* Effect.logWarning(
            host._tag === "None"
              ? "shared folder: a session opens without one, as its machine is away"
              : "shared folder: a session opens without one, as its machine keeps none",
          ).pipe(Effect.annotateLogs({ threadId: thread.id, hostId, workspaceId }));
          return undefined;
        }
        const { shared } = host.value;
        const opening = yield* deps
          .folderOf(workspaceId)
          .pipe(Effect.forkIn(scope, { startImmediately: true }));
        const soon = yield* Fiber.join(opening).pipe(Effect.timeoutOption(waits.here));
        if (Option.getOrUndefined(soon) === undefined) {
          const { path } = yield* shared.open(workspaceId);
          const { entries } = yield* shared.list(workspaceId);
          if (entries.length > 0) {
            deps.openedOn(
              hostId,
              workspaceId,
              new Map(entries.map((entry) => [entry.path, entry.sha256])),
            );
            yield* Effect.logInfo(
              "shared folder: a session opens on its machine's earlier copy, as the folder here isn't back yet",
            ).pipe(Effect.annotateLogs({ threadId: thread.id, hostId, workspaceId }));
            yield* deps.keep(hostId, workspaceId);
            return path;
          }
        }
        const own = yield* Fiber.join(opening);
        if (own === undefined) return undefined;
        const { path } = yield* shared.open(workspaceId);
        const metBefore = yield* deps.inStepBefore(hostId, workspaceId);
        yield* deps
          .round(hostId, workspaceId)
          .pipe(Effect.timeoutOption(metBefore ? waits.round : waits.firstCopy), Effect.asVoid);
        yield* deps.keep(hostId, workspaceId);
        return path;
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("shared folder: a session opens without one").pipe(
            Effect.annotateLogs({ threadId: thread.id, cause: String(cause) }),
            Effect.as(undefined),
          ),
        ),
      );
  });
