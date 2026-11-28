import type { PauseReason } from "./orchestration.ts";

/** Who lifts a pause of this reason, as the orchestrator is told it. */
export const pauseLiftedBy = (reason: PauseReason): string =>
  reason === "user"
    ? "Only the user can resume it"
    : reason === "parked"
      ? "Unparking the orchestrator resumes it"
      : "The user, or Gram once the orchestrator is reachable, resumes it";
