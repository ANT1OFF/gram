import { ThreadId, WorkspaceId } from "@gram/contracts";
import { useLocation } from "@tanstack/react-router";
import { useEffect } from "react";

import { useThreadsStore } from "@/stores/threads";

/**
 * The place the window was on before it opened a New form: a thread, a workspace's own page (its
 * memory, files or settings), or somewhere that is neither, such as home or Usage.
 */
export type CameFrom =
  | { readonly kind: "thread"; readonly threadId: ThreadId }
  | { readonly kind: "workspace"; readonly workspaceId: WorkspaceId }
  | { readonly kind: "nowhere" };

const THREAD = /^\/t\/([^/]+)/;
const WORKSPACE_PAGE = /^\/(?:w|settings\/workspaces)\/([^/]+)/;

const isAside = (pathname: string) =>
  pathname === "/new" ||
  pathname === "/new-task" ||
  pathname === "/new-workspace" ||
  pathname === "/settings" ||
  pathname.startsWith("/settings/");

/**
 * The place `pathname` is, or `undefined` for one opened on the way somewhere: a New form (so
 * switching between them keeps where they were opened from) and Settings, except a workspace's
 * own page there.
 */
export const placeOf = (pathname: string): CameFrom | undefined => {
  const thread = THREAD.exec(pathname)?.[1];
  if (thread !== undefined)
    return { kind: "thread", threadId: ThreadId.make(decodeURIComponent(thread)) };
  const workspace = WORKSPACE_PAGE.exec(pathname)?.[1];
  if (workspace !== undefined)
    return { kind: "workspace", workspaceId: WorkspaceId.make(decodeURIComponent(workspace)) };
  return isAside(pathname) ? undefined : { kind: "nowhere" };
};

let cameFrom: CameFrom | undefined;

export const readCameFrom = (): CameFrom | undefined => cameFrom;

/** The workspace of the thread or page a New form is opened from, if it is in one. */
export const workspaceCameFrom = (): WorkspaceId | undefined => {
  if (cameFrom?.kind === "workspace") return cameFrom.workspaceId;
  if (cameFrom?.kind !== "thread") return undefined;
  return useThreadsStore.getState().byId[cameFrom.threadId]?.thread.workspaceId;
};

/** Keeps `readCameFrom` up to date with the route. Mount once. */
export function useRememberCameFrom(): void {
  const pathname = useLocation({ select: (location) => location.pathname });
  useEffect(() => {
    cameFrom = placeOf(pathname) ?? cameFrom;
  }, [pathname]);
}

/** Forgets the place, as a fresh window has none. Tests only. */
export const resetCameFromForTests = (): void => {
  cameFrom = undefined;
};
