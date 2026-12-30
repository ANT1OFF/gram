import { useState } from "react";

import { deviceOutcome, type DeviceOutcome } from "./device-call";
import type { AnyToolPart } from "./parts";

/** Says how a call to the person's computer went, once, to a screen reader that was there before. */
export function DeviceOutcomeSaid({ part }: { part: AnyToolPart }) {
  const [waited] = useState(!part.state.startsWith("output"));
  if (!waited) return null;
  const { label, ended } = deviceOutcome(part) ?? {};
  return (
    <span role="status" className="sr-only">
      {[label, ended].filter(Boolean).join(", ")}
    </span>
  );
}

/** How what the person allowed ended, at the end of its row. */
export const DeviceEnded = ({ outcome }: { outcome: DeviceOutcome }) =>
  outcome.ended === undefined ? null : (
    <span className="shrink-0 text-meta text-muted-foreground">{outcome.ended}</span>
  );
