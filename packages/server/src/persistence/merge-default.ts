import { type Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { bindingOf, isMainPr } from "../git/extra-prs.ts";
import type { SqlClient, SqlError } from "../platform/unstable.ts";
import {
  mergeRequestPending,
  type PrMergeDecision,
  readPrMergeDecision,
  revokesDefault,
  withoutDefault,
  writePrMergeDecision,
} from "./pr-merge-decisions.ts";

type PrRef = { readonly repo: string; readonly number: number };

/** The store's own reads and writes of a thread, inside the transaction it runs in. */
export interface StoredThreads {
  readonly read: (id: ThreadId) => Effect.Effect<Thread | undefined, SqlError>;
  readonly write: (thread: Thread) => Effect.Effect<Thread, SqlError>;
}

/**
 * Writes `decision`, and when it is a stop or decline landing on a `defaultArmed` decision,
 * revokes that default in the same transaction: its owner's intent under that authorization goes.
 * `editing` is the thread the caller is about to write itself, which gets the revocation instead
 * of a write of its own when it is the owner; it comes back as it should be written.
 */
export const decideRevoking = (
  sql: SqlClient.SqlClient,
  decision: PrMergeDecision,
  at: number,
  threads: StoredThreads,
  editing?: Thread,
): Effect.Effect<Thread | undefined, SqlError> =>
  Effect.gen(function* () {
    const before = yield* readPrMergeDecision(sql, decision);
    yield* writePrMergeDecision(sql, decision, at);
    if (before?.kind !== "defaultArmed" || !revokesDefault(decision.kind)) return editing;
    if (before.owner === undefined) return editing;
    if (editing?.id === before.owner)
      return withoutDefault(editing, decision, before.authorization) ?? editing;
    const owner = yield* threads.read(ThreadId.make(before.owner));
    const revoked =
      owner === undefined ? undefined : withoutDefault(owner, decision, before.authorization);
    if (revoked !== undefined) yield* threads.write(revoked);
    return editing;
  });

/**
 * Whether `threadId`'s intent on `pr` may still launch, as far as the merge record goes: a manual
 * intent always may; a default one only on its main binding, with its own `defaultArmed` decision
 * still standing and no merge card waiting on the pull request. A default that may not is taken
 * off the thread here, so the launch that asked ends rather than tries again.
 */
export const defaultStillAllowed = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  pr: PrRef,
  threads: StoredThreads,
): Effect.Effect<boolean, SqlError> =>
  Effect.gen(function* () {
    const owner = yield* threads.read(threadId);
    const authorization =
      owner === undefined ? undefined : bindingOf(owner, pr)?.mergeWhenReady?.defaultAuthorization;
    if (owner === undefined || authorization === undefined) return true;
    const row = yield* readPrMergeDecision(sql, pr);
    if (
      row?.kind === "defaultArmed" &&
      row.authorization === authorization &&
      isMainPr(owner, pr) &&
      !(yield* mergeRequestPending(sql, pr))
    )
      return true;
    const stale = withoutDefault(owner, pr, authorization);
    if (stale !== undefined) yield* threads.write(stale);
    return false;
  });

/**
 * `thread` as it may come into the store (a reopen, an import, a restore): every intent it brings
 * leaves at least a weak `uncertain` decision on its pull request, which never replaces one there,
 * and a default intent whose `defaultArmed` decision no longer stands is dropped.
 */
export const admitted = (
  sql: SqlClient.SqlClient,
  thread: Thread,
  at: number,
): Effect.Effect<Thread, SqlError> =>
  Effect.gen(function* () {
    let kept = thread;
    for (const binding of [thread.boundPr, ...(thread.extraPrs ?? [])]) {
      const intent = binding?.mergeWhenReady;
      if (binding === undefined || intent === undefined) continue;
      const pr = { repo: binding.repo, number: binding.number };
      if (intent.defaultAuthorization !== undefined) {
        const row = yield* readPrMergeDecision(sql, pr);
        if (row?.kind !== "defaultArmed" || row.authorization !== intent.defaultAuthorization)
          kept = withoutDefault(kept, pr, intent.defaultAuthorization) ?? kept;
      }
      yield* writePrMergeDecision(
        sql,
        { ...pr, kind: "uncertain", actor: "ingress", owner: thread.id },
        at,
      );
    }
    return kept;
  });
