import type { PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type { UserInput } from "@gram/contracts";
import {
  CLOSED_REQUEST_TEXT,
  interruptNote,
  senderOf,
  WITHDRAWN_REQUEST_TEXT,
} from "../interruption.ts";

/**
 * How the CLI answers every tool call an interrupt cut off, which Gram can't replace: the note an
 * interrupting steer carries names who really sent it and says these words are wrong.
 */
export const CLI_CUT_OFF_TEXT = "The user doesn't want to take this action right now. STOP…";

/** An interrupting steer's input, with the note that corrects the CLI's answer to what it cut off. */
export const withInterruptNote = (input: UserInput): UserInput => ({
  ...input,
  text: `${input.text}\n\n${interruptNote(senderOf(input), CLI_CUT_OFF_TEXT)}`,
});

/** The answer to a `canUseTool` call the SDK aborted, as an interrupt does. */
export const CANCELLED: PermissionResult = { behavior: "deny", message: WITHDRAWN_REQUEST_TEXT };

/** The answer to a `canUseTool` call still open when the session closes. */
export const CLOSED: PermissionResult = { behavior: "deny", message: CLOSED_REQUEST_TEXT };
