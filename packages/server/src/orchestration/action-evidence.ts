import { createHash } from "node:crypto";
import type { FeatureLedgerEntry } from "@gram/contracts";
import { workText } from "./work-text.ts";

/** What a worker waits on now, in the words a digest's change row gives it. */
export const actionEvidenceText = (worker: FeatureLedgerEntry["workers"][number]): string => {
  const request = worker.pendingRequests[0];
  if (request !== undefined)
    return `user: answer ${request.kind}${request.requestId ? ` [request ${request.requestId}]` : ""}`;
  const prs = [
    worker.pr,
    ...(worker.morePrs ?? []),
    ...(worker.alsoIn ?? []).flatMap((repo) => [repo.pr, ...(repo.morePrs ?? [])]),
  ].filter((pr) => pr?.state === "open");
  for (const pr of prs) {
    if (pr === undefined) continue;
    const name = `${pr.repo}#${pr.number}`;
    if (pr.mergeState === "DIRTY")
      return `verified git conflict on ${name}; this worker must resolve it`;
    if (pr.mergeWhenReady?.hold !== undefined)
      return `${name}: merge held: ${workText(pr.mergeWhenReady.hold)}; preserve the hold until its owner releases it`;
    const dependencies = (pr.dependsOn ?? []).filter(
      (dependency) => dependency.mergeAfter !== false && dependency.state !== "merged",
    );
    if (dependencies.length > 0)
      return `${name}: wait for dependencies ${dependencies.map((dependency) => `${dependency.repo}#${dependency.number}${dependency.threadId ? ` [thread ${dependency.threadId}]` : ""}`).join(", ")}`;
    if (pr.checks?.startsWith("failing"))
      return `${name}: CI failing; this worker must inspect and fix the failed checks`;
    if (pr.checks?.startsWith("pending")) return `${name}: CI pending; wait for checks to settle`;
    if (pr.verdictOnHead === "changesRequested" || pr.reviewDecision === "CHANGES_REQUESTED")
      return `${name}: review requests changes; this worker must address the findings`;
    if (pr.botOnHead === "reviewing") return `${name}: review in flight; wait for its findings`;
    if (pr.reviewDecision === "REVIEW_REQUIRED")
      return `${name}: awaiting requested review${pr.reviewRequests?.length ? ` from ${pr.reviewRequests.map((reviewer) => workText(reviewer.name)).join(", ")}` : ""}`;
  }
  const open = prs.find((pr) => pr !== undefined);
  if (open !== undefined) {
    const facts = [
      ...(open.checks === undefined ? [] : [`checks ${open.checks}`]),
      ...(open.mergeState === undefined ? [] : [`merge ${open.mergeState}`]),
    ];
    return `${open.repo}#${open.number}: ${facts.length === 0 ? "no checks or review to wait for" : facts.join(", ")}`;
  }
  const merged = [
    worker.pr,
    ...(worker.morePrs ?? []),
    ...(worker.alsoIn ?? []).flatMap((repo) => [repo.pr, ...(repo.morePrs ?? [])]),
  ].flatMap((pr) => (pr?.state === "merged" ? [`${pr.repo}#${pr.number}`] : []));
  if (merged.length > 0) return `${merged.join(", ")} merged`;
  return "no open pull request or request left";
};

/** A hash of what a worker waits on: its open and merged pull requests, requests and standing report. */
export const actionEvidenceKey = (worker: FeatureLedgerEntry["workers"][number]): string =>
  createHash("sha256")
    .update(
      JSON.stringify({
        prs: [
          worker.pr,
          ...(worker.morePrs ?? []),
          ...(worker.alsoIn ?? []).flatMap((repo) => [repo.pr, ...(repo.morePrs ?? [])]),
        ]
          .filter((pr) => pr !== undefined && pr.state !== "closed")
          .map((pr) =>
            pr?.state === "merged"
              ? { repo: pr.repo, number: pr.number, state: pr.state }
              : {
                  ...pr,
                  conflictedMin: undefined,
                  dependsOn: pr?.dependsOn?.map((dependency) => ({
                    ...dependency,
                    rounds: undefined,
                  })),
                },
          ),
        requests: worker.pendingRequests.map((request) => [
          request.requestId,
          request.kind,
          request.summary,
        ]),
        reportStands: worker.reportStands,
      }),
    )
    .digest("hex");
