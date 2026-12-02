import {
  actionsJobSelection,
  repoFromPrUrl,
  type CiJobDiagnostic,
  type PrDetail,
} from "@gram/contracts";

import {
  botAsksChanges,
  reviewMarkOf,
  type BotMarkKind,
  type MergeMarkKind,
} from "@/components/pr-marks-model";

export type MergeBlockerKind = "checks" | "conflicts" | "changes" | "bot" | "review" | "required";

/** The next step for a blocker, which the panel's summary offers as its one primary button. */
export type BlockerAction =
  | { readonly kind: "inspectCheck"; readonly label: string; readonly check: string }
  | { readonly kind: "openCheck"; readonly label: string; readonly url: string }
  | {
      readonly kind: "readChanges";
      readonly label: string;
      readonly where: "conversation" | "review";
    }
  | { readonly kind: "openReview"; readonly label: string }
  | { readonly kind: "fixConflicts"; readonly label: string }
  | {
      readonly kind: "fixChecks";
      readonly label: string;
      /** The failing checks the agent is asked about, required ones first. */
      readonly checks: readonly FailingCheck[];
    }
  | { readonly kind: "requestReview"; readonly label: string };

export interface MergeBlocker {
  readonly kind: MergeBlockerKind;
  /** A few words for the "Blocked: …" line: "1 failing check". */
  readonly word: string;
  /** Its own line in the summary, naming what the word counts: "test (windows) failing". */
  readonly detail: string;
  readonly action?: BlockerAction | undefined;
  /** Hands the blocker to the thread's agent, offered beside `action`: failing checks have one. */
  readonly fix?: BlockerAction | undefined;
}

/** A failing check as the agent is told of it. */
export interface FailingCheck {
  readonly name: string;
  readonly link: string;
  readonly required?: boolean | undefined;
}

/** What the blockers are read from: the PR's detail, the fields a test leaves out optional. */
export type BlockerSource = Pick<PrDetail, "reviewDecision" | "checkRuns"> &
  Partial<
    Pick<
      PrDetail,
      | "author"
      | "baseRefName"
      | "conversation"
      | "headRefOid"
      | "latestReviews"
      | "reviewRequests"
      | "url"
    >
  >;

/** The review bot's status on the PR's badge, as `reviewStatusOf` reads it. */
export interface BotSource {
  readonly kind: BotMarkKind;
  readonly label: string;
  readonly text: string;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

type CheckRun = PrDetail["checkRuns"][number];

const isFailing = (run: CheckRun) =>
  run.status === "failing" && run.conclusion?.toUpperCase() !== "CANCELLED";

const failingText = (names: readonly string[]): string => {
  const [first = "", second] = names;
  if (names.length === 1) return `${first} failing`;
  if (names.length === 2) return `${first} and ${second} failing`;
  return `${first} and ${names.length - 1} more failing`;
};

const inspectable = (run: CheckRun, detail: BlockerSource): boolean => {
  const repo = detail.url === undefined ? undefined : repoFromPrUrl(detail.url);
  return (
    repo !== undefined &&
    actionsJobSelection(run.link, repo) !== undefined &&
    /^[a-f0-9]{40}$/i.test(detail.headRefOid ?? "")
  );
};

const checkAction = (run: CheckRun, detail: BlockerSource): BlockerAction | undefined => {
  if (inspectable(run, detail)) {
    return { kind: "inspectCheck", label: `Inspect ${run.name} job`, check: run.name };
  }
  if (/^https?:\/\//.test(run.link)) {
    return { kind: "openCheck", label: `Open ${run.name}`, url: run.link };
  }
  return undefined;
};

/**
 * Everything the panel knows stands in the way of merging an open, non-draft PR, worst first; empty
 * when nothing does. `merge` is where GitHub says the merge stands (the badge's merge mark), `bot`
 * the review bot's status on the PR.
 */
export function mergeBlockersOf(
  detail: BlockerSource,
  merge: MergeMarkKind | undefined,
  bot?: BotSource | undefined,
): readonly MergeBlocker[] {
  const blockers: MergeBlocker[] = [];

  const failing = detail.checkRuns
    .filter(isFailing)
    .toSorted((a, b) => Number(a.required === false) - Number(b.required === false));
  const worst = failing[0];
  if (worst !== undefined) {
    blockers.push({
      kind: "checks",
      word: plural(failing.length, "failing check"),
      detail: failingText(failing.map((run) => run.name)),
      action: checkAction(worst, detail),
      fix: {
        kind: "fixChecks",
        label: "Ask agent to fix",
        checks: failing.map(({ name, link, required }) => ({ name, link, required })),
      },
    });
  }

  if (merge === "conflicts") {
    blockers.push({
      kind: "conflicts",
      word: "conflicts",
      detail: `Conflicts with ${detail.baseRefName ?? "its base"}`,
      action: { kind: "fixConflicts", label: "Ask agent to fix conflicts" },
    });
  }

  if (detail.reviewDecision === "CHANGES_REQUESTED") {
    const by = (detail.latestReviews ?? [])
      .filter((review) => review.state === "CHANGES_REQUESTED" && review.author !== detail.author)
      .map((review) => review.author);
    const inConversation = (detail.conversation ?? []).some(
      (comment) => comment.kind === "review" && comment.state === "CHANGES_REQUESTED",
    );
    blockers.push({
      kind: "changes",
      word: "changes requested",
      detail:
        reviewMarkOf({ reviewDecision: detail.reviewDecision, changesRequestedBy: by })?.detail ??
        "Changes requested",
      action: {
        kind: "readChanges",
        label: "Read requested changes",
        where: inConversation ? "conversation" : "review",
      },
    });
  }

  if (bot !== undefined && botAsksChanges(bot)) {
    blockers.push({
      kind: "bot",
      word: `review bot: ${bot.text}`,
      detail: bot.label.split("\n")[0] ?? bot.label,
      action: { kind: "openReview", label: "Read review findings" },
    });
  }

  if (blockers.length === 0 && merge === "blocked") {
    if (detail.reviewDecision === "REVIEW_REQUIRED") {
      const requested = detail.reviewRequests ?? [];
      blockers.push({
        kind: "review",
        word: "review required",
        detail:
          reviewMarkOf({ reviewDecision: "REVIEW_REQUIRED", reviewRequests: requested })?.detail ??
          "Waiting on an approving review",
        action:
          requested.length === 0
            ? { kind: "requestReview", label: "Ask for a review…" }
            : undefined,
      });
    } else {
      blockers.push({
        kind: "required",
        word: "required reviews or checks are missing",
        detail: "GitHub requires reviews or checks this PR doesn't have yet",
      });
    }
  }
  return blockers;
}

/** The blockers in one line, "Blocked: 1 failing check, changes requested"; `undefined` for none. */
export const blockedLineOf = (blockers: readonly MergeBlocker[]): string | undefined =>
  blockers.length === 0 ? undefined : `Blocked: ${blockers.map((b) => b.word).join(", ")}`;

const CATEGORY: Record<MergeBlockerKind, string> = {
  checks: "checks",
  conflicts: "conflicts",
  changes: "changes requested",
  bot: "review bot",
  review: "review required",
  required: "GitHub rules",
};

/**
 * The blockers counted and named by category, worst first, for the summary's one heading:
 * `{ count: "3 reasons", categories: "checks, changes requested, review bot" }`. One failing check
 * is a "check"; `undefined` for none. The one count of what blocks the merge, which the heading and
 * the merge button both say: the review bot's tagged findings are "blocking findings" ("Review bot:
 * 2 blocking findings", the PR strip's "2 blocking"), one reason among these, so no second number
 * reads as a count of the same thing.
 */
export const blockerSummaryOf = (
  blockers: readonly MergeBlocker[],
): { readonly count: string; readonly categories: string } | undefined =>
  blockers.length === 0
    ? undefined
    : {
        count: plural(blockers.length, "reason"),
        categories: blockers
          .map((blocker) =>
            blocker.kind === "checks" && blocker.word.startsWith("1 ")
              ? "check"
              : CATEGORY[blocker.kind],
          )
          .join(", "),
      };

/** The one next step: the worst blocker's, or the next one's when the worst has none to offer. */
export const primaryBlockerAction = (
  blockers: readonly MergeBlocker[],
): BlockerAction | undefined => blockers.find((blocker) => blocker.action)?.action;

/** Handing the worst blocker the agent can fix to the thread's agent, offered beside the next step. */
export const agentFixOf = (blockers: readonly MergeBlocker[]): BlockerAction | undefined =>
  blockers.find((blocker) => blocker.fix)?.fix;

/** What the agent is asked when the user hands it a PR's conflicts. */
export const fixConflictsMessage = (number: number, base: string): string =>
  [
    `PR #${number} has merge conflicts with ${base}.`,
    `Fetch origin, merge origin/${base} into this branch and resolve the conflicts, keeping both sides' intent.`,
    "Run the checks that cover the files you touched, then push.",
  ].join(" ");

/** What the agent is asked when the user hands it a PR's failing checks from the blockers. */
export const fixChecksMessage = (number: number, checks: readonly FailingCheck[]): string =>
  [
    `PR #${number} has ${plural(checks.length, "failing check")}:`,
    ...checks.map(
      (check) =>
        `- ${check.name}${check.required === false ? " (not required)" : ""}${
          /^https?:\/\//.test(check.link) ? `: ${check.link}` : ""
        }`,
    ),
    "",
    "Read each failing job's log (for GitHub Actions, `gh run view <run> --log-failed`), find the cause and fix it.",
    "Run the checks that cover the files you touched, then push.",
  ].join("\n");

/** An Actions job's page on GitHub, which the inspected job links to. */
export const jobUrl = (job: Pick<CiJobDiagnostic, "repo" | "runId" | "jobId">): string =>
  `https://github.com/${job.repo}/actions/runs/${job.runId}/job/${job.jobId}`;

/** The longest evidence the agent is sent from an inspected job; the rest is on GitHub. */
const EVIDENCE_LIMIT = 6000;

/** A fence longer than any run of backticks in `text`, so the evidence can't close it early. */
const fenceFor = (text: string): string =>
  "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));

/**
 * What the agent is asked when the user hands it one inspected job: its name, failing step and
 * the redacted evidence the panel showed, cut to a bound.
 */
export const fixJobMessage = (job: CiJobDiagnostic): string => {
  const evidence = job.evidence
    .map((e) => `${e.source === "annotation" ? "GitHub annotation" : "Log excerpt"}:\n${e.text}`)
    .join("\n\n");
  const cut =
    evidence.length > EVIDENCE_LIMIT
      ? `${evidence.slice(0, EVIDENCE_LIMIT)}\n… (cut; the full log is on GitHub)`
      : evidence;
  const fence = fenceFor(cut);
  return [
    `The check ${job.name} failed on PR #${job.number} at ${job.headOid.slice(0, 7)}: ${jobUrl(job)}`,
    ...(job.failingStep ? [`Failing step: ${job.failingStep}`] : []),
    ...(cut ? ["", fence, cut, fence] : []),
    "",
    "Find the cause and fix it. Run the checks that cover the files you touched, then push.",
  ].join("\n");
};
