import type { ThreadId, WorkspaceId } from "@gram/contracts";
import { useMemo } from "react";

import { useSubscription } from "@/lib/effects";
import { createStatusHold, type StatusHold } from "@/sidebar/hysteresis";
import { PLACE_HOLD_MS, useShownStatuses } from "@/sidebar/use-held-statuses";

import type { WorkersByTab } from "./workers-model";
import { groupedAtOnce, rowGroups, type Stages, type StatusGroupId } from "./workers-panel-model";

interface SharedHold {
  readonly hold: StatusHold<ThreadId, StatusGroupId>;
  readonly retain: () => () => void;
}

const holds = new Map<WorkspaceId, SharedHold>();

function createSharedHold(workspaceId: WorkspaceId): SharedHold {
  const hold = createStatusHold<ThreadId, StatusGroupId>(PLACE_HOLD_MS, groupedAtOnce);
  let users = 0;
  const shared: SharedHold = {
    hold,
    retain: () => {
      users++;
      holds.set(workspaceId, shared);
      return () => {
        if (--users > 0) return;
        hold.dispose();
        if (holds.get(workspaceId) === shared) holds.delete(workspaceId);
      };
    },
  };
  return shared;
}

/**
 * The group each of a workspace's workers is listed under (`rowGroups`), kept while it rests between
 * two turns (`useHeldStatuses`). The list, the pane's switcher and ↑ ↓ share one hold per workspace,
 * so they never disagree on where a row stands; it starts afresh once none of them is shown.
 */
export function usePlacedGroups(
  workspaceId: WorkspaceId,
  tabs: WorkersByTab,
  needing: ReadonlySet<ThreadId>,
  stages?: Stages,
): ReadonlyMap<ThreadId, StatusGroupId> {
  const shared = useMemo(
    () => holds.get(workspaceId) ?? createSharedHold(workspaceId),
    [workspaceId],
  );
  useSubscription(() => shared.retain(), [shared]);
  return useShownStatuses(
    shared.hold,
    useMemo(() => rowGroups(tabs, needing, stages), [tabs, needing, stages]),
  );
}
