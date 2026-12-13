import { repositoryOfIdentity } from "../host/repos.ts";
import type { AttemptStore, DefaultAttempt } from "./default-attempt.ts";
import type { MergeDecisionUnrecorded } from "./pr-merge-decisions.ts";
import { isLocalHost, type Thread } from "@gram/contracts";
import type { CreatedPr } from "@gram/git";
import * as Effect from "effect/Effect";
import { SqlClient } from "../platform/unstable.ts";

/** A receipt belongs to the worker and workspace at creation, independently of later bindings. */
export const prCreations = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE pr_creations (
    repo TEXT NOT NULL COLLATE NOCASE,
    number INTEGER NOT NULL,
    worker TEXT NOT NULL,
    worker_created_at INTEGER NOT NULL,
    workspace TEXT NOT NULL,
    orchestrator TEXT NOT NULL,
    project TEXT NOT NULL,
    checkout TEXT NOT NULL,
    branch TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    recorded_at INTEGER NOT NULL,
    PRIMARY KEY (repo, number)
  ) WITHOUT ROWID`;
});

export const creationScope = (thread: Thread) => {
  const checkout = thread.checkout;
  if (
    thread.role !== undefined ||
    thread.parked ||
    !thread.spawnedBy ||
    !thread.workspaceId ||
    thread.currentCheckout !== undefined ||
    checkout.kind !== "worktree" ||
    checkout.branchMade !== true ||
    checkout.untrusted === true ||
    !checkout.cloneIdentity ||
    !isLocalHost(checkout) ||
    !checkout.path ||
    !checkout.branch
  )
    return undefined;
  return {
    identity: checkout.cloneIdentity,
    worker: thread.id,
    workerCreatedAt: thread.createdAt,
    workspace: thread.workspaceId,
    orchestrator: thread.spawnedBy.threadId,
    project: thread.projectId,
    checkout: checkout.path,
    branch: checkout.branch,
  };
};

export type CreationScope = NonNullable<ReturnType<typeof creationScope>>;

export const createdInClone = (scope: CreationScope, repo: string) =>
  repositoryOfIdentity(scope.identity) === `github.com/${repo.toLowerCase()}`;

export const insertCreation = (
  sql: SqlClient.SqlClient,
  scope: CreationScope,
  pr: CreatedPr,
  startedAt: number,
  pending = false,
) =>
  sql`INSERT INTO pr_creations
    (repo,number,worker,worker_created_at,workspace,orchestrator,project,checkout,branch,started_at,recorded_at,default_attempt)
    VALUES (${pr.repo},${pr.number},${scope.worker},${scope.workerCreatedAt},${scope.workspace},
      ${scope.orchestrator},${scope.project},${scope.checkout},${scope.branch},${startedAt},${Date.now()},${pending ? "pending" : null})
    ON CONFLICT (repo,number) DO NOTHING`.pipe(Effect.asVoid);

export type { DefaultAttempt };
export interface PrCreationStore extends AttemptStore {
  defaultPeriod(
    id: CreationScope["workspace"],
  ): Effect.Effect<string | undefined, MergeDecisionUnrecorded>;
  recordPrCreation(
    scope: CreationScope,
    pr: CreatedPr,
    startedAt: number,
    period?: string | undefined,
  ): Effect.Effect<void, MergeDecisionUnrecorded>;
}
