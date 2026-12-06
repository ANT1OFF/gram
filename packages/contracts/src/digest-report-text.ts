import { inline, quoted } from "./agent-text.ts";
import type { DigestReport, WorkerReportState } from "./orchestration.ts";
import { verifyReportLine } from "./verify-recipe.ts";

/** The most a worker's `summary` may hold; `list_workers {reports}` gives a worker's reports whole. */
export const WORKER_REPORT_SUMMARY_MAX = 1000;
/** The most a worker's `interface` may hold. */
export const WORKER_REPORT_INTERFACE_MAX = 4000;
/** The most a worker's `learned` may hold: a line or two for memory, not a report. */
export const WORKER_REPORT_LEARNED_MAX = 500;
/** The most Gram's own line on a report's unarrived shared files may hold. */
export const WORKER_REPORT_SHARED_MAX = 600;

export const DIGEST_REPORTS_MAX = 5;
export const DIGEST_REPORT_SUMMARY_MAX = 400;
/** What a digest quotes of a `done`, `blocked` or `question` report, which the orchestrator acts on. */
export const DIGEST_DECISION_SUMMARY_MAX = WORKER_REPORT_SUMMARY_MAX;

/** How much of a report's summary a digest quotes: more of one the orchestrator must act on. */
export const digestSummaryMax = (state: WorkerReportState): number =>
  state === "progress" ? DIGEST_REPORT_SUMMARY_MAX : DIGEST_DECISION_SUMMARY_MAX;

const readReportsCall = (threadId: string, limit?: number): string =>
  `list_workers {reports: {threadId: "${threadId}"${limit === undefined || limit <= 5 ? "" : `, limit: ${Math.min(limit, 20)}`}}}`;
export const DIGEST_REPORT_INTERFACE_MAX = 600;

/** Decisions and requests lead report previews; complete records stay in the digest model. */
export const prioritizeDigestReports = (
  reports: ReadonlyArray<DigestReport>,
): ReadonlyArray<DigestReport> => {
  const rank = { question: 0, blocked: 1, done: 2, progress: 3 };
  return reports.toSorted((a, b) => rank[a.state] - rank[b.state] || b.at - a.at);
};

const unreadLine = (from: NonNullable<DigestReport["unreadFrom"]>): string => {
  const who = from.map((sender) => (sender === "user" ? "the user" : "you")).join(" and ");
  return `unread (Gram's check): it reported done with a newer message from ${who} not yet read; it reads that next, so this is done with a newer message unread, not finished. Wait for its next report.`;
};

export const reportBlock = (report: DigestReport): ReadonlyArray<string> => [
  `<worker-report thread="${report.threadId}" feature="${inline(report.feature)}" title="${inline(report.title)}" state="${report.state}"${
    report.prUrl === undefined ? "" : ` pr="${inline(report.prUrl, 200)}"`
  }>`,
  ...(report.evidence === undefined
    ? []
    : [
        "evidence (worker-authored, not server-verified):",
        `head SHA: ${report.evidence.headSha}`,
        `gate: ${quoted(report.evidence.gate, 160)}`,
        ...(report.evidence.pr === undefined ? [] : [`PR: ${quoted(report.evidence.pr, 200)}`]),
        `next step: ${quoted(report.evidence.nextStep, 240)}`,
      ]),
  quoted(report.summary, digestSummaryMax(report.state)),
  ...(report.interface === undefined
    ? []
    : report.interfaceUnchanged === true
      ? ["interface: unchanged since you last read it"]
      : ["interface:", quoted(report.interface, DIGEST_REPORT_INTERFACE_MAX)]),
  ...(report.verify === undefined ? [] : [verifyReportLine(report.verify)]),
  ...(report.shared === undefined ? [] : [`shared folder (Gram's check): ${report.shared}`]),
  ...(report.unreadFrom === undefined ? [] : [unreadLine(report.unreadFrom)]),
  ...(report.learned === undefined
    ? []
    : [
        "learned (worker-authored; record it in memory only if it lasts and isn't there yet):",
        quoted(report.learned, WORKER_REPORT_LEARNED_MAX),
      ]),
  ...(report.summary.length > digestSummaryMax(report.state) ||
  (report.interface?.length ?? 0) > DIGEST_REPORT_INTERFACE_MAX
    ? [`Excerpt only. The whole report: ${readReportsCall(report.threadId)}.`]
    : []),
  "</worker-report>",
];

export const moreReportsLines = (reports: ReadonlyArray<DigestReport>): ReadonlyArray<string> => {
  const left = prioritizeDigestReports(reports).slice(DIGEST_REPORTS_MAX);
  if (left.length === 0) return [];
  const byWorker = new Map<string, { title: string; count: number }>();
  for (const report of left) {
    const seen = byWorker.get(report.threadId);
    byWorker.set(report.threadId, { title: report.title, count: (seen?.count ?? 0) + 1 });
  }
  const filed = new Map<string, number>();
  for (const report of reports) filed.set(report.threadId, (filed.get(report.threadId) ?? 0) + 1);
  return [
    `${left.length} more ${left.length === 1 ? "report" : "reports"} not quoted here:`,
    ...[...byWorker].map(
      ([threadId, { title, count }]) =>
        `- ${count} from "${inline(title)}": ${readReportsCall(threadId, filed.get(threadId))}`,
    ),
  ];
};
