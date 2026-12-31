import type { ThreadId, TurnId } from "@gram/contracts";
import type { DecisionAssignee } from "@gram/contracts/server";
import type { AnswerProof } from "./answer-proof.ts";

/** What the decision hook said about an approval it sent to a person, for its `ask.opened`. */
export interface Withheld {
  /** Why nobody signed in through a proxy can allow it. */
  readonly allowWithheld?: string;
  /** Why they can't answer it at all. */
  readonly answerWithheld?: string;
}

export interface AskNote {
  /** The decision hook's call that asked, where one did. */
  readonly decisionId?: string;
  readonly assignees?: ReadonlyArray<DecisionAssignee>;
  readonly title?: string;
  readonly withheld?: Withheld;
}

/** A person's answer to a card, for its `ask.resolved`. */
export interface AnswerNote {
  readonly decision?: "approve" | "reject";
  readonly answeredBy?: string;
  /** The request the answer came in, where it came as one (`ask-answer.ts`). */
  readonly proof?: AnswerProof;
  /**
   * For a Done to an item of Waiting on you: the time of the resolution it is the answer of. The
   * note is the item's answer only when the item was resolved at that time, by its person, so a
   * Done refused, or beaten by another, never lends its proof to the resolution that happened.
   */
  readonly resolvedAt?: number;
}

/** A turn that a restart or the loss of its machine cut off. */
export interface CutTurn {
  readonly threadId: ThreadId;
  readonly turnId: TurnId;
  /** When the turn began, epoch ms. */
  readonly startedAt: number;
}
