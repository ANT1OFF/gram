import {
  featureState,
  prFactsOf,
  reopenedSinceMerge,
  requiredChecksOf,
  workerState,
  workerStateBase,
  planProgress,
  type FeatureLedgerEntry,
  WORKER_REQUEST_SUMMARY_MAX,
  type MergeIntent,
  type PendingRequest,
  type PendingWake,
  type PrStatus,
  type ThreadId,
  type ThreadSummary,
  type WorkerLedgerEntry,
  type WorkerPr,
  type WorkerRepo,
  type WorkerReport,
  type WorkerState,
  type WorkerStateInput,
} from "@gram/contracts";

type MockWorkerFacts = Pick<ThreadSummary, "thread" | "status" | "git"> &
  Partial<Pick<ThreadSummary, "pendingRequests">>;

/**
 * The server's `WorkerStateInput` from what the mock knows about a worker's thread. The only input
 * time the mock keeps is an answer to the worker's questions (`lastInputAt`); a turn has started
 * once one ran (`started`, as the server's memo records it) or once it reported.
 */
export const mockStateInput = (
  summary: MockWorkerFacts,
  lastReport: WorkerReport | undefined,
  started = false,
  lastInputAt?: number,
): WorkerStateInput => {
  const { thread, git } = summary;
  const badge = git?.pr;
  return {
    status: summary.status,
    parked: thread.parked,
    completedReason: thread.completedReason,
    ...(lastReport === undefined
      ? {}
      : { lastReport: { state: lastReport.state, at: lastReport.at } }),
    ...(lastInputAt === undefined ? {} : { lastInputAt }),
    hasStartedTurn: started || lastReport !== undefined,
    pendingRequestCount: summary.pendingRequests?.length ?? 0,
    ...(badge === undefined ? {} : { pr: prFactsOf(badge) }),
    reopened: reopenedSinceMerge(thread, [badge]),
    canOpenPr: !(git?.repo === true && git.origin === undefined),
    ...(thread.lastError === undefined
      ? {}
      : {
          lastError: {
            at: thread.lastError.at,
            ...(thread.lastError.turnId === undefined ? {} : { turnId: thread.lastError.turnId }),
          },
        }),
  };
};

/** Where a worker stands, by the server's rule over what the mock knows. */
export const mockWorkerState = (
  summary: MockWorkerFacts,
  lastReport: WorkerReport | undefined,
  started = false,
): WorkerState => workerState(mockStateInput(summary, lastReport, started));

/** What the ledger knows about a worker beyond its thread: only the simulations set any of it. */
export interface WorkerExtras {
  /** Its project has no local check, in the server's words. */
  readonly localGate?: string | undefined;
  readonly lastReport?: WorkerReport | undefined;
  /** A turn of its has run in this mock session: no longer briefed. */
  readonly started?: boolean | undefined;
  /** When the user's answer to its last open question reached it (the server's `lastInputAt`). */
  readonly lastInputAt?: number | undefined;
  /** When each pending request was raised, epoch ms. */
  readonly askedAt: ReadonlyMap<string, number>;
  readonly overlapsWith: readonly ThreadId[];
  readonly userIntervened: boolean;
  readonly alsoIn?: readonly WorkerRepo[] | undefined;
  /** The wakes it set itself, soonest first. */
  readonly wakes?: readonly PendingWake[] | undefined;
  readonly now: number;
}

/** The server's ledger row for a PR, cut down to what the badge says. */
export const mockPrRow = (
  repo: string,
  badge: PrStatus,
  intent: MergeIntent | undefined,
): WorkerPr => {
  const review = badge.review;
  const verdict = review?.verdictOnHead;
  const changesBy = (review?.humanReviews ?? [])
    .filter((each) => each.verdict === "changesRequested")
    .map((each) => each.author);
  return {
    repo,
    number: badge.number,
    state: badge.state === "MERGED" ? "merged" : badge.state === "CLOSED" ? "closed" : "open",
    checks: requiredChecksOf(badge),
    ...(verdict === undefined ? {} : { verdictOnHead: verdict }),
    ...(badge.mergeState === undefined ? {} : { mergeState: badge.mergeState }),
    url: badge.url,
    ...(badge.reviewDecision === undefined ? {} : { reviewDecision: badge.reviewDecision }),
    ...(badge.reviewRequests === undefined ? {} : { reviewRequests: badge.reviewRequests }),
    ...(changesBy.length === 0 ? {} : { changesRequestedBy: changesBy }),
    ...(review?.roundInFlight === true
      ? { botOnHead: "reviewing" as const }
      : review?.reviewedHead === true
        ? { botOnHead: "reviewed" as const }
        : {}),
    ...(badge.reviewUnread === true ? { reviewUnread: true as const } : {}),
    ...(intent === undefined
      ? {}
      : {
          mergeWhenReady: {
            ...(intent.hold === undefined ? {} : { hold: intent.hold }),
            ...(intent.holdWaitsOn === undefined ? {} : { holdWaitsOn: intent.holdWaitsOn }),
            ...(intent.heldBy === undefined ? {} : { heldBy: intent.heldBy }),
            ...(intent.after?.length ? { after: intent.after } : {}),
            ...(intent.failedOn !== undefined && intent.failedOn === badge.headRefOid
              ? { refused: true as const }
              : {}),
          },
        }),
  };
};

export const ledgerEntry = (
  summary: ThreadSummary,
  feature: string,
  projectName: string,
  {
    localGate,
    lastReport,
    started,
    lastInputAt,
    askedAt,
    overlapsWith,
    userIntervened,
    alsoIn,
    wakes,
    now,
  }: WorkerExtras,
): WorkerLedgerEntry => {
  const { thread, git, usage } = summary;
  const state = workerState(mockStateInput(summary, lastReport, started, lastInputAt));
  const plan = summary.plan === undefined ? undefined : planProgress(summary.plan);
  const planLeft =
    plan !== undefined && plan.done < plan.total && (state === "merged" || state === "delivered");
  return {
    ...(localGate === undefined ? {} : { localGate }),
    feature,
    projectId: thread.projectId,
    project: projectName,
    threadId: thread.id,
    title: thread.title,
    ...(thread.checkout.branch === undefined ? {} : { branch: thread.checkout.branch }),
    state,
    stateBase: workerStateBase(mockStateInput(summary, lastReport, started, lastInputAt)),
    status: summary.status,
    ...(summary.activity === undefined ? {} : { activity: summary.activity }),
    ...(thread.lastError === undefined
      ? {}
      : {
          lastError: {
            kind: thread.lastError.kind,
            ...(thread.lastError.httpStatus === undefined
              ? {}
              : { httpStatus: thread.lastError.httpStatus }),
            text: thread.lastError.text,
          },
        }),
    ...(thread.limitWait === undefined || thread.limitWait.cancelled === true
      ? {}
      : {
          limitWait: { kind: thread.limitWait.kind, resumeAt: thread.limitWait.resumeAt },
        }),
    ...(lastReport === undefined ? {} : { lastReport }),
    pendingRequests: summary.pendingRequests.map((request) => {
      const asked = askedAt.get(request.id) ?? now;
      return {
        kind: request.kind,
        ageMin: Math.max(0, Math.floor((now - asked) / 60_000)),
        askedAt: asked,
        requestId: request.id,
        summary: requestSummary(request).slice(0, WORKER_REQUEST_SUMMARY_MAX),
      };
    }),
    ...(git?.pr === undefined || git.origin === undefined
      ? {}
      : {
          pr: {
            ...mockPrRow(git.origin, git.pr, thread.boundPr?.mergeWhenReady),
            ...(thread.boundPr?.monitor || thread.boundPr?.reviewMonitor
              ? { monitored: true as const }
              : {}),
            ...((thread.boundPr?.dependsOn ?? []).length === 0
              ? {}
              : {
                  dependsOn: (thread.boundPr?.dependsOn ?? []).map((dependency) => ({
                    repo: dependency.repo,
                    number: dependency.number,
                    state: dependency.seen?.state ?? "open",
                    setBy: dependency.setBy,
                    ...(dependency.mergeAfter === false ? { mergeAfter: false as const } : {}),
                  })),
                }),
          },
        }),
    changedFiles: git?.changedFiles ?? 0,
    ...(alsoIn === undefined ? {} : { alsoIn }),
    overlapsWith,
    ...(usage?.costUsd === undefined ? {} : { costUsd: usage.costUsd }),
    userIntervened,
    messagesFromOrchestrator: 0,
    ...(wakes?.length ? { wakes } : {}),
    ...(plan === undefined || plan.total === 0 ? {} : { plan }),
    ...(planLeft ? { openWork: "planLeft" as const } : {}),
    ...(thread.runWatches?.length ? { runWatches: thread.runWatches } : {}),
  };
};

/** What a request asks, in the worker's words: the command, the questions, the plan's first lines. */
export const requestSummary = (request: PendingRequest): string => {
  if (request.kind === "question") return request.questions.map((q) => q.question).join("\n");
  if (request.kind === "plan") return request.plan.split("\n").slice(0, 3).join("\n");
  const command = request.input["command"];
  return typeof command === "string" ? command : request.displayName;
};

/** The server's slug rule, cut down: lower-case words joined by dashes. */
export const slugOf = (raw: string): string | undefined => {
  const slug = raw
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
  return slug === "" || slug.length > 48 ? undefined : slug;
};

/** Workers grouped by feature in first-seen order, each group as far along as its slowest worker. */
export const groupByFeature = (workers: readonly WorkerLedgerEntry[]): FeatureLedgerEntry[] => {
  const groups = new Map<string, WorkerLedgerEntry[]>();
  for (const worker of workers) {
    groups.set(worker.feature, [...(groups.get(worker.feature) ?? []), worker]);
  }
  return [...groups].map(([feature, members]) => ({
    feature,
    state: featureState(members.map((member) => member.state)),
    workers: members,
  }));
};
