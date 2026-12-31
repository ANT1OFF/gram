import { InvalidState, type Thread, type ThreadId, type WorkspaceState } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { currentCaller, mayReachThread, type OwnerOf } from "./ownership.ts";

/** What someone is told who would change a workspace, or act on a thread of one, that isn't theirs. */
export const NOT_YOUR_WORKSPACE =
  "That workspace is someone else's. You can read it, but only its owner changes it or writes to its agents.";

type OwnedWorkspace = Pick<WorkspaceState, "owner" | "workspace">;

/**
 * The rule. Whether this fiber's caller may change a workspace and act on its threads: anyone where
 * it has no `owner`, else its owner, their agents, its own agents (`Caller.workspaceId`), and the
 * server's own work.
 */
export const mayChangeWorkspace = ({ owner, workspace }: OwnedWorkspace): Effect.Effect<boolean> =>
  owner === undefined
    ? Effect.succeed(true)
    : Effect.map(
        currentCaller,
        (caller) =>
          caller === undefined || caller.person === owner || caller.workspaceId === workspace.id,
      );

/** Refused, with why, unless this fiber's caller may change `state` (`mayChangeWorkspace`). */
export const admitOwner = (state: OwnedWorkspace): Effect.Effect<void, InvalidState> =>
  Effect.flatMap(mayChangeWorkspace(state), (ok) =>
    ok ? Effect.void : Effect.fail(new InvalidState({ message: NOT_YOUR_WORKSPACE })),
  );

/** What says whose workspace a thread is in, as `ThreadStore` has it. */
export interface ThreadsAndWorkspaces {
  readonly getThread: (threadId: ThreadId) => Effect.Effect<Thread, unknown>;
  readonly getWorkspace: (
    workspaceId: WorkspaceState["workspace"]["id"],
  ) => Effect.Effect<WorkspaceState, unknown>;
}

/** `mayChangeWorkspace` by its id. One that isn't there is left to its caller's not-found. */
export const mayChangeWorkspaceAt = (
  store: Pick<ThreadsAndWorkspaces, "getWorkspace">,
  workspaceId: WorkspaceState["workspace"]["id"],
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    if ((yield* currentCaller) === undefined) return true;
    const state = yield* store
      .getWorkspace(workspaceId)
      .pipe(Effect.orElseSucceed(() => undefined));
    return state === undefined || (yield* mayChangeWorkspace(state));
  });

/** Whether this fiber's caller may act on a thread, by the workspace it belongs to. */
export const mayActOnThread = (
  store: ThreadsAndWorkspaces,
  threadId: ThreadId,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    if ((yield* currentCaller) === undefined) return true;
    const thread = yield* store.getThread(threadId).pipe(Effect.orElseSucceed(() => undefined));
    return (
      thread?.workspaceId === undefined || (yield* mayChangeWorkspaceAt(store, thread.workspaceId))
    );
  });

/** Whether this fiber's caller may write to a thread: by its machines, and by its workspace. */
export const mayWriteIn = (
  store: ThreadsAndWorkspaces,
  ownerOf: OwnerOf,
  threadId: ThreadId,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    return (
      (yield* mayReachThread(store.getThread, ownerOf, threadId)) &&
      (yield* mayActOnThread(store, threadId))
    );
  });
