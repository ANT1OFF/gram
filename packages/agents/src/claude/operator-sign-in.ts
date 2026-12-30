import type { AgentEvent } from "@gram/contracts";

/** What a session on that sign-in says when it doesn't start: no value of it can be in there. */
export const OPERATOR_START_FAILED =
  "Claude Code didn't start with the sign-in this machine's operator gave it.";

/** Why such a session ended on an error, for the same reason. */
export const OPERATOR_ENDED = "error: Claude Code stopped unexpectedly";

/** What such a turn that failed says; what kind of failure it was goes with it (`AgentFailure`). */
export const OPERATOR_TURN_FAILED = "Claude Code ended the turn with an error.";

/** What stands for a warning or an error of Claude Code's own in such a session. */
export const OPERATOR_NOTICE = "Claude Code reported a problem.";

/**
 * The sign-in a provisioned machine's operator gave its host when it started it, for a session that
 * loads no settings file (`dreamFilesOnly`). It comes with the host's own start and from no file,
 * so nothing a session writes on the machine changes it.
 */
export interface OperatorSignIn {
  /** Where the model's API is: `ANTHROPIC_BASE_URL`. */
  readonly baseUrl?: string;
  /**
   * The command Claude Code itself runs for its key. It goes on the command line, which any
   * process there can read, so it names where the key is and holds none.
   */
  readonly apiKeyHelper: string;
}

/** `event` with none of Claude Code's own words about what went wrong: only the kind is kept. */
export const withoutItsWords = (event: AgentEvent): AgentEvent => {
  if (event.type === "turnEnd" && event.error !== undefined)
    return { ...event, error: OPERATOR_TURN_FAILED };
  if (event.type === "notice" && event.level !== "info")
    return { type: "notice", level: event.level, message: OPERATOR_NOTICE };
  return event;
};
