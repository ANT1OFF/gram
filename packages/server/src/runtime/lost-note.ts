import type { MachineLostNote } from "./machine-incident.ts";
import { commandDuring } from "./machine-lost.ts";
import type { Runtime } from "./runtime-state.ts";
import { inBackground } from "./working-threads.ts";

/**
 * What the loss of `machine` cut off under a session, read before its open replies and its
 * background work are cleared. Undefined when no machine was lost.
 */
export const lostNoteOf = (
  rt: Runtime,
  machine: string | undefined,
): MachineLostNote | undefined => {
  if (machine === undefined) return undefined;
  const during = commandDuring(
    [...rt.open.values()].flatMap((inFlight) =>
      inFlight.accumulator
        .unfinishedTools()
        .map((id) => inFlight.accumulator.toolPart(id)?.["input"]),
    ),
  );
  return {
    machine,
    ...(during === undefined ? {} : { during }),
    ...(rt.turn === undefined && inBackground(rt) ? { background: true } : {}),
  };
};
