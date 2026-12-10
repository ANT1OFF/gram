import type { GitState, PlanItem, ThreadPlan } from "@gram/contracts";
import * as Schema from "effect/Schema";

/**
 * What Gram does when a worker's turn ends without a `report`: send it on when its work is plainly
 * open, ask for the report when it looks finished, and send nothing while it waits on something
 * real. `wrapUpDue` decides whether the stop is silent at all; `earlyStopStep` what it is sent.
 */

/** What a worker's turn end says about whether it gets a wrap-up turn (`wrapUpDue`). */
export interface WrapUpFacts {
  readonly reason: "completed" | "interrupted" | "error" | "maxTurns";
  /** The host ended the turn itself: a crash, a closed session, the interrupt watchdog. */
  readonly synthesized: boolean;
  /** Nothing was queued behind it. */
  readonly queueEmpty: boolean;
  /** Its orchestrator stopped it with `stop_thread`. */
  readonly stopAsked: boolean;
  /** It called `report` in the turn that ended. */
  readonly reported: boolean;
  /** Gram opened the turn to compact the idle thread. */
  readonly idleCompaction: boolean;
  /** It is waiting out a usage limit, which resumes it on its own. */
  readonly limitWait: boolean;
  /** Archived or marked completed. */
  readonly parked: boolean;
  /** The user paused the workspace or its feature. */
  readonly paused: boolean;
  /** The user typed into it since its last report and still holds it. */
  readonly userIntervened: boolean;
  /**
   * Something it started is still to come back to it, so the stop is a wait, not silence: a
   * scheduled wake, a run or PR monitor, a merge when ready, a PR dependency, a background shell,
   * subagent or workflow, its open `ask_question`, or a request waiting on the user.
   */
  readonly pending: ReadonlyArray<
    "automation" | "dependency" | "background" | "question" | "request"
  >;
  /** The turn that ended was the one Gram asked for a report in, so this stop gets none. */
  readonly afterWrapUp: boolean;
  /** The ledger reads it as having ended its turn without reporting. */
  readonly ledgerQuiet: boolean;
}

/**
 * Whether a worker's stop earns a wrap-up turn, and why: it ended a turn without a `report`
 * (`ended`), or its orchestrator stopped it (`stopped`). Never for a stop that isn't silent: one
 * the user paused, holds or archived, one waiting on a limit or on anything else still to come
 * back to it (`pending`), one that errored or that a restart cut off, or the stop that ends the
 * turn Gram asked for a report in.
 */
export const wrapUpDue = (facts: WrapUpFacts): "ended" | "stopped" | undefined => {
  if (
    !facts.queueEmpty ||
    facts.reported ||
    facts.idleCompaction ||
    facts.limitWait ||
    facts.parked ||
    facts.paused ||
    facts.userIntervened ||
    facts.pending.length > 0 ||
    facts.afterWrapUp ||
    !facts.ledgerQuiet ||
    facts.reason === "error"
  )
    return undefined;
  if (facts.stopAsked) return "stopped";
  return facts.reason === "interrupted" || facts.synthesized ? undefined : "ended";
};

/** The most continuations in a row while the open work stays the same. */
export const CONTINUE_SAME_MAX = 2;
/** The most continuations in a row however the work moves, so none loops forever. */
export const CONTINUE_MAX = 4;

/**
 * Gram's turns to a worker since its last report or the last input from its orchestrator or the
 * user (`inputAt`, the memo's `lastInputAt` when the first was sent): how many continuations, how
 * many of those in a row named the same open work (`key`), and whether it was then asked for a
 * report.
 */
export const EarlyStopNudge = Schema.Struct({
  inputAt: Schema.Number,
  continued: Schema.Int,
  same: Schema.Int,
  key: Schema.String,
  asked: Schema.optionalKey(Schema.Boolean),
});
export type EarlyStopNudge = typeof EarlyStopNudge.Type;

/** Work a worker plainly has open, from its plan and its checkout. */
export interface OpenWork {
  /** Its plan's steps still to do, or else its todo list's. */
  readonly steps: ReadonlyArray<string>;
  /** Files changed and not committed. */
  readonly uncommitted: number;
  /** Commits not on its remote. */
  readonly unpushed: number;
  /** It has commits on its branch and no pull request. */
  readonly noPr: boolean;
  /** What tells this state from the next: a continuation in a row on the same key is no progress. */
  readonly key: string;
}

/**
 * The open work in a worker's plan and checkout, or nothing when none shows. A plan with a blocked
 * step names its blocker, so it shows none: that wants a report.
 */
export const openWorkOf = (facts: {
  readonly plan?: ThreadPlan | undefined;
  readonly turnPlan?: ReadonlyArray<PlanItem> | undefined;
  readonly git?: GitState | undefined;
  readonly hasPr: boolean;
}): OpenWork | undefined => {
  const planSteps = facts.plan?.steps ?? [];
  const blocked = planSteps.some((step) => step.status === "blocked");
  const steps = blocked
    ? []
    : planSteps.length > 0
      ? planSteps.filter((s) => s.status === "todo" || s.status === "doing").map((s) => s.text)
      : (facts.turnPlan ?? [])
          .filter((item) => item.status === "pending" || item.status === "inProgress")
          .map((item) => item.content);
  const git = facts.git?.repo === true && facts.git.missing !== true ? facts.git : undefined;
  const uncommitted = git?.changedFiles ?? 0;
  const unpushed =
    git === undefined
      ? 0
      : git.upstream === undefined
        ? git.headOnRemote === true
          ? 0
          : git.aheadBase
        : (git.aheadUpstream ?? 0);
  const noPr = git !== undefined && git.aheadBase > 0 && !facts.hasPr;
  if (blocked || (steps.length === 0 && uncommitted === 0 && unpushed === 0 && !noPr))
    return undefined;
  const key = JSON.stringify([steps, git?.head, git?.changesToken, unpushed, noPr]);
  return { steps, uncommitted, unpushed, noPr, key };
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The open work in a few words: "plan steps "Tests", "PR"; 3 files not committed; no pull request yet". */
export const openWorkText = (open: OpenWork): string => {
  const shown = open.steps.slice(0, 3).map((step) => `"${step}"`);
  const more = open.steps.length - shown.length;
  return [
    ...(shown.length === 0
      ? []
      : [
          `${open.steps.length === 1 ? "plan step" : "plan steps"} ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`,
        ]),
    ...(open.uncommitted === 0
      ? []
      : [`${plural(open.uncommitted, "file", "files")} not committed`]),
    ...(open.unpushed === 0 ? [] : [`${plural(open.unpushed, "commit", "commits")} not pushed`]),
    ...(open.noPr ? ["no pull request yet"] : []),
  ].join("; ");
};

/** What a silent stop is sent: a continuation naming the open work, or the ask for a report. */
export type EarlyStopStep =
  | { readonly kind: "continue"; readonly open: OpenWork; readonly nudge: EarlyStopNudge }
  | { readonly kind: "ask"; readonly text: string; readonly nudge: EarlyStopNudge };

/**
 * What a silent stop (`wrapUpDue`) is sent, and the nudge record it leaves. A stop the orchestrator
 * asked for, or one with no open work, is asked for its report. One with open work is sent on, at
 * most `CONTINUE_SAME_MAX` times in a row while the work stays the same and `CONTINUE_MAX` in all;
 * past that it is asked for its report, whose silent end goes to its orchestrator. A nudge from
 * before the latest input from the orchestrator or the user counts for nothing.
 */
export const earlyStopStep = (
  why: "ended" | "stopped",
  open: OpenWork | undefined,
  before: EarlyStopNudge | undefined,
  lastInputAt: number,
): EarlyStopStep => {
  const prior = before?.inputAt === lastInputAt ? before : undefined;
  const base: EarlyStopNudge = prior ?? {
    inputAt: lastInputAt,
    continued: 0,
    same: 0,
    key: "",
  };
  if (why === "stopped" || open === undefined)
    return { kind: "ask", text: wrapUpText(why), nudge: { ...base, asked: true } };
  const same = base.key === open.key ? base.same : 0;
  if (same >= CONTINUE_SAME_MAX || base.continued >= CONTINUE_MAX)
    return {
      kind: "ask",
      text: stillOpenText(open, base.continued),
      nudge: { ...base, asked: true },
    };
  return {
    kind: "continue",
    open,
    nudge: {
      inputAt: base.inputAt,
      continued: base.continued + 1,
      same: same + 1,
      key: open.key,
    },
  };
};

/** The ask for a report, when its orchestrator stopped it or no open work shows. */
export const wrapUpText = (why: "ended" | "stopped"): string =>
  why === "stopped"
    ? "Your orchestrator stopped you. Don't start new work. Call `report` once, saying what is done, what you tried and ruled out, and what remains, then end your turn."
    : "Your turn ended without a `report`. If work from your brief is still open, carry on with it. When it is done or blocked, call `report` once, saying what is done, what you tried and ruled out, and what remains.";

/** A continuation: what Gram sees still open, and to carry on and report. */
export const continueText = (open: OpenWork): string =>
  `Your turn ended without a \`report\`, with work still open: ${openWorkText(open)}. Carry on with it. When it is done, or something blocks it, say so in a \`report\`.`;

const stillOpenText = (open: OpenWork, continued: number): string =>
  `Your turn ended again without a \`report\`, after ${continued === 1 ? "one reminder" : `${continued} reminders`} to carry on, with work still open: ${openWorkText(open)}. Call \`report\` now: say what is done, what stops the rest, and what you tried.`;

/** What the digest says Gram did about a silent stop, from its nudge record. */
export const nudgeNote = (nudge: EarlyStopNudge | undefined): string | undefined => {
  if (nudge === undefined) return undefined;
  const sent =
    nudge.continued === 0
      ? undefined
      : `Gram sent it on ${nudge.continued === 1 ? "once" : `${nudge.continued} times`}`;
  if (sent === undefined) return nudge.asked === true ? "Gram asked it for a report" : undefined;
  return nudge.asked === true ? `${sent}, then asked it for a report` : sent;
};
