import { type Thread, ThreadId } from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { bindingsOf, isMainPr } from "../git/extra-prs.ts";
import type { SqlClient, SqlError } from "../platform/unstable.ts";
import type { PendingMerge } from "./merge-fence.ts";
import {
  invalidateDefault,
  type MergeAtStake,
  mergeRequestPending,
  type PrMergeDecision,
  readPrMergeDecision,
  reserveMergeRequest,
  isVeto,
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
 * Where a stop or decline notes, from the transaction that records it, a merge of its pull
 * request already launched past its last check (`reserveMergeFence`): one the veto comes too late
 * to hold back. Provided by a caller that reports it; nothing is noted without one.
 */
export interface VetoNotes {
  inFlight?: string;
  /** Gram saw the pull request's merge land before this. */
  landed?: string;
}

/** The `VetoNotes` a veto recorded now notes to, if its caller asked (`provideService`). */
export const MergeVetoNotes = Context.Reference<VetoNotes | undefined>(
  "@gram/server/MergeVetoNotes",
  { defaultValue: () => undefined },
);

const noteInFlight = (sql: SqlClient.SqlClient, pr: PrRef) =>
  Effect.gen(function* () {
    const notes = yield* MergeVetoNotes;
    if (notes === undefined) return;
    const [landed] =
      yield* sql`SELECT 1 FROM pr_merge_landed WHERE repo = ${pr.repo} AND number = ${pr.number}`;
    if (landed !== undefined) {
      notes.landed = `${pr.repo}#${pr.number} had already merged when this was recorded.`;
      return;
    }
    const [launched] = yield* sql<{ data: string }>`SELECT launch AS data FROM merge_fences
      WHERE json_extract(launch, '$.pending.pr.number') = ${pr.number}
        AND lower(json_extract(launch, '$.pending.pr.repo')) = lower(${pr.repo})`;
    if (launched !== undefined)
      notes.inFlight = `A merge of ${pr.repo}#${pr.number} had already been launched when this was recorded, so it may still land.`;
  });

const defaultsOf = (thread: Thread | undefined) =>
  thread === undefined
    ? []
    : bindingsOf(thread).flatMap((binding) => {
        const authorization = binding.mergeWhenReady?.defaultAuthorization;
        return authorization === undefined
          ? []
          : [{ pr: { repo: binding.repo, number: binding.number }, authorization }];
      });

const stripDefault = (
  sql: SqlClient.SqlClient,
  thread: Thread,
  pr: PrRef,
  authorization: string,
  actor: string,
  at: number,
) =>
  invalidateDefault(sql, pr, authorization, actor, at).pipe(
    Effect.as(withoutDefault(thread, pr, authorization) ?? thread),
  );

/**
 * `next` as a write of the thread may leave it, its default intents checked on every transition:
 * one stands only on the thread's main pull request, under its own `defaultArmed` decision (same
 * authorization, this thread its owner), and is otherwise taken off. A default `before` carried
 * that `next` no longer does (an unbind, a strip, a move to an extra, another binding) has its
 * decision invalidated, so no later copy of the thread can bring it back. `before` is every copy
 * the write started from: the stored one and, for an insert, the one coming in.
 */
export const checkedDefaults = (
  sql: SqlClient.SqlClient,
  before: Thread | undefined | ReadonlyArray<Thread | undefined>,
  next: Thread,
  at: number,
): Effect.Effect<Thread, SqlError> =>
  Effect.gen(function* () {
    let kept = next;
    for (const { pr, authorization } of defaultsOf(next)) {
      const row = yield* readPrMergeDecision(sql, pr);
      if (
        !isMainPr(next, pr) ||
        row?.kind !== "defaultArmed" ||
        row.authorization !== authorization ||
        row.owner !== next.id
      )
        kept = yield* stripDefault(sql, kept, pr, authorization, "invalid", at);
    }
    const carried = defaultsOf(kept);
    for (const { pr, authorization } of [before].flat().flatMap((prior) => defaultsOf(prior)))
      if (!carried.some((d) => d.authorization === authorization && isMainPr(kept, d.pr)))
        yield* invalidateDefault(sql, pr, authorization, "unbound", at);
    return kept;
  });

/** Invalidates every default `thread` carries, as it is closed or removed. */
export const invalidateCarried = (sql: SqlClient.SqlClient, thread: Thread, at: number) =>
  Effect.forEach(
    defaultsOf(thread),
    ({ pr, authorization }) => invalidateDefault(sql, pr, authorization, "removed", at),
    { discard: true },
  );

/**
 * Writes `decision`. A stop or decline notes a merge already launched (`MergeVetoNotes`). Any
 * decision that replaces a `defaultArmed` one (every kind but the weak ones) retires that default
 * in the same transaction: its owner's intent under that authorization goes, so a later stop finds
 * no default left to revoke. `editing` is the thread the caller is about to write itself, which
 * gets the revocation instead of a write of its own when it is the owner; it comes back as it
 * should be written.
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
    if (isVeto(decision.kind)) yield* noteInFlight(sql, decision);
    if (
      before?.kind !== "defaultArmed" ||
      before.owner === undefined ||
      decision.kind === "uncertain" ||
      decision.kind === "preexisting"
    )
      return editing;
    if (editing?.id === before.owner)
      return withoutDefault(editing, decision, before.authorization) ?? editing;
    const owner = yield* threads.read(ThreadId.make(before.owner));
    const revoked =
      owner === undefined ? undefined : withoutDefault(owner, decision, before.authorization);
    if (revoked !== undefined) yield* threads.write(revoked);
    return editing;
  });

/**
 * Reserves a merge card's pull request (`reserveMergeRequest`). A default armed on it is revoked
 * first: asking a person or the host again supersedes it, however the card then ends, so neither a
 * withdrawal nor a restart leaves it standing.
 */
export const reserveRevoking = (
  sql: SqlClient.SqlClient,
  requestId: string,
  threadId: string,
  stake: MergeAtStake,
  at: number,
  threads: StoredThreads,
  holder: string,
) =>
  Effect.gen(function* () {
    const before = yield* readPrMergeDecision(sql, stake.pr);
    if (before?.kind === "defaultArmed" && before.authorization !== undefined) {
      yield* invalidateDefault(sql, stake.pr, before.authorization, "pending", at);
      const owner =
        before.owner === undefined ? undefined : yield* threads.read(ThreadId.make(before.owner));
      const revoked =
        owner === undefined ? undefined : withoutDefault(owner, stake.pr, before.authorization);
      if (revoked !== undefined) yield* threads.write(revoked);
    }
    yield* reserveMergeRequest(sql, requestId, threadId, stake, at, holder);
  });

/**
 * Whether the launch `pending` may still go, as far as the merge record goes, with `stale` when it
 * never may: its intent (`setAt`) dropped or replaced since. A manual launch (no `authorization`)
 * needs its thread's intent still manual; a default
 * one needs that exact authorization on the thread's intent and on its `defaultArmed` decision,
 * this thread its owner, its main pull request, and no merge card waiting. A default that may not
 * is taken off the thread with its decision, so nothing launches it again.
 */
export const launchStillAllowed = (
  sql: SqlClient.SqlClient,
  pending: PendingMerge,
  threads: StoredThreads,
  at: number,
): Effect.Effect<true | "stale", SqlError> =>
  Effect.gen(function* () {
    const { pr, threadId, authorization, setAt } = pending;
    const owner = yield* threads.read(threadId);
    const standing =
      owner === undefined
        ? undefined
        : bindingsOf(owner).find((b) => b.repo === pr.repo && b.number === pr.number)
            ?.mergeWhenReady;
    const same = setAt === undefined || standing?.setAt === setAt;
    const held =
      owner !== undefined && isMainPr(owner, pr)
        ? owner.boundPr?.mergeWhenReady?.defaultAuthorization
        : undefined;
    if (authorization === undefined) return same && held === undefined ? true : "stale";
    const row = yield* readPrMergeDecision(sql, pr);
    if (
      same &&
      held === authorization &&
      row?.kind === "defaultArmed" &&
      row.authorization === authorization &&
      row.owner === threadId &&
      !(yield* mergeRequestPending(sql, pr))
    )
      return true;
    yield* invalidateDefault(sql, pr, authorization, "stale", at);
    if (owner !== undefined) {
      const stripped = withoutDefault(owner, pr, authorization);
      if (stripped !== undefined) yield* threads.write(stripped);
    }
    return "stale";
  });

/**
 * `thread` as it may come into the store (a reopen, an import, a restore), before anything strips
 * a binding of it for a conflict: every intent it brings leaves at least a weak `uncertain`
 * decision on its pull request, which never replaces one there, and its defaults are checked
 * (`checkedDefaults`). A binding with no intent decides nothing.
 */
export const admitted = (
  sql: SqlClient.SqlClient,
  before: Thread | undefined,
  thread: Thread,
  at: number,
): Effect.Effect<Thread, SqlError> =>
  Effect.gen(function* () {
    for (const binding of bindingsOf(thread))
      if (binding.mergeWhenReady !== undefined)
        yield* writePrMergeDecision(
          sql,
          {
            repo: binding.repo,
            number: binding.number,
            kind: "uncertain",
            actor: "ingress",
            owner: thread.id,
          },
          at,
        );
    return yield* checkedDefaults(sql, before, thread, at);
  });
