import type { UserInput } from "@gram/contracts";

/**
 * Who cut a turn off: the user, another thread (by its title when it acted), or Gram itself, and
 * optionally how (pausing a feature, a restart). Never "the user" for what a thread or Gram did.
 */
export type CutOffBy = (
  | { readonly kind: "user" }
  | { readonly kind: "thread"; readonly title: string; readonly orchestrator?: boolean }
  | { readonly kind: "gram" }
) & { readonly why?: string };

/** Who sent `input`: the thread named in its `origin`, else the user. */
export const senderOf = (input: UserInput): CutOffBy =>
  input.origin === undefined
    ? { kind: "user" }
    : {
        kind: "thread",
        title: input.origin.title,
        ...(input.origin.role === "orchestrator" ? { orchestrator: true } : {}),
      };

const quotedOnOneLine = (title: string) => `"${title.replace(/["\r\n]+/g, " ").trim()}"`;

const nameOf = (by: CutOffBy): string => {
  const who =
    by.kind === "user"
      ? "The user"
      : by.kind === "gram"
        ? "Gram"
        : `${by.orchestrator === true ? "The orchestrator" : "The thread"} ${quotedOnOneLine(by.title)}`;
  return by.why === undefined ? who : `${who} (${by.why})`;
};

/**
 * Added to a message that interrupts a turn. `cliSays` is the words the agent's CLI answers each
 * cut-off tool call with, where it says more than that the call stopped, so the note can say they
 * are wrong.
 */
export const interruptNote = (by: CutOffBy, cliSays?: string): string =>
  `(${nameOf(by)} sent this to interrupt your turn. ${
    cliSays === undefined
      ? "A tool call it cut off was stopped, not refused"
      : `A tool call it cut off got "${cliSays}": that is the CLI's generic wording and wrong here, nothing was refused`
  }. Read this message first, then run the call again if it is still needed.)`;

/** Added to the first message after a turn was stopped, whatever the cut-off calls' results say. */
export const stopNote = (by: CutOffBy): string =>
  `(${nameOf(by)} stopped your last turn. A tool call the stop cut off was not refused, whatever its result says: read this message, then decide whether the call is still needed.)`;

/** The answer to an approval request Gram withdrew because its turn was cut off. */
export const WITHDRAWN_REQUEST_TEXT =
  "Gram withdrew this request when the turn was cut off, before anyone answered it. Nobody denied it.";

/** The answer to an approval request still open when Gram closed its session. */
export const CLOSED_REQUEST_TEXT =
  "Gram closed the session before anyone answered this request. Nobody denied it.";
