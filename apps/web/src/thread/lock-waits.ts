import type { ThreadSummary } from "@gram/contracts";

export const lockLines = (
  thread: ThreadSummary["thread"] | undefined,
  byId: Readonly<Record<string, ThreadSummary | undefined>>,
) =>
  (thread?.lockWaits ?? []).map(({ name, behind }) => {
    const other = byId[behind]?.thread;
    const title =
      thread?.workspaceId && other?.workspaceId === thread.workspaceId ? other.title : undefined;
    return name + " queued behind " + (title || "another worker");
  });
