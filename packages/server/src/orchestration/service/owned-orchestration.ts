import { InvalidState, type ThreadId, type WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import {
  mayActOnThread,
  mayChangeWorkspaceAt,
  NOT_YOUR_WORKSPACE,
} from "../../host/workspace-owner.ts";
import type { ThreadStoreShape } from "../../persistence/thread-store.ts";
import type { OrchestrationShape } from "./shape.ts";

const refused = (threadId?: ThreadId) => (ok: boolean) =>
  ok
    ? Effect.void
    : Effect.fail(
        new InvalidState({
          message: NOT_YOUR_WORKSPACE,
          ...(threadId === undefined ? {} : { threadId }),
        }),
      );

/**
 * The orchestration service with everything a person does to a workspace refused to anyone but its
 * owner (`host/workspace-owner.ts`). The tools of the workspace's own orchestrator name no
 * workspace, and what makes or opens one is admitted where it finds it (`reader-workspaces.ts`).
 */
export const ownedOrchestration = (
  service: OrchestrationShape,
  store: Pick<ThreadStoreShape, "getThread" | "getWorkspace">,
): OrchestrationShape => {
  const admit = (workspaceId: WorkspaceId) =>
    Effect.flatMap(mayChangeWorkspaceAt(store, workspaceId), refused());
  const admitThread = (threadId: ThreadId) =>
    Effect.flatMap(mayActOnThread(store, threadId), refused(threadId));
  const held =
    <Rest extends ReadonlyArray<unknown>, A, E>(
      act: (workspaceId: WorkspaceId, ...rest: Rest) => Effect.Effect<A, E>,
    ) =>
    (workspaceId: WorkspaceId, ...rest: Rest): Effect.Effect<A, E | InvalidState> =>
      Effect.andThen(admit(workspaceId), act(workspaceId, ...rest));
  return {
    ...service,
    removeWorkspace: held(service.removeWorkspace),
    setCharter: held(service.setCharter),
    changeCharter: held(service.changeCharter),
    editCharter: held(service.editCharter),
    setPaused: held(service.setPaused),
    changePaused: held(service.changePaused),
    setStage: held(service.setStage),
    setGroup: held(service.setGroup),
    archiveFeature: held(service.archiveFeature),
    setFeaturePaused: held(service.setFeaturePaused),
    renameFeature: held(service.renameFeature),
    releaseHeldBrief: held(service.releaseHeldBrief),
    handoff: held(service.handoff),
    retrySwitch: held(service.retrySwitch),
    cancelSwitch: held(service.cancelSwitch),
    detach: (threadId) => Effect.andThen(admitThread(threadId), service.detach(threadId)),
    joinWorkspace: (threadId, workspaceId, input) =>
      admitThread(threadId).pipe(
        Effect.andThen(admit(workspaceId)),
        Effect.andThen(service.joinWorkspace(threadId, workspaceId, input)),
      ),
  };
};
