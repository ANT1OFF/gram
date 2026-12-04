import {
  CI_RUN_GOING_TEXT,
  ciRerunText,
  fenceNames,
  type ChecksRollup,
  type MonitorMark,
} from "@gram/contracts";

/**
 * The message sent into a monitored thread when its PR's checks settle, or `undefined` when they
 * didn't just settle. Only a pending → settled transition counts, so binding a PR whose checks are
 * already done doesn't wake the agent.
 */
export const ciMessage = (
  previous: ChecksRollup | undefined,
  next: ChecksRollup,
  failing: ReadonlyArray<string>,
  number: number,
  run?: { readonly going: boolean; readonly rerun: ReadonlyArray<string> },
): string | undefined => {
  if (previous !== "pending") return undefined;
  if (next === "passing") return `CI passed on #${number}`;
  if (next !== "failing") return undefined;
  const failed =
    failing.length > 0
      ? `CI failed on #${number}. The failing checks:\n${fenceNames("the failing checks' names", failing)}`
      : `CI failed on #${number}`;
  if (run === undefined) return failed;
  if (run.going) return `${failed}\n${CI_RUN_GOING_TEXT}`;
  return run.rerun.length === 0 ? failed : `${failed}\n${ciRerunText(run.rerun)}`;
};

/**
 * What the CI monitor sends when a failed run it reported while the run was still going has
 * finished, so its failed jobs can be rerun: one message per run finishing, not per job.
 */
export const ciFinishedMessage = (
  failing: ReadonlyArray<string>,
  number: number,
  rerun: ReadonlyArray<string>,
): string =>
  `${
    failing.length > 0
      ? `CI run finished on #${number}, failing:\n${fenceNames("the failing checks' names", failing)}`
      : `CI run finished on #${number}, failing.`
  }\n${ciRerunText(rerun)}`;

/** The Actions runs behind `failing`, each once, by id. */
export const rerunIds = (
  failing: ReadonlyArray<{ readonly runId?: string | undefined }>,
): ReadonlyArray<string> => [
  ...new Set(failing.flatMap((check) => (check.runId === undefined ? [] : [check.runId]))),
];

/** The CI monitor's mark says a failed run of `head` was still going when it last looked. */
export const markedCiRunning = (mark: MonitorMark | undefined, head: string | undefined): boolean =>
  mark?.ciRunning === true && (head === undefined || mark.head === head);

/** The CI monitor's last rollup of `head`, from its mark; pending for a head it never saw. */
export const markedCi = (
  mark: MonitorMark | undefined,
  head: string | undefined,
): ChecksRollup | undefined => {
  if (mark?.ci === undefined) return undefined;
  return head === undefined || mark.head === head ? mark.ci : "pending";
};
