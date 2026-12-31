import { goalNumber, goalStand, goalTarget, goalTriesUsed, type NumberGoal } from "@gram/contracts";
import { CircleCheck, CircleMinus, type LucideIcon, Target } from "lucide-react";

import { cn } from "@/lib/utils";

const MARKS: Record<
  ReturnType<typeof goalStand>,
  { icon: LucideIcon; tone: string; words: string }
> = {
  open: { icon: Target, tone: "text-muted-foreground", words: "" },
  reached: { icon: CircleCheck, tone: "text-success", words: "reached" },
  spent: { icon: CircleMinus, tone: "text-muted-foreground", words: "not reached" },
};

/** Where Gram measured the thread's number: what it is now, the target, and the tries used. */
export function NumberGoalRow({ goal }: { goal: NumberGoal }) {
  const { icon: Icon, tone, words } = MARKS[goalStand(goal)];
  const last = goal.readings.at(-1);
  const used = goalTriesUsed(goal);
  return (
    <p
      data-testid="number-goal"
      title={goal.command}
      className="my-1 flex min-w-0 flex-wrap items-center gap-x-2 text-meta text-muted-foreground"
    >
      <Icon aria-hidden className={cn("size-icon-row shrink-0", tone)} />
      <span className="font-medium text-foreground tabular-nums">
        {goal.title}: {last?.value === undefined ? "no number" : goalNumber(goal, last.value)}
      </span>
      <span>
        Target {goalTarget(goal)}
        {words !== "" && `, ${words}`}
      </span>
      <span>
        {used === 0 ? "At the start" : `Try ${used} of ${goal.tries}`}
        {last?.change !== undefined && `: ${last.change}`}
      </span>
    </p>
  );
}
