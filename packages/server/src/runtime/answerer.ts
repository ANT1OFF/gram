import type { RequestAnswer } from "@gram/contracts";

/**
 * A person other than the thread's user who answered its card, as the agent is told it: `undefined`
 * when the answer is the user's own, or nobody signed in to say.
 */
export const otherAnswerer = (
  answeredBy: string | undefined,
  startedBy: string | undefined,
): string | undefined =>
  answeredBy !== undefined && startedBy !== undefined && answeredBy !== startedBy
    ? `${answeredBy}, not the thread's user,`
    : undefined;

/** `answer` with who declined it, when that was someone other than the thread's user. */
export const withOtherAnswerer = (
  answer: RequestAnswer,
  other: string | undefined,
): RequestAnswer =>
  other === undefined ||
  !(
    (answer.kind === "approval" && answer.decision === "deny") ||
    (answer.kind === "plan" && answer.decision === "reject")
  )
    ? answer
    : {
        ...answer,
        message: `${other} declined this${answer.message === undefined ? "." : `: ${answer.message}`}`,
      };
