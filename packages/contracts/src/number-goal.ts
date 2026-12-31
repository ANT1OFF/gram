import * as Schema from "effect/Schema";
import { JobCommand } from "./worker-job.ts";

/** The most tries a goal may have, whoever sets it. */
export const MAX_GOAL_TRIES = 20;
export const GOAL_TRIES = 5;

const Finite = Schema.Finite;
const ShortText = Schema.NonEmptyString.check(Schema.isMaxLength(80));

/** What a goal's number is: the seconds its command takes, or the last number it prints. */
export const GoalReads = Schema.Literals(["seconds", "output"]);
export type GoalReads = typeof GoalReads.Type;

export const GoalDirection = Schema.Literals(["atMost", "atLeast"]);
export type GoalDirection = typeof GoalDirection.Type;

export const GoalReading = Schema.Struct({
  /** Epoch ms. */
  at: Schema.Number,
  /** Absent when the command failed or printed no number. */
  value: Schema.optionalKey(Finite),
  /** What the agent had changed since the reading before, in its words. */
  change: Schema.optionalKey(ShortText),
});
export type GoalReading = typeof GoalReading.Type;

/**
 * A number a thread works towards. Gram runs the command and reads the number itself, so a reading
 * is never the agent's own claim. The first reading is where the thread started; each one after it
 * is a try.
 */
export const NumberGoal = Schema.Struct({
  id: Schema.String,
  title: ShortText,
  command: JobCommand,
  reads: GoalReads,
  /** What the number counts, for an `output` goal: "MB", "errors". */
  unit: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(16))),
  direction: GoalDirection,
  target: Finite,
  tries: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_GOAL_TRIES })),
  startedAt: Schema.Number,
  readings: Schema.Array(GoalReading).check(Schema.isMaxLength(MAX_GOAL_TRIES + 1)),
  /** The job that measures now, and what the agent said it had changed. */
  measuring: Schema.optionalKey(
    Schema.Struct({ jobId: Schema.String, change: Schema.optionalKey(ShortText) }),
  ),
});
export type NumberGoal = typeof NumberGoal.Type;

export const goalTriesUsed = (goal: Pick<NumberGoal, "readings">): number =>
  Math.max(0, goal.readings.length - 1);

export const meetsGoal = (
  goal: Pick<NumberGoal, "direction" | "target">,
  value: number | undefined,
): boolean =>
  value !== undefined &&
  (goal.direction === "atMost" ? value <= goal.target : value >= goal.target);

/** `reached` and `spent` take no further reading. */
export type GoalStand = "open" | "reached" | "spent";

export const goalStand = (
  goal: Pick<NumberGoal, "readings" | "direction" | "target" | "tries">,
): GoalStand =>
  meetsGoal(goal, goal.readings.at(-1)?.value)
    ? "reached"
    : goalTriesUsed(goal) >= goal.tries
      ? "spent"
      : "open";

/** `value` as a person reads it: "58.4 s", "3 min 20.5 s", "412 MB". */
export const goalNumber = (goal: Pick<NumberGoal, "reads" | "unit">, value: number): string => {
  if (goal.reads === "seconds" && value >= 60) {
    const tenths = Math.round(value * 10);
    const seconds = (tenths % 600) / 10;
    return `${Math.floor(tenths / 600)} min${seconds === 0 ? "" : ` ${seconds} s`}`;
  }
  const said = String(Math.round(value * 100) / 100);
  const unit = goal.reads === "seconds" ? "s" : goal.unit;
  return unit === undefined ? said : unit === "%" ? `${said}%` : `${said} ${unit}`;
};

/** "at most 2 min". */
export const goalTarget = (
  goal: Pick<NumberGoal, "reads" | "unit" | "direction" | "target">,
): string =>
  `${goal.direction === "atMost" ? "at most" : "at least"} ${goalNumber(goal, goal.target)}`;
