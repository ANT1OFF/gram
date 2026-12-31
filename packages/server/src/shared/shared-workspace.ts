import type { Thread, WorkspaceId } from "@gram/contracts";
import { isSharedWorkspaceId } from "@gram/contracts/server";

/**
 * The workspace whose shared folder `thread` has: none where it is in no workspace, or where its
 * profile keeps it from the folder (`ThreadProfile.sharedFolder`), by its tools as by its session.
 */
export const sharedWorkspaceOf = (
  thread: Pick<Thread, "workspaceId" | "profile">,
): WorkspaceId | undefined => {
  const { workspaceId, profile } = thread;
  if (workspaceId === undefined || profile?.sharedFolder === "none") return undefined;
  return isSharedWorkspaceId(workspaceId) ? workspaceId : undefined;
};
