import type { PauseReason } from "./orchestration.ts";

/** Who lifts a pause of this reason, as the orchestrator is told it. */
export const pauseLiftedBy = (reason: PauseReason): string =>
  reason === "user"
    ? "Only the user can resume it"
    : reason === "parked"
      ? "It resumes when the orchestrator's thread is unparked"
      : "The user can resume it, and Gram may lift it by itself once the orchestrator can be reached";
