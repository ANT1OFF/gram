import * as Data from "effect/Data";

/**
 * A steer the agent may or may not have taken: its answer came too late, or not at all, to say.
 * A session's `steer` dies with it. Its caller reports it and never delivers the input again, since
 * the agent may already be acting on it.
 */
export class SteerUnconfirmed extends Data.TaggedError("SteerUnconfirmed")<{
  readonly message: string;
}> {}

/**
 * How long a steer sent to an agent may go unanswered: neither taken, refused nor failed. Past it the
 * steer is unconfirmed, so a silent agent never holds its thread or its sender.
 */
export const STEER_ANSWER_WITHIN_MS = 120_000;

/** Whether `defect`, what a session's `steer` died with, is `SteerUnconfirmed`. */
export const isSteerUnconfirmed = (defect: unknown): defect is SteerUnconfirmed =>
  defect instanceof SteerUnconfirmed;
