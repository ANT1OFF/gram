import type { WorkspaceId } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import { COALESCE_WINDOW_MS } from "../wake-policy.ts";

/** The wake reason a digest of only held, `later` items gives. */
export const COALESCED_REASON = "updates held for a quiet while";

const keyOf = (workspaceId: WorkspaceId) => `coalesce:${workspaceId}`;

/**
 * A digest with nothing `now` in it waits: its `later` items ride along on the next one that goes.
 * Should none go within `COALESCE_WINDOW_MS` of the first, one goes for them alone. Armed once per
 * wait; `release` drops it when a digest has gone.
 */
export const makeCoalesce = (deps: {
  readonly alarms: FiberMap.FiberMap<string>;
  readonly wake: (
    workspaceId: WorkspaceId,
    reason: string,
    withoutDiff: boolean,
  ) => Effect.Effect<void>;
}) => ({
  hold: (workspaceId: WorkspaceId) =>
    FiberMap.run(
      deps.alarms,
      keyOf(workspaceId),
      Effect.sleep(Duration.millis(COALESCE_WINDOW_MS)).pipe(
        Effect.andThen(deps.wake(workspaceId, COALESCED_REASON, true)),
      ),
      { onlyIfMissing: true },
    ).pipe(Effect.asVoid),
  release: (workspaceId: WorkspaceId) => FiberMap.remove(deps.alarms, keyOf(workspaceId)),
});
