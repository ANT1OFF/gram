import {
  type AgentFailure,
  type InvalidState,
  limitDetail,
  type LimitWait,
  type Thread,
  type ThreadId,
  type ThreadNotFound,
  type TurnId,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { backupOf, heldAtCap } from "./backup-model.ts";
import { inBackground } from "./working-threads.ts";
import { currentQuota } from "./limit-release.ts";
import type { LimitResumeDeps } from "./limit-resume.ts";
import { backoffDelay, LIMIT_RESUME_DELAY_MS, LIMIT_UNKNOWN_RESET_MS } from "./limit-wait.ts";
import type { NotifyObservers } from "./runtime-observer.ts";
import { type GetRuntime, locked, type Runtime } from "./runtime-state.ts";

/** How long a stopped thread rests before it moves to its backup: its turn ends first. */
export const BACKUP_DELAY_MS = 1000;
const BACKGROUND_RECHECK_MS = 10_000;
const OUTAGE_BACKGROUND_MS = 5 * 60_000;

/** Opens a fresh session with the recent turns on a thread's backup, and marks where. */
export type MoveToBackup = (
  threadId: ThreadId,
  backup: NonNullable<LimitWait["backup"]>,
) => Effect.Effect<unknown, InvalidState | ThreadNotFound>;

export interface LimitBackupDeps extends Pick<LimitResumeDeps, "recordFailure" | "setStatus"> {
  readonly store: ThreadStoreShape;
  readonly quotaFor: (thread: Thread) => Effect.Effect<string>;
  readonly getRuntime: GetRuntime;
  readonly notifyObservers: NotifyObservers;
  readonly storeWait: (rt: Runtime, wait: LimitWait | undefined) => Effect.Effect<Thread>;
  readonly moveToBackup: MoveToBackup;
  readonly resumeMoved: (threadId: ThreadId) => Effect.Effect<void, ThreadNotFound>;
}

/**
 * Moving a stopped thread to its profile's backup. `withBackup` gives the wait of a thread that
 * moves at once, in place of the `wait` its failure would be, or of the failure itself; `wait` as it
 * is where it has none to move to. `carryOn` moves it and goes on; where it can't, what it moved
 * from stands: its failure, or its wait, whose end it gives.
 */
export const makeLimitBackup = ({
  store,
  quotaFor,
  getRuntime,
  notifyObservers,
  storeWait,
  recordFailure,
  setStatus,
  moveToBackup,
  resumeMoved,
}: LimitBackupDeps) => {
  const withBackup = (
    rt: Runtime,
    failure: AgentFailure,
    detail: string,
    wait: LimitWait | undefined,
    turnId: TurnId | undefined,
  ): Effect.Effect<LimitWait | undefined> =>
    Effect.gen(function* () {
      if (heldAtCap(detail)) return wait;
      const thread = yield* store.getThread(rt.threadId).pipe(Effect.orDie);
      const now = yield* Clock.currentTimeMillis;
      const backup = backupOf(thread, failure, wait, now);
      if (backup === undefined) return wait;
      const resumeAt = now + BACKUP_DELAY_MS;
      if (wait !== undefined) return { ...wait, resumeAt, backup };
      const words = limitDetail(detail);
      return {
        kind: "backoff",
        account: yield* currentQuota(rt, store, quotaFor, detail),
        resumeAt,
        since: now,
        attempt: 0,
        ...(turnId === undefined ? {} : { turnId }),
        ...(words === undefined ? {} : { detail: words }),
        backup,
      };
    });

  const carryOn = (
    threadId: ThreadId,
    wait: LimitWait,
    backup: NonNullable<LimitWait["backup"]>,
  ): Effect.Effect<number | undefined, ThreadNotFound> =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      const at = yield* Clock.currentTimeMillis;
      const deadline =
        wait.kind === "limit"
          ? (wait.resetsAt ?? wait.since + LIMIT_UNKNOWN_RESET_MS)
          : wait.resumeAt + OUTAGE_BACKGROUND_MS;
      if (rt.turn !== undefined || rt.agentRunning) return at + BACKGROUND_RECHECK_MS;
      const busy = rt.status === "starting" || inBackground(rt);
      if (busy && at < deadline) return Math.min(at + BACKGROUND_RECHECK_MS, deadline);
      const refused =
        busy || (wait.kind === "limit" && at >= deadline)
          ? "The backup wait ended."
          : yield* moveToBackup(threadId, backup).pipe(
              Effect.as(undefined),
              Effect.catchTag("InvalidState", (e) => Effect.succeed(e.message)),
            );
      if (refused === undefined) {
        yield* resumeMoved(threadId);
        return undefined;
      }
      yield* Effect.logWarning("thread couldn't move to its backup").pipe(
        Effect.annotateLogs({ threadId, agent: backup.agent, model: backup.model, why: refused }),
      );
      const failed = yield* locked(
        rt,
        Effect.gen(function* () {
          if (rt.limitWait?.backup === undefined || rt.limitWait.cancelled === true)
            return undefined;
          const now = yield* Clock.currentTimeMillis;
          if (rt.status === "starting") return { again: now + BACKGROUND_RECHECK_MS };
          const { backup: _, ...kept } = wait;
          if (wait.kind === "limit" || wait.attempt > 0) {
            const next: LimitWait = {
              ...kept,
              resumeAt:
                wait.kind === "limit"
                  ? deadline + LIMIT_RESUME_DELAY_MS
                  : now + backoffDelay(threadId, wait.attempt),
            };
            yield* storeWait(rt, next);
            return { next };
          }
          const thread = yield* storeWait(rt, undefined);
          const error = yield* recordFailure(
            rt,
            { kind: "network", retryable: true },
            wait.detail ?? "",
            wait.turnId,
          );
          if (rt.turn === undefined) yield* setStatus(rt, "error", error.text);
          return { thread };
        }),
      );
      if (failed === undefined) return undefined;
      if (failed.again !== undefined) return failed.again;
      if (failed.next !== undefined) return failed.next.resumeAt;
      yield* notifyObservers(threadId, "onLimitWait", (observer) =>
        observer.onLimitWait?.(failed.thread, wait, "cancelled"),
      );
      return undefined;
    });

  return { withBackup, carryOn };
};
