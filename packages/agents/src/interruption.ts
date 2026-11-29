import type { RequestAnswer, UserInput } from "@gram/contracts";

/**
 * Who cut a turn off: the user, another thread (by its title when it acted), or Gram itself, and
 * optionally how (pausing a feature, a restart). Never "the user" for what a thread or Gram did.
 */
export type CutOffBy = (
  | { readonly kind: "user" }
  | { readonly kind: "thread"; readonly title: string; readonly orchestrator?: boolean }
  | { readonly kind: "gram" }
) & { readonly why?: string };

/** Another thread, by its title, as the one that cut a turn off. */
export const threadCutOff = (thread: {
  readonly title: string;
  readonly role?: string | undefined;
}): CutOffBy => ({
  kind: "thread",
  title: thread.title,
  ...(thread.role === "orchestrator" ? { orchestrator: true } : {}),
});

/**
 * What an agent whose protocol carries no reason with a declined call (Codex's "rejected by user",
 * ACP's reject option) is told next, when the deny came with one.
 */
export const declineReason = (answer: RequestAnswer): string | undefined =>
  answer.kind === "approval" && answer.decision === "deny" && answer.message !== undefined
    ? `(Why the last call was declined: ${answer.message})`
    : undefined;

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
      ? "the user"
      : by.kind === "gram"
        ? "Gram"
        : `${by.orchestrator === true ? "the orchestrator" : "the thread"} ${quotedOnOneLine(by.title)}`;
  return by.why === undefined ? who : `${who} (${by.why})`;
};

const capitalised = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/**
 * Added to a message that interrupts a turn. `cliSays` is the words the agent's CLI answers each
 * cut-off tool call with, where it says more than that the call stopped, so the note can say they
 * are wrong.
 */
export const interruptNote = (by: CutOffBy, cliSays?: string): string =>
  `(Sent by ${nameOf(by)} to interrupt you. ${
    cliSays === undefined
      ? "The call it cut off was not refused."
      : `The cut-off call's "${cliSays}" is wrong: nothing was refused.`
  } Read this, then rerun it if still needed.)`;

/** Added to the first message after a turn was stopped, whatever the cut-off calls' results say. */
export const stopNote = (by: CutOffBy): string =>
  `(${capitalised(nameOf(by))} stopped your last turn; a call it cut off was not refused. Rerun it only if what comes next needs it.)`;

/** The answer to an approval request Gram withdrew because its turn was cut off. */
export const WITHDRAWN_REQUEST_TEXT =
  "Gram withdrew this request unanswered when the turn was cut off; nobody denied it.";

/** The answer to an approval request still open when Gram closed its session. */
export const CLOSED_REQUEST_TEXT =
  "Gram closed the session before anyone answered; nobody denied it.";
