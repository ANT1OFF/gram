import * as Context from "effect/Context";
import { randomUUID } from "node:crypto";
import type { BoundPr, Thread } from "@gram/contracts";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SqlClient, type SqlError } from "../platform/unstable.ts";

/**
 * What someone decided about a pull request's merge, as `pr_merge_decisions` keeps it: `armed`,
 * `held` or `stopped` through `merge_when_ready` or `set_auto_merge`, `declined` on a card or by
 * the embedding app's policy, `dispatched` for a merge the app sent to GitHub, `uncertain` for an
 * approval that ended without anyone's answer or is still waiting on one, and `preexisting` for a
 * pull request a thread held when the table was made. The last two are weak: they never replace
 * another kind. `defaultArmed` is a merge Gram armed by default, under the `authorization` its
 * intent carries; only `armDefaultDecision` writes it. A later `stopped` or `declined` revokes it,
 * and anything that takes its intent away invalidates it (`invalidateDefault`).
 */
export const PrMergeDecisionKind = Schema.Literals([
  "armed",
  "held",
  "stopped",
  "declined",
  "dispatched",
  "uncertain",
  "preexisting",
  "defaultArmed",
]);
export type PrMergeDecisionKind = typeof PrMergeDecisionKind.Type;

/** One merge decision, to record. `actor` is a thread id, `user` or `host`; `owner` the thread whose binding it concerns. */
export interface PrMergeDecision {
  readonly repo: string;
  readonly number: number;
  readonly kind: PrMergeDecisionKind;
  readonly actor: string;
  readonly owner?: string | undefined;
  /** The id a `defaultArmed` decision allows its intent by (`MergeIntent.defaultAuthorization`). */
  readonly authorization?: string | undefined;
}

/**
 * The merge a card being raised decides, and who declines it: `user` on Gram's own card, `host`
 * on the embedding app's. Set around a gated call (`AppToolRegistry`, the app's `pr.merge`), so a
 * card it raises reserves its pull request before it is shown and keeps a rejection before the
 * answer is acknowledged.
 */
export interface MergeAtStake {
  /** Only the observer supplies a consumed creation attempt, never an approval card. */
  readonly defaultAttempt?: string;
  readonly pr: {
    readonly repo: string;
    readonly number: number;
    readonly owner?: string | undefined;
  };
  readonly decliner: "user" | "host";
}

/** The merge decision a card raised now decides (`MergeAtStake`); none outside a gated call. */
export const MergeDecisionAtStake = Context.Reference<MergeAtStake | undefined>(
  "@gram/server/MergeDecisionAtStake",
  { defaultValue: () => undefined },
);

/** A veto, a stop or a decline: a merge already launched is too far along for it to hold back. */
export const isVeto = (kind: PrMergeDecisionKind): boolean =>
  kind === "stopped" || kind === "declined";

/**
 * `thread` without the default intent on `pr` that `authorization` allowed, or `undefined` when
 * it carries none: a manual intent, or another authorization's, is never touched.
 */
export const withoutDefault = (
  thread: Thread,
  pr: { readonly repo: string; readonly number: number },
  authorization: string | undefined,
): Thread | undefined => {
  const strip = (binding: BoundPr): BoundPr | undefined => {
    if (binding.repo.toLowerCase() !== pr.repo.toLowerCase() || binding.number !== pr.number)
      return undefined;
    const intent = binding.mergeWhenReady?.defaultAuthorization;
    if (intent === undefined || (authorization !== undefined && intent !== authorization))
      return undefined;
    const { mergeWhenReady: _, mergeWaiting: __, ...rest } = binding;
    return rest;
  };
  const main = thread.boundPr === undefined ? undefined : strip(thread.boundPr);
  const extras = (thread.extraPrs ?? []).map((extra) => strip(extra) ?? extra);
  const changed =
    main !== undefined || extras.some((extra, i) => extra !== (thread.extraPrs ?? [])[i]);
  if (!changed) return undefined;
  return {
    ...thread,
    ...(main === undefined ? {} : { boundPr: main }),
    ...(thread.extraPrs === undefined ? {} : { extraPrs: extras }),
  };
};

/**
 * A merge decision that didn't commit: the store couldn't write it (busy past its timeout, a full
 * disk, a failed COMMIT), so nothing of that transaction was kept.
 */
export class MergeDecisionUnrecorded extends Data.TaggedError("MergeDecisionUnrecorded")<{
  readonly message: string;
}> {}

/** The unrecorded decision for a store write that failed with `error`. */
export const unrecordedFrom = (error: SqlError): MergeDecisionUnrecorded =>
  new MergeDecisionUnrecorded({
    message: `Gram couldn't record the merge decision (${error.reason.cause instanceof Error ? error.reason.cause.message : error.message}), so nothing of it was kept.`,
  });

/** A decision as stored, with when it was last written. */
export interface StoredPrMergeDecision extends Omit<PrMergeDecision, "kind"> {
  /** Only a confirmed landing can turn a late withdrawal into a merged outcome. */
  readonly kind: PrMergeDecisionKind | "merged";
  readonly at: number;
}

const NOW_MS = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";

const isRepoName = (value: string) => `(typeof(${value}) = 'text' AND ${value} GLOB '?*/?*'
  AND ${value} NOT GLOB '*/*/*' AND ${value} NOT GLOB '*[^A-Za-z0-9_./-]*')`;

const type = (path: string) => `json_type(data, ${path})`;
const child = (path: string, key: string) => `${path} || '.${key}'`;
const isText = (path: string) => `${type(path)} IS 'text'`;
const isInt = (path: string) => `${type(path)} IS 'integer'`;
const isNumber = (path: string) => `coalesce(${type(path)} IN ('integer', 'real'), 0)`;
const isOneOf = (path: string, values: ReadonlyArray<string>) =>
  `(${isText(path)} AND json_extract(data, ${path}) IN (${values.map((v) => `'${v}'`).join(", ")}))`;
const optional = (path: string, check: (path: string) => string) =>
  `(${type(path)} IS NULL OR ${check(path)})`;
const isBool = (path: string) => `coalesce(${type(path)} IN ('true', 'false'), 0)`;
const isTrue = (path: string) => `${type(path)} IS 'true'`;
const isShortText = (max: number) => (path: string) =>
  `(${isText(path)} AND length(json_extract(data, ${path})) <= ${max})`;
const isObjectOf =
  (...checks: ReadonlyArray<(path: string) => string>) =>
  (path: string) =>
    `(${type(path)} IS 'object' AND ${checks.map((check) => check(path)).join(" AND ")})`;
const isArrayOf = (check: (path: string) => string, max?: number) => (path: string) =>
  `(${type(path)} IS 'array'${max === undefined ? "" : ` AND json_array_length(data, ${path}) <= ${max}`}
    AND NOT EXISTS (SELECT 1 FROM json_each(data, ${path}) AS item
      WHERE NOT coalesce(${check("item.fullkey")}, 0)))`;
const field = (key: string, check: (path: string) => string) => (path: string) =>
  check(child(path, key));
const maybe = (key: string, check: (path: string) => string) => (path: string) =>
  optional(child(path, key), check);
const METHODS = ["squash", "merge", "rebase"];
const isBranchName = (path: string) =>
  `(${isShortText(200)(path)} AND json_extract(data, ${path}) NOT GLOB '-*'
    AND json_extract(data, ${path}) NOT GLOB '*..*'
    AND json_extract(data, ${path}) NOT GLOB '*[^A-Za-z0-9_./-]*' AND json_extract(data, ${path}) != '')`;

const isMergeIntent = isObjectOf(
  field("method", (p) => isOneOf(p, METHODS)),
  maybe("after", isArrayOf(isObjectOf(field("repo", isText), field("number", isInt)), 8)),
  maybe("hold", isShortText(200)),
  maybe("holdWaitsOn", (p) => isOneOf(p, ["agent"])),
  maybe("heldAt", isNumber),
  maybe("heldBy", (p) => isOneOf(p, ["orchestrator", "thread"])),
  field("allowedBy", (p) => isOneOf(p, ["user", "autonomy"])),
  maybe(
    "userAuthorization",
    isObjectOf(
      ...["id", "callerId", "threadId", "workspaceId", "repo"].map((key) => field(key, isText)),
      field("number", isInt),
      field("method", (p) => isOneOf(p, METHODS)),
      maybe("reused", isTrue),
    ),
  ),
  maybe(
    "approved",
    isObjectOf(
      field("head", isText),
      field("baseRef", isText),
      field("fork", isBool),
      maybe("headRepo", isText),
    ),
  ),
  field("setAt", isNumber),
  maybe("failedOn", isText),
);

const isBinding = isObjectOf(
  field("repo", isText),
  field("number", isInt),
  field("monitor", isBool),
  maybe("reviewMonitor", isBool),
  maybe("mergeWhenReady", isMergeIntent),
);

const isPending = isObjectOf(
  field("pr", isObjectOf(field("repo", isText), field("number", isNumber))),
  field("threadId", isText),
  field("head", isText),
  maybe("branch", isText),
  maybe("tip", isText),
  field("at", isNumber),
  maybe("confirmedFailure", isTrue),
);

const isDisarmed = isObjectOf(
  field("number", isInt),
  field("method", (p) => isOneOf(p, METHODS)),
  maybe("head", isText),
);

const isFence = isObjectOf(
  field("key", isText),
  field("moved", isArrayOf(isText)),
  maybe("verifyAfter", isNumber),
);

const isFreeze = isObjectOf(
  (p) => isRepoName(`json_extract(data, ${child(p, "repo")})`),
  field("branch", isBranchName),
  field("threadId", isText),
  field("title", isText),
  maybe("workspaceId", isText),
  maybe("acrossWorkspaces", isTrue),
  field("reason", isShortText(200)),
  maybe("allow", isArrayOf(isInt, 4)),
  maybe("disarmed", (p) => `${type(p)} IS 'array'`),
  field("at", isNumber),
  maybe("since", isNumber),
  field("until", isNumber),
);

const isThreadRoot = isObjectOf(
  field("id", isText),
  maybe("extraPrs", (p) => `${type(p)} IS 'array'`),
);

/**
 * Migration 0025: the table, and a row for every pull request the store already holds an intent or
 * binding on, from live, archived and closed threads, merge fences and freezes. Each record is
 * checked against the shape Gram stores it in apart from reading its pull request: what fails
 * leaves a store-wide `uncertain` mark naming where, never a guess, and any pull request it still
 * names in Gram's own `owner/name` grammar keeps its row. Nothing in it is ever deleted.
 */
export const prMergeDecisions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE pr_merge_decisions (
    repo TEXT NOT NULL COLLATE NOCASE,
    number INTEGER NOT NULL,
    kind TEXT NOT NULL,
    actor TEXT,
    owner TEXT,
    authorization TEXT,
    at INTEGER NOT NULL,
    PRIMARY KEY (repo, number)
  ) WITHOUT ROWID`;
  yield* sql`CREATE TABLE pr_merge_decision_marks (
    key TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    detail TEXT
  )`;
  yield* sql.unsafe(`CREATE TEMP TABLE pr_docs AS
    SELECT source, id, data FROM (
      SELECT 'thread' AS source, id, data FROM threads
      UNION ALL SELECT 'closed', thread_id, data FROM closed_threads
      UNION ALL SELECT 'fence', key, data FROM merge_fences
      UNION ALL SELECT 'freeze', key, data FROM merge_freezes
    ) WHERE (CASE WHEN json_valid(data) THEN json_type(data) END) = 'object'`);
  yield* sql.unsafe(`CREATE TEMP TABLE pr_refs AS
    WITH spots(source, id, data, path, repo_path, kind) AS (
      SELECT source, id, data, '$.boundPr', '$.boundPr.repo', 'binding' FROM pr_docs
        WHERE source IN ('thread', 'closed') AND json_type(data, '$.boundPr') IS NOT NULL
      UNION ALL
      SELECT d.source, d.id, d.data, e.fullkey, e.fullkey || '.repo', 'binding'
        FROM pr_docs AS d, json_each(d.data, '$.extraPrs') AS e
        WHERE d.source IN ('thread', 'closed')
          AND json_type(d.data, '$.extraPrs') IN ('array', 'object')
      UNION ALL
      SELECT source, id, data, '$.pending', '$.pending.pr.repo', 'pending' FROM pr_docs
        WHERE source = 'fence' AND json_type(data, '$.pending') IS NOT NULL
      UNION ALL
      SELECT d.source, d.id, d.data, e.fullkey, '$.repo', 'disarmed'
        FROM pr_docs AS d, json_each(d.data, '$.disarmed') AS e
        WHERE d.source = 'freeze' AND json_type(d.data, '$.disarmed') IN ('array', 'object')
    ),
    ids AS (
      SELECT source, id, data, path, kind,
        CASE WHEN json_type(data, repo_path) = 'text' THEN json_extract(data, repo_path) END AS repo,
        CASE WHEN json_type(data, number_path) = 'integer'
          THEN json_extract(data, number_path) END AS number
      FROM (SELECT *, CASE kind WHEN 'pending' THEN path || '.pr.number'
        ELSE path || '.number' END AS number_path FROM spots)
    )
    SELECT source || ':' || id AS place, repo, number,
      CASE WHEN ${isRepoName("repo")} AND number > 0 THEN 1 ELSE 0 END AS identified,
      coalesce(CASE kind WHEN 'binding' THEN ${isBinding("path")}
        WHEN 'pending' THEN ${isPending("path")}
        ELSE ${isDisarmed("path")} END, 0) AS shaped
    FROM ids`);
  yield* sql.unsafe(`INSERT OR IGNORE INTO pr_merge_decisions (repo, number, kind, at)
    SELECT repo, number, 'preexisting', ${NOW_MS} FROM pr_refs WHERE identified = 1`);
  yield* sql.unsafe(`INSERT INTO pr_merge_decision_marks (key, at, detail)
    SELECT 'uncertain', ${NOW_MS}, json_group_array(DISTINCT place) FROM (
      SELECT place FROM pr_refs WHERE identified = 0 OR shaped = 0
      UNION ALL SELECT 'thread:' || id FROM threads
        WHERE id NOT IN (SELECT id FROM pr_docs WHERE source = 'thread')
      UNION ALL SELECT 'closed:' || thread_id FROM closed_threads
        WHERE thread_id NOT IN (SELECT id FROM pr_docs WHERE source = 'closed')
      UNION ALL SELECT 'fence:' || key FROM merge_fences
        WHERE key NOT IN (SELECT id FROM pr_docs WHERE source = 'fence')
      UNION ALL SELECT 'freeze:' || key FROM merge_freezes
        WHERE key NOT IN (SELECT id FROM pr_docs WHERE source = 'freeze')
      UNION ALL SELECT source || ':' || id FROM pr_docs WHERE NOT coalesce(CASE source
        WHEN 'fence' THEN ${isFence("'$'")}
        WHEN 'freeze' THEN ${isFreeze("'$'")}
        ELSE ${isThreadRoot("'$'")} END, 0)
    )`);
  yield* sql`DELETE FROM pr_merge_decision_marks WHERE key = 'uncertain' AND detail = '[]'`;
  yield* sql.unsafe(`INSERT INTO pr_merge_decision_marks (key, at) VALUES ('since', ${NOW_MS})`);
  yield* sql`DROP TABLE pr_refs`;
  yield* sql`DROP TABLE pr_docs`;
});

/**
 * Migration 0026: the merge cards still waiting on an answer, by pull request (`MergeAtStake`),
 * keyed as `requests` is. A card's row goes with its request, whichever way it ends.
 */
export const prMergeRequests = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE pr_merge_requests (
    thread_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    repo TEXT NOT NULL COLLATE NOCASE,
    number INTEGER NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (thread_id, request_id)
  )`;
  yield* sql`CREATE INDEX pr_merge_requests_pr ON pr_merge_requests (repo, number)`;
  yield* sql`CREATE TRIGGER pr_merge_requests_end AFTER DELETE ON requests BEGIN
    DELETE FROM pr_merge_requests WHERE thread_id = old.thread_id AND request_id = old.id;
  END`;
});

/**
 * Reserves `stake`'s pull request for card `requestId` of `threadId` before it is shown: a weak
 * `uncertain` decision, which stands until a decision replaces it, and the card's row.
 */
export const reserveMergeRequest = (
  sql: SqlClient.SqlClient,
  requestId: string,
  threadId: string,
  stake: MergeAtStake,
  at: number,
  holder: string,
) =>
  writePrMergeDecision(sql, { ...stake.pr, kind: "uncertain", actor: "pending" }, at).pipe(
    Effect.andThen(
      sql`INSERT INTO pr_merge_requests (thread_id, request_id, repo, number, reserved_at, holder_id)
        VALUES (${threadId}, ${requestId}, ${stake.pr.repo}, ${stake.pr.number}, ${at}, ${holder})`,
    ),
    Effect.asVoid,
  );

/**
 * Ends merge card `requestId` of `threadId` with a decision: removes its request (and with it its
 * row here) and writes the decision (`record`), together, so the decision is recorded once, as the card ends,
 * and only when the card was still open. `false`, writing nothing, when it wasn't.
 */
export const resolveMergeRequest = <E>(
  sql: SqlClient.SqlClient,
  threadId: string,
  requestId: string,
  record: Effect.Effect<unknown, E>,
) =>
  Effect.gen(function* () {
    const open = yield* sql<{ id: string }>`SELECT id FROM pending_requests
      WHERE thread_id = ${threadId} AND id = ${requestId}`;
    if (open.length === 0) return false;
    yield* sql`DELETE FROM pending_requests WHERE thread_id = ${threadId} AND id = ${requestId}`;
    yield* record;
    return true;
  });

/**
 * Claims a freeze's restoring of the GitHub auto-merge it took on `pr`, once GitHub's side has
 * been read: an `armed` decision by `freeze`, written only while the record still holds the
 * freeze's evidence of taking it (any decision), no stop, decline or hold since, and no merge card
 * waiting. A decision after the claim commits comes after the restoring, which then goes ahead.
 * Answers why not, or nothing once claimed.
 */
export const claimRestoration = (
  sql: SqlClient.SqlClient,
  pr: { readonly repo: string; readonly number: number },
  at: number,
) =>
  Effect.gen(function* () {
    const row = yield* readPrMergeDecision(sql, pr);
    if (row === undefined) return "Gram's merge record has nothing of the freeze taking it";
    if (row.kind === "stopped" || row.kind === "declined" || row.kind === "held")
      return `its merge is ${row.kind} on Gram's merge record, which a freeze ending doesn't undo`;
    if (row.actor === "interrupted") return "Gram lost the outcome of a merge approval";
    const waiting = yield* openRequestOf(sql, pr);
    if (waiting !== undefined) return waiting;
    yield* writePrMergeDecision(
      sql,
      { ...pr, kind: "armed", actor: "freeze", owner: row.owner },
      at,
    );
    return undefined;
  });

/**
 * Ends an exchange with the embedding app's hook reserved as `exchangeId` (`reserveMergeRequest`,
 * with no card of its own), recording how it ended (`record`, when it decided anything) in the
 * same transaction. `false`, writing nothing, when it had already ended.
 */
export const endMergeExchange = <E>(
  sql: SqlClient.SqlClient,
  threadId: string,
  exchangeId: string,
  record: Effect.Effect<unknown, E> | undefined,
) =>
  Effect.gen(function* () {
    const open = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM pr_merge_requests
      WHERE thread_id = ${threadId} AND request_id = ${exchangeId}`;
    if (Number(open[0]?.n ?? 0) === 0) return false;
    yield* sql`DELETE FROM pr_merge_requests
      WHERE thread_id = ${threadId} AND request_id = ${exchangeId}`;
    if (record !== undefined) yield* record;
    return true;
  });

/** Whether a merge card on `pr` is still waiting on an answer. */
const openRequestOf = (
  sql: SqlClient.SqlClient,
  pr: { readonly repo: string; readonly number: number },
) =>
  sql<{
    request_id: string;
    live: number;
  }>`SELECT request_id, EXISTS (SELECT 1 FROM pending_requests
      WHERE pending_requests.thread_id = pr_merge_requests.thread_id
        AND pending_requests.id = pr_merge_requests.request_id) AS live
    FROM pr_merge_requests WHERE repo = ${pr.repo} AND number = ${pr.number} LIMIT 1`.pipe(
    Effect.map(([open]) =>
      open === undefined
        ? undefined
        : open.request_id.startsWith("exchange:")
          ? "the embedding app's policy is being asked about its merge, or was cut off before Gram recorded how that ended"
          : Number(open.live) > 0
            ? "a merge card on it is waiting on an answer"
            : "a merge card on it was cut off before Gram recorded how it ended",
    ),
  );

/**
 * Releases card `requestId`'s reservation (`reserveMergeRequest`) when the card never made it into
 * the store, as when writing it failed or its call was interrupted first: nothing else would. Its
 * `uncertain` decision stays, and a card that is there keeps its reservation.
 */
export const releaseUnshownRequest = (
  sql: SqlClient.SqlClient,
  threadId: string,
  requestId: string,
) =>
  sql`DELETE FROM pr_merge_requests WHERE thread_id = ${threadId} AND request_id = ${requestId}
    AND NOT EXISTS (SELECT 1 FROM pending_requests WHERE thread_id = ${threadId} AND id = ${requestId})`.pipe(
    Effect.asVoid,
  );

export const mergeRequestPending = (
  sql: SqlClient.SqlClient,
  pr: { readonly repo: string; readonly number: number },
) =>
  sql<{ n: number }>`SELECT COUNT(*) AS n FROM pr_merge_requests
    WHERE repo = ${pr.repo} AND number = ${pr.number}`.pipe(
    Effect.map(([row]) => Number(row?.n ?? 0) > 0),
  );

/**
 * Records `decision` on its pull request. A strong kind replaces what was there; `preexisting` and
 * `uncertain` only fill an empty row, except that how a card ended (`uncertain`) replaces the
 * reservation it made (`uncertain` by `pending`). The row itself is never removed.
 */
export const writePrMergeDecision = (
  sql: SqlClient.SqlClient,
  decision: PrMergeDecision,
  at: number,
) =>
  decision.kind === "defaultArmed"
    ? Effect.die(new Error("a default arm is written only by armDefaultDecision"))
    : sql`INSERT INTO pr_merge_decisions (repo, number, kind, actor, owner, at)
    VALUES (${decision.repo}, ${decision.number}, ${decision.kind}, ${decision.actor},
      ${decision.owner ?? null}, ${at})
    ON CONFLICT (repo, number) DO UPDATE SET kind = excluded.kind, actor = excluded.actor,
      owner = excluded.owner, grant_id = NULL, at = excluded.at
    WHERE excluded.kind NOT IN ('preexisting', 'uncertain')
      OR (excluded.kind = 'uncertain' AND pr_merge_decisions.kind = 'uncertain'
        AND pr_merge_decisions.actor = 'pending' AND excluded.actor != 'pending')`.pipe(
        Effect.asVoid,
      );

/**
 * Arms `pr`'s merge by default for `owner`, under a new authorization it answers: only where `pr`
 * has no decision at all, and never while a merge card is waiting on it. A weak one blocks it as
 * well as a strong one: a withdrawn card, a host that couldn't be asked, an unbind, an incoming
 * thread and the table's own migration each leave one, which says someone may have meant otherwise.
 * `undefined`, writing nothing, when it may not.
 */
export const armDefaultDecision = (
  sql: SqlClient.SqlClient,
  pr: { readonly repo: string; readonly number: number },
  owner: string,
  at: number,
) =>
  Effect.gen(function* () {
    const authorization = randomUUID();
    yield* sql`INSERT INTO pr_merge_decisions (repo, number, kind, actor, owner, grant_id, at)
      SELECT ${pr.repo}, ${pr.number}, 'defaultArmed', 'default', ${owner}, ${authorization}, ${at}
      FROM pr_merge_decision_marks
      WHERE key = 'since' AND typeof(at) = 'integer' AND at BETWEEN 1 AND ${Date.now()}
        AND detail IS NULL AND NOT EXISTS (SELECT 1 FROM pr_merge_decision_marks WHERE key <> 'since')
        AND NOT EXISTS (SELECT 1 FROM pr_merge_requests WHERE repo = ${pr.repo} AND number = ${pr.number})
        AND NOT EXISTS (SELECT 1 FROM pr_merge_landed WHERE repo = ${pr.repo} AND number = ${pr.number})
      ON CONFLICT (repo, number) DO NOTHING`;
    const row = yield* readPrMergeDecision(sql, pr);
    return row?.kind === "defaultArmed" && row.authorization === authorization
      ? authorization
      : undefined;
  });

/**
 * Takes away the authorization a `defaultArmed` decision on `pr` gives, when it is still
 * `authorization`'s: an `uncertain` decision by `actor` stands in its place, which nothing
 * authorizes. Anything else on `pr` is left as it is.
 */
export const invalidateDefault = (
  sql: SqlClient.SqlClient,
  pr: { readonly repo: string; readonly number: number },
  authorization: string,
  actor: string,
  at: number,
) =>
  sql`UPDATE pr_merge_decisions SET kind = 'uncertain', actor = ${actor}, grant_id = NULL,
      at = ${at}
    WHERE repo = ${pr.repo} AND number = ${pr.number} AND kind = 'defaultArmed'
      AND grant_id = ${authorization}`.pipe(Effect.asVoid);

/** The decision recorded on `pr`, if any. */
export const readPrMergeDecision = (
  sql: SqlClient.SqlClient,
  pr: { readonly repo: string; readonly number: number },
) =>
  sql<{
    repo: string;
    number: number;
    kind: StoredPrMergeDecision["kind"];
    actor: string | null;
    owner: string | null;
    authorization: string | null;
    at: number;
  }>`SELECT repo, number, kind, actor, owner, grant_id AS authorization, at FROM pr_merge_decisions
    WHERE repo = ${pr.repo} AND number = ${pr.number}`.pipe(
    Effect.map(([row]): StoredPrMergeDecision | undefined =>
      row === undefined
        ? undefined
        : {
            repo: row.repo,
            number: row.number,
            kind: row.kind,
            actor: row.actor ?? "",
            ...(row.owner === null ? {} : { owner: row.owner }),
            ...(row.authorization === null ? {} : { authorization: row.authorization }),
            at: row.at,
          },
    ),
  );
