import * as Data from "effect/Data";

/**
 * A steer the agent may or may not have taken: its answer came too late, or not at all, to say.
 * A session's `steer` dies with it. Its caller reports it and never delivers the input again, since
 * the agent may already be acting on it.
 */
export class SteerUnconfirmed extends Data.TaggedError("SteerUnconfirmed")<{
  readonly message: string;
}> {}

/** Whether `defect`, what a session's `steer` died with, is `SteerUnconfirmed`. */
export const isSteerUnconfirmed = (defect: unknown): defect is SteerUnconfirmed =>
  defect instanceof SteerUnconfirmed;
