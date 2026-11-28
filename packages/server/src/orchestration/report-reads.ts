import { AppToolError, ThreadId, type Thread, type WorkerReport } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { redactText } from "../logging/redact.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { refusal } from "./rules.ts";
import type { OrchestrationShape } from "./service/shape.ts";

/** At most this many of a worker's reports come back in one read. */
export const REPORT_READS_MAX = 20;

/** A worker's reports as `list_workers`' `reports` gives them: the latest whole, newest first. */
export interface WorkerReportsRead {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly feature?: string;
  /** How many it has filed in all. */
  readonly total: number;
  readonly reports: ReadonlyArray<Omit<WorkerReport, "threadId">>;
}

const refuse = (code: "no_authority" | "not_your_worker", message: string) =>
  new AppToolError({ tool: "list_workers", message: refusal(code, message) });

/**
 * The `limit` latest reports a worker of the caller's workspace filed, in full: what a digest's
 * excerpt points to. A thread of another workspace, or none, is refused.
 */
export const readWorkerReports = (
  deps: {
    readonly orchestration: Pick<OrchestrationShape, "authorityOf">;
    readonly store: Pick<ThreadStoreShape, "listWorkerReports" | "getThread">;
  },
  caller: ThreadId,
  input: { readonly threadId: string; readonly limit?: number | undefined },
): Effect.Effect<WorkerReportsRead, AppToolError> =>
  Effect.gen(function* () {
    const authority = yield* deps.orchestration.authorityOf(caller);
    if (authority === undefined)
      return yield* refuse("no_authority", "Only a workspace's orchestrator reads its workers.");
    const workspaceId = authority.state.workspace.id;
    const worker: Thread | undefined = yield* deps.store
      .getThread(ThreadId.make(input.threadId))
      .pipe(Effect.orElseSucceed(() => undefined));
    if (worker === undefined || worker.workspaceId !== workspaceId)
      return yield* refuse(
        "not_your_worker",
        `${input.threadId} is not a worker of this workspace; list_workers names yours.`,
      );
    const own = (yield* deps.store.listWorkerReports(workspaceId)).filter(
      ({ report }) => report.threadId === worker.id,
    );
    const limit = Math.min(REPORT_READS_MAX, Math.max(1, input.limit ?? 5));
    return {
      threadId: worker.id,
      title: redactText(worker.title),
      ...(worker.spawnedBy?.feature === undefined ? {} : { feature: worker.spawnedBy.feature }),
      total: own.length,
      reports: own
        .slice(-limit)
        .toReversed()
        .map(({ report: { threadId: _, ...report } }) => report),
    };
  });
