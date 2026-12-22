import type { ThreadId, WorkspaceId } from "@gram/contracts";

import { lazyPart } from "@/lib/lazy-part";
import { useRouteThreadId } from "@/shell/route-params";
import { useThreadsStore } from "@/stores/threads";

import { useShipStore } from "./work-ship";

const shipParts = lazyPart(() => import("./work-ship-sheet"));
const actionParts = lazyPart(() => import("./work-actions"));

/** Ship for one workspace, in the phone's Work header. */
export function ShipButton({
  workspaceId,
  className,
}: {
  workspaceId: WorkspaceId;
  className?: string | undefined;
}) {
  const parts = shipParts.useModule(true);
  return parts === undefined ? null : (
    <parts.ShipButton workspaceId={workspaceId} className={className} />
  );
}

/**
 * The title bar's Ship on an orchestrator with something ready: how many a person said look good,
 * and the way into the sheet. The one filled button there, until a piece of work is open.
 */
export function TitlebarShip({ className }: { className?: string }) {
  const threadId = useRouteThreadId();
  const thread = useThreadsStore((s) =>
    threadId === undefined ? undefined : s.byId[threadId]?.thread,
  );
  const workspaceId = thread?.role === "orchestrator" ? thread.workspaceId : undefined;
  return workspaceId === undefined ? null : (
    <ShipButton key={workspaceId} workspaceId={workspaceId} className={className} />
  );
}

/** The Ship sheet, over whichever view asked for it. */
export function ShipSheet() {
  const parts = shipParts.useModule(useShipStore((s) => s.open !== undefined));
  return parts === undefined ? null : <parts.ShipSheet />;
}

/** On a phone, what a person says about a worker's changes, along the foot of its Diff and PR. */
export function PhoneWorkBar({ threadId }: { threadId: ThreadId }) {
  const parts = actionParts.useModule(true);
  return parts === undefined ? null : <parts.PhoneWorkBar threadId={threadId} />;
}
