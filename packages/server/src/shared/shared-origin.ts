import type { InvalidState, WorkspaceId } from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export interface SharedOriginShape {
  /**
   * Before a workspace's shared folder is first opened or copied: it has what the deployment's copy
   * has. Fails while that can't be told, since a change made meanwhile would start another history.
   */
  readonly ready: (workspaceId: WorkspaceId) => Effect.Effect<void, InvalidState>;
}

/** Where shared folders come from when this disk isn't their first; nowhere, without a copy. */
export const SharedOrigin = Context.Reference<SharedOriginShape>("@gram/server/SharedOrigin", {
  defaultValue: () => ({ ready: () => Effect.void }),
});
