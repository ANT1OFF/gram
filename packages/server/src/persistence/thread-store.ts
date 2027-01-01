import { sideChatStore } from "./side-chats.ts";
import {
  completedReasonOf,
  decodePlan,
  readLedger,
  turnEndReasonOf,
  TurnPlanJson,
  turnRecord,
  type TurnRow,
} from "./ledger-reads.ts";
import { noteWithdrawals } from "./default-period.ts";
import { mergeHolder } from "./merge-holder.ts";
import { advanceDreamCursor, eventsAfter, readDreamCursor } from "./dream-cursor.ts";
import {
  applyProjectSettingsWrites,
  applySettingsPatch,
  CLOSED_THREADS_LIMIT,
  DEFAULT_SETTINGS,
  DRAFT_STASH_LIMIT,
  DraftStash,
  Dream,
  DreamWatermark,
  embeddingOn,
  FeatureCard,
  FeatureCardSummary,
  fieldsOf,
  GatewayProfile,
  type GramUIMessage,
  hostOf,
  InvalidState,
  Label,
  normalizeThreadPrs,
  claimsPr,
  armedFollowerOf,
  NotFound,
  Palette,
  PendingRequest,
  KeybindingOverrides,
  PERSONAL_SETTINGS,
  VIEW_SETTINGS,
  personalSettingKey,
  Project,
  ProjectId,
  ProjectLocalCheck,
  QueueItemId,
  RequestId,
  SeenConnector,
  Settings,
  SettingsPatch,
  settingsPatchPaths,
  splitSettingsPatch,
  TaskChipDataSchema,
  Thread,
  ThreadId,
  ThreadNotFound,
  ThreadPlan,
  ThreadWake,
  TurnEndReason,
  TurnId,
  UIMessageSchema,
  UsageSummary,
  UserInput,
  withoutPersonalSettings,
  WorkerReport,
  WorkspaceId,
  WorkspaceState,
} from "@gram/contracts";
import { projectRoot, projectRootKey } from "@gram/git";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { createHash, randomUUID } from "node:crypto";
import { SqlClient, SqlError } from "../platform/unstable.ts";
import { MigrationsLayer } from "./migrations.ts";
import { graduatedAppRow, graduatedSuppliedJson, suppliedOverlay } from "./graduated-settings.ts";
import { noteForeignCheckouts } from "../host/foreign-paths.ts";
import { cleanUp, queuedMessagesCleanup } from "./boot-cleanup.ts";
import { armedByOther, reactivatedClaims } from "./pr-claims.ts";
import { backfillProjectOrigins, originOfRow, originToRecord } from "./project-origins.ts";
import { notePrivacy, noteReaders } from "../embedding/readable-by.ts";
import { unlinkOrchestrationIn } from "./orchestration-links.ts";
import {
  holderMachinesIn,
  notePrivateThreads,
  rememberHolderIn,
  rememberPrivateIn,
} from "./private-readers.ts";
import { isLockWait, SearchCatchUp } from "./search-catch-up.ts";
import * as UpdateSeal from "./update-seal.ts";
import * as WalCheckpointer from "./wal-checkpointer.ts";
import { messageTextsAfter } from "./message-texts.ts";
import { captureReadWorker, layer as readWorkerLayer, withReadWorker } from "./read-worker.ts";
import { readUsageOverview } from "../usage/query.ts";
import { usageRows } from "./usage-rows.ts";
import {
  decodeMended,
  decodeStored,
  decodeStoredValue,
  type FieldPath,
  makeUnreadableLog,
  mapDecoded,
  mendedWrite,
  readableRow,
  readableRows,
} from "./stored.ts";
import { durableCommit, durableRecord, durableSqliteLayer } from "./durable-commit.ts";
import type { WriterKeep } from "./writer-worker.ts";
import {
  admitted,
  checkedDefaults,
  decideRevoking,
  invalidateCarried,
  type StoredThreads,
} from "./merge-default.ts";
import { mergeRecordWrites } from "./merge-record-store.ts";
import { readPrMergeDecision, unrecordedFrom } from "./pr-merge-decisions.ts";
import { loadThreads, loadingThreads, namingThreads, threadsStillLate } from "./late-loading.ts";
import { messageProgressRows } from "./message-progress.ts";
import { makeMessageReceipts } from "./message-receipts.ts";
import * as Kept from "./thread-words.ts";
import * as Words from "./words-sources.ts";
import { makeWorkspaceTextRows } from "./workspace-texts.ts";
import { closedRows, makePlacedThreads, type TakenRow } from "./placed-threads.ts";
import { makeWaitRows } from "./wait-rows.ts";
import { MergeFence, type PendingMerge } from "./merge-fence.ts";
import type { ServerRecords } from "./server-records.ts";
import { sqliteRecords } from "./sqlite-records.ts";
import { storedThreadList, summaryItems } from "./thread-list.ts";
import { afterStart } from "../platform/after-start.ts";
import * as Predicate from "effect/Predicate";
import {
  ClosedWorker,
  type TurnRecord,
  type TaskRecord,
  type WorkerReportRecord,
  type MovedTurn,
  type MovedHistory,
  type MovedThread,
  type LatestWorkerReport,
  type OrchestrationEventRecord,
  type SettingsAuditEntry,
  type SettingsAuditRecord,
  type MessageMark,
  type SeqMessage,
  type StoredMessage,
  type UserMessagesRead,
  type UserMessageQuery,
  type ActorEventRecord,
  type StoredQueuedInput,
  type ThreadStoreShape,
} from "./store-port.ts";

export type * from "./store-port.ts";

/**
 * `next` with `parkedAt` kept in step with `parked`: stamped `now` when an edit archives the thread,
 * kept while it stays archived, and dropped when it is unarchived. The worktree sweep counts an
 * archived worker's grace from it.
 */
export const stampParked = (before: Thread, next: Thread, now: number): Thread => {
  if (!next.parked) {
    if (next.parkedAt === undefined) return next;
    const { parkedAt: _, ...unparked } = next;
    return unparked;
  }
  if (!before.parked) return { ...next, parkedAt: now };
  return before.parkedAt === undefined || next.parkedAt !== undefined
    ? next
    : { ...next, parkedAt: before.parkedAt };
};

const ClosedWorkers = Schema.Array(ClosedWorker);

const USER_PAGE_FIRST = 16;
const USER_PAGE_FIRST_MAX = 64;
const USER_PAGE_MAX = 512;

/**
 * The first `count` of a thread's user messages that `keep` takes, read from its newest or its
 * oldest, in seq order. It reads pages of growing size and stops once it has them, so the newest of
 * a long orchestrator's thousands is found without decoding the rest.
 */
export const findUserMessages = (
  store: Pick<ThreadStoreShape, "userMessagePage">,
  threadId: ThreadId,
  query: UserMessageQuery,
): Effect.Effect<ReadonlyArray<GramUIMessage>> =>
  Effect.gen(function* () {
    const found: Array<GramUIMessage> = [];
    let after: number | undefined;
    let limit = Math.min(Math.max(query.count, USER_PAGE_FIRST), USER_PAGE_FIRST_MAX);
    let done = false;
    while (!done && found.length < query.count) {
      const page = yield* store.userMessagePage(threadId, { from: query.from, limit, after });
      for (const { message } of page.messages) {
        if (query.until !== undefined && query.until(message)) {
          done = true;
          break;
        }
        if (query.keep !== undefined && !query.keep(message)) continue;
        found.push(message);
        if (found.length >= query.count) break;
      }
      if (page.next === undefined) break;
      after = page.next;
      limit = Math.min(limit * 2, USER_PAGE_MAX);
    }
    return query.from === "newest" ? found.toReversed() : found;
  });

const samePrRef = (
  a: { readonly repo: string; readonly number: number },
  b: { readonly repo: string; readonly number: number },
) => a.number === b.number && a.repo.toLowerCase() === b.repo.toLowerCase();

const recordClaims = (thread: Thread, pending: PendingMerge) =>
  claimsPr(thread, pending.pr) ||
  (pending.branch !== undefined &&
    ([thread.checkout, ...(thread.extraCheckouts ?? [])].some(
      (checkout) => checkout.branch === pending.branch,
    ) ||
      (thread.ownedBranches ?? []).some((owned) => owned.branch === pending.branch)));

const StoredActorJson = Schema.Union([
  Schema.Literal("server"),
  Schema.Struct({
    person: Schema.optionalKey(Schema.String),
    workspaceId: Schema.optionalKey(WorkspaceId),
  }),
]);

const ThreadWakePr = Schema.Struct({
  onPr: ThreadWake.fields.onPr,
  on: ThreadWake.fields.on,
  seen: ThreadWake.fields.seen,
  fired: ThreadWake.fields.fired,
  conditionState: ThreadWake.fields.conditionState,
});

const threadWakePrJson = (wake: ThreadWake): string | null =>
  wake.onPr === undefined && wake.conditionState === undefined
    ? null
    : toJson(ThreadWakePr, {
        ...(wake.onPr === undefined ? {} : { onPr: wake.onPr }),
        ...(wake.on === undefined ? {} : { on: wake.on }),
        ...(wake.seen === undefined ? {} : { seen: wake.seen }),
        ...(wake.fired === undefined ? {} : { fired: wake.fired }),
        ...(wake.conditionState === undefined ? {} : { conditionState: wake.conditionState }),
      });

interface RequestRow {
  readonly thread_id: string;
  readonly id: string;
  readonly request: string;
}

const alreadyHere = (message: string) => new InvalidState({ message });

const roleOf = (role: string): GramUIMessage["role"] =>
  role === "user" || role === "system" ? role : "assistant";
const toJson = <S extends Schema.Top>(schema: S, value: S["Type"]): string =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stored values are JSON, so any stored schema encodes to unknown
  JSON.stringify(Schema.encodeSync(schema as unknown as Schema.Codec<S["Type"], unknown>)(value));

const ENCODED_DEFAULT_SETTINGS = Schema.encodeSync(Settings)(DEFAULT_SETTINGS);

const bool = (n: number | bigint | null | undefined) => Number(n ?? 0) !== 0;

const CACHE_SIZE_KIB = 16_384;

const MMAP_SIZE_BYTES = 64 * 1024 * 1024;

const configurePageCache = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    yield* sql.unsafe(`PRAGMA cache_size = -${CACHE_SIZE_KIB}`);
    yield* sql.unsafe(`PRAGMA mmap_size = ${MMAP_SIZE_BYTES}`);
  });

const WORKSPACE_MOVED = { _tag: "WorkspaceMoved" } as const;

const keepReader = (before: Thread, next: Thread): Thread =>
  keepReaders(before, keepPerson(before, keepReaderOnly(before, next)));

const keepReaders = (before: Thread, next: Thread): Thread => {
  if (next.readers === before.readers) return next;
  if (before.readers === undefined) {
    const { readers: _, ...rest } = next;
    return rest;
  }
  return { ...next, readers: before.readers };
};

const keepReaderOnly = (before: Thread, next: Thread): Thread => {
  if (next.readableBy === before.readableBy) return next;
  if (before.readableBy === undefined) {
    const { readableBy: _, ...rest } = next;
    return rest;
  }
  return { ...next, readableBy: before.readableBy };
};

const keepPerson = (before: Thread, next: Thread): Thread => {
  if (next.startedBy === before.startedBy) return next;
  if (before.startedBy === undefined) {
    const { startedBy: _, ...rest } = next;
    return rest;
  }
  return { ...next, startedBy: before.startedBy };
};

/** The most people one `personNames` call looks up. */
export const PERSON_NAMES_MAX = 200;

const run = <A, E, R>(
  effect: Effect.Effect<A, E | SqlError, R>,
): Effect.Effect<A, Exclude<E, SqlError>, R> =>
  effect.pipe(
    Effect.catch((e) =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- TypeScript can't narrow a generic E by instanceof
      e instanceof SqlError ? Effect.die(e) : Effect.fail(e as Exclude<E, SqlError>),
    ),
  );

export class ThreadStore extends Context.Service<ThreadStore, ThreadStoreShape>()(
  "@gram/server/ThreadStore",
) {
  static readonly layerNoDeps: Layer.Layer<ThreadStore, never, SqlClient.SqlClient> = Layer.effect(
    ThreadStore,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const reads = withReadWorker(yield* captureReadWorker);
      const unreadable = makeUnreadableLog();
      yield* notePrivateThreads(sql);
      yield* run(backfillProjectOrigins(sql));
      const receiptScope = yield* Effect.scope;
      const tx = <A, E, R>(effect: Effect.Effect<A, E, R>) => run(sql.withTransaction(effect));
      const commitReservation = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        durableCommit(sql, effect);

      const writeMergeFence = (fence: MergeFence) =>
        sql`INSERT INTO merge_fences (key, launch)
        VALUES (${fence.key}, ${toJson(MergeFence, fence)})
        ON CONFLICT (key) DO UPDATE SET launch = excluded.launch`.pipe(Effect.asVoid);

      const insertSettingsAudit = (entry: SettingsAuditEntry) =>
        Effect.gen(function* () {
          const [row] = yield* sql<{ seq: number }>`INSERT INTO settings_audit (at, thread_id,
              proposer_role, scope, workspace_id, request_id, approved_by, approved_at, changes,
              shown, reason, project_id)
            VALUES (${entry.at}, ${entry.threadId}, ${entry.proposerRole}, ${entry.scope},
              ${entry.workspaceId ?? null}, ${entry.requestId ?? null}, ${entry.approvedBy},
              ${entry.approvedAt}, ${JSON.stringify(entry.changes)}, ${JSON.stringify(entry.shown)},
              ${entry.reason ?? null}, ${entry.projectId ?? null})
            RETURNING seq`;
          const auditSeq = Number(row!.seq);
          if (entry.workspaceId !== undefined) {
            yield* sql`INSERT INTO orchestration_events (workspace_id, at, kind, data)
              VALUES (${entry.workspaceId}, ${entry.at}, ${"settings"}, ${JSON.stringify({
                by: entry.threadId,
                role: entry.proposerRole,
                approvedBy: entry.approvedBy,
                requestId: entry.requestId,
                changes: entry.changes,
                auditSeq,
              })})`;
          }
          return auditSeq;
        });

      const purgeHistory = (id: string) =>
        Effect.gen(function* () {
          yield* sql`DELETE FROM closed_messages WHERE thread_id = ${id}`;
          yield* sql`DELETE FROM closed_turns WHERE thread_id = ${id}`;
          yield* sql`DELETE FROM message_receipts WHERE thread_id = ${id}
            AND thread_id NOT IN (SELECT id FROM threads)
            AND thread_id NOT IN (SELECT thread_id FROM closed_threads)`;
          yield* sql`DELETE FROM side_answers WHERE thread_id = ${id}
            AND thread_id NOT IN (SELECT id FROM threads)
            AND thread_id NOT IN (SELECT thread_id FROM closed_threads)`;
          yield* sql`DELETE FROM worker_reports WHERE thread_id = ${id}
            AND thread_id NOT IN (SELECT id FROM threads)`;
          yield* sql`DELETE FROM thread_plans WHERE thread_id = ${id}
            AND thread_id NOT IN (SELECT id FROM threads)`;
        });

      const movedThreadConflictOf = (
        threadId: string,
        turnIds: ReadonlyArray<string>,
        whose: string,
      ) =>
        Effect.gen(function* () {
          const [taken] = yield* sql<{ id: string }>`SELECT id FROM threads WHERE id = ${threadId}
            UNION ALL SELECT thread_id FROM closed_threads WHERE thread_id = ${threadId}
            UNION ALL SELECT thread_id FROM closed_messages WHERE thread_id = ${threadId}
            UNION ALL SELECT thread_id FROM messages WHERE thread_id = ${threadId}
            UNION ALL SELECT thread_id FROM thread_plans WHERE thread_id = ${threadId}
            LIMIT 1`;
          if (taken !== undefined) return `${whose} is already on this server.`;
          for (const turnId of turnIds) {
            const [known] = yield* sql<{ id: string }>`SELECT id FROM turns WHERE id = ${turnId}
              UNION ALL SELECT id FROM closed_turns WHERE id = ${turnId} LIMIT 1`;
            if (known !== undefined) {
              return `A turn of ${whose.charAt(0).toLowerCase()}${whose.slice(1)} is already on this server.`;
            }
          }
          return undefined;
        });

      const movedConflictOf = (
        workspaceId: string,
        threadId: string | undefined,
        turnIds: ReadonlyArray<string>,
      ) =>
        Effect.gen(function* () {
          const [workspace] = yield* sql<{
            id: string;
          }>`SELECT id FROM workspaces WHERE id = ${workspaceId}`;
          if (workspace !== undefined) return "This workspace is already on this server.";
          if (threadId === undefined) return undefined;
          return yield* movedThreadConflictOf(threadId, turnIds, "This workspace's orchestrator");
        });

      const writeMovedClosed = (moved: MovedThread) =>
        Effect.gen(function* () {
          const threadId = moved.thread.id;
          yield* sql`INSERT INTO closed_threads (thread_id, closed_at, data, workers)
            VALUES (${threadId}, ${moved.closedAt}, ${toJson(Thread, moved.thread)}, NULL)`;
          for (const [index, { message, turnId }] of moved.messages.entries()) {
            yield* sql`INSERT INTO closed_messages
                (thread_id, id, seq, role, turn_id, message)
              VALUES (${threadId}, ${message.id}, ${index + 1}, ${message.role},
                ${turnId ?? null}, ${JSON.stringify(message)})`;
          }
          for (const turn of moved.turns) {
            yield* sql`INSERT INTO closed_turns
                (id, thread_id, started_at, ended_at, reason, usage, cost_usd)
              VALUES (${turn.id}, ${threadId}, ${turn.startedAt}, ${turn.endedAt ?? null},
                ${turn.reason ?? null},
                ${turn.usage === undefined ? null : toJson(UsageSummary, turn.usage)},
                ${turn.usage?.costUsd ?? null})`;
          }
          const plan = moved.plan === undefined ? null : toJson(ThreadPlan, moved.plan);
          const turnPlan =
            moved.turnPlan === undefined ? null : toJson(TurnPlanJson, moved.turnPlan);
          if (plan !== null || turnPlan !== null) {
            yield* sql`INSERT INTO thread_plans (thread_id, plan, turn_plan, rev)
              VALUES (${threadId}, ${plan}, ${turnPlan}, 1)`;
          }
        });

      const rememberPrivate = (table: "threads" | "closed_threads", ids: ReadonlyArray<string>) =>
        rememberPrivateIn(sql, table, ids);

      const keepClosed = (
        id: string,
        closedAt: number,
        data: string,
        workers: ReadonlyArray<ClosedWorker> = [],
      ) =>
        Effect.gen(function* () {
          yield* sql`INSERT INTO closed_threads (thread_id, closed_at, data, workers)
            VALUES (${id}, ${closedAt}, ${data},
              ${workers.length === 0 ? null : toJson(ClosedWorkers, workers)})
            ON CONFLICT (thread_id) DO UPDATE SET closed_at = excluded.closed_at,
              workers = excluded.workers, data = excluded.data`;
          const evicted = yield* sql<{ thread_id: string }>`SELECT thread_id FROM closed_threads
            ORDER BY closed_at DESC, rowid DESC LIMIT -1 OFFSET ${CLOSED_THREADS_LIMIT}`;
          for (const { thread_id: evictedId } of evicted) {
            yield* rememberPrivate("closed_threads", [evictedId]);
            yield* sql`DELETE FROM closed_threads WHERE thread_id = ${evictedId}`;
            yield* purgeHistory(evictedId);
          }
        });

      const loadingPushedOut = <A, E>(id: string, closing: Effect.Effect<A, E>) =>
        run(
          Effect.gen(function* () {
            if (threadsStillLate(sql).length === 0) return;
            const evicted = yield* sql<{ id: string }>`SELECT thread_id AS id FROM closed_threads
            WHERE thread_id <> ${id}
            ORDER BY closed_at DESC, rowid DESC LIMIT -1 OFFSET ${CLOSED_THREADS_LIMIT - 1}`;
            yield* loadThreads(
              sql,
              evicted.map((row) => row.id),
            );
          }),
        ).pipe(Effect.andThen(closing));

      const openedAt = Date.now();
      const takenOut = new Set<string>();
      yield* afterStart(
        Effect.suspend(() => cleanUp(sql, { now: Date.now(), startedAt: openedAt, takenOut })).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        ),
        "1 minute",
      );

      interface StoredMessageRow {
        readonly id: string;
        readonly seq: number;
        readonly rev: number;
        readonly role: string;
        readonly turn_id: string | null;
        readonly message: string;
      }

      const messageRows = (
        table: "messages" | "closed_messages",
        threadId: string,
        rows: ReadonlyArray<{ readonly id: string; readonly message: string }>,
      ) =>
        readableRows(
          unreadable,
          table,
          rows,
          (r) => `${threadId}/${r.id}`,
          (r) => decodeStored(UIMessageSchema, r.message),
        );

      const waitRows = makeWaitRows({ sql, unreadable, run, tx });
      const wordRows = Kept.makeThreadWordRows(sql);
      const sourceRows = Words.makeWordsSourceRows(sql);
      const textRows = makeWorkspaceTextRows(sql, sourceRows);

      const readPlan = (threadId: string) =>
        Effect.gen(function* () {
          const [row] = yield* sql<{ plan: string | null; turn_plan: string | null }>`
            SELECT plan, turn_plan FROM thread_plans WHERE thread_id = ${threadId}`;
          return yield* decodePlan(unreadable, threadId, row);
        });
      interface WakeRow {
        id: string;
        thread_id: string;
        at: number;
        set_at: number;
        note: string;
        pr: string | null;
      }
      const wakeRows = (rows: ReadonlyArray<WakeRow>) =>
        readableRows(
          unreadable,
          "thread_wakes",
          rows,
          (r) => r.id,
          (r) => {
            const pr = r.pr === null ? undefined : decodeStored(ThreadWakePr, r.pr);
            if (pr !== undefined && !pr.ok) return pr;
            return decodeStored(
              ThreadWake,
              JSON.stringify({
                id: r.id,
                threadId: r.thread_id,
                at: Number(r.at),
                setAt: Number(r.set_at),
                note: r.note,
                ...pr?.value,
                ...(pr?.value.conditionState === undefined
                  ? {}
                  : { condition: pr.value.conditionState.spec }),
              }),
            );
          },
        );

      interface ProjectRow {
        id: string;
        root: string;
        name: string;
        repo_root: string | null;
        bookmarked: number;
        last_opened_at: number | null;
        local_check?: string | null;
        folder_trust?: string | null;
        origin_identity?: string | null;
      }
      const toProject = (r: ProjectRow): Project => {
        const decoded =
          r.local_check == null
            ? undefined
            : decodeStored(ProjectLocalCheck, r.local_check, { onExcessProperty: "error" });
        return Schema.decodeUnknownSync(Project)({
          id: r.id,
          root: r.root,
          name: r.name,
          ...(r.repo_root === null ? {} : { repoRoot: r.repo_root }),
          ...originOfRow(r.origin_identity),
          ...(decoded?.ok ? { localCheck: decoded.value } : {}),
          localCheckRevision: createHash("sha256")
            .update(JSON.stringify([r.local_check ?? null]))
            .digest("hex"),
          ...(decoded !== undefined && !decoded.ok
            ? {
                localCheckUnavailable:
                  "Stored local-check configuration is unreadable; local evidence is unavailable until approved repair.",
              }
            : {}),
          bookmarked: bool(r.bookmarked),
          ...(r.folder_trust === "trusted" || r.folder_trust === "untrusted"
            ? { folderTrust: r.folder_trust }
            : {}),
          ...(r.last_opened_at === null ? {} : { lastOpenedAt: Number(r.last_opened_at) }),
        });
      };

      const projectAt = (root: string) =>
        sql<ProjectRow>`SELECT * FROM projects`.pipe(
          Effect.map((rows) => {
            const key = projectRootKey(root);
            return rows.find((row) => projectRootKey(row.root) === key);
          }),
        );

      type Registering = Parameters<ThreadStoreShape["registerProject"]>[0];
      const originFor = (input: Registering) =>
        run(projectAt(projectRoot(input.root))).pipe(
          Effect.flatMap((row) =>
            run(originToRecord(sql, row, projectRoot(input.repoRoot ?? input.root))),
          ),
        );

      const registerIn = (input: Registering, originIdentity: string | null) =>
        Effect.gen(function* () {
          const root = projectRoot(input.root);
          const { name } = input;
          const repoRoot = input.repoRoot === undefined ? undefined : projectRoot(input.repoRoot);
          const row = yield* projectAt(root);
          if (row !== undefined) return { project: toProject(row), created: false };
          const id = Schema.decodeSync(ProjectId)(randomUUID());
          yield* sql`INSERT INTO projects (id, root, name, repo_root, bookmarked, origin_identity)
              VALUES (${id}, ${root}, ${name}, ${repoRoot ?? null}, 0, ${originIdentity})`;
          const project = toProject({
            id,
            root,
            name,
            repo_root: repoRoot ?? null,
            bookmarked: 0,
            last_opened_at: null,
            origin_identity: originIdentity,
          });
          return { project, created: true };
        });

      const registerProject: ThreadStoreShape["registerProject"] = (input) =>
        originFor(input).pipe(Effect.flatMap((origin) => tx(registerIn(input, origin))));

      const ensureProject: ThreadStoreShape["ensureProject"] = (input) =>
        registerProject(input).pipe(Effect.map(({ project }) => project));

      const listProjects = run(
        sql<ProjectRow>`SELECT * FROM projects ORDER BY name`.pipe(
          Effect.map((rows) => rows.map(toProject)),
        ),
      );

      const setProjectFolderTrust: ThreadStoreShape["setProjectFolderTrust"] = (id, trusted) =>
        tx(
          Effect.gen(function* () {
            const value = trusted ? "trusted" : "untrusted";
            yield* sql`UPDATE projects SET folder_trust = ${value} WHERE id = ${id}`;
            const row = (yield* sql<ProjectRow>`SELECT * FROM projects WHERE id = ${id}`)[0];
            if (row === undefined) {
              return yield* new NotFound({
                entity: "project",
                id,
                message: "That project no longer exists.",
              });
            }
            return toProject(row);
          }),
        );

      const setProjectBookmarked: ThreadStoreShape["setProjectBookmarked"] = (id, bookmarked) =>
        tx(
          Effect.gen(function* () {
            yield* sql`UPDATE projects SET bookmarked = ${bookmarked ? 1 : 0} WHERE id = ${id}`;
            const row = (yield* sql<ProjectRow>`SELECT * FROM projects WHERE id = ${id}`)[0];
            if (row === undefined) {
              return yield* new NotFound({
                entity: "project",
                id,
                message: "That project no longer exists.",
              });
            }
            return toProject(row);
          }),
        );

      const forgetProject: ThreadStoreShape["forgetProject"] = (id) =>
        tx(
          Effect.gen(function* () {
            const row = (yield* sql<ProjectRow>`SELECT * FROM projects WHERE id = ${id}`)[0];
            if (row === undefined) {
              return yield* new NotFound({
                entity: "project",
                id,
                message: "That project no longer exists.",
              });
            }
            const [threads] = yield* sql<{ count: number }>`SELECT COUNT(*) AS count FROM threads
              WHERE project_id = ${id}`;
            if (Number(threads?.count ?? 0) > 0) {
              return yield* new InvalidState({
                message: `Close the threads in ${row.name} before removing it from recents.`,
              });
            }
            yield* sql`DELETE FROM projects WHERE id = ${id}`;
          }),
        );

      const nextRevision = sql<{ rev: number }>`UPDATE feed_revision SET rev = rev + 1
        WHERE id = 0 RETURNING rev`.pipe(Effect.map(([row]) => Number(row!.rev)));

      const requestsOf = (rows: ReadonlyArray<RequestRow>) =>
        readableRows(
          unreadable,
          "requests",
          rows,
          (r) => `${r.thread_id}/${r.id}`,
          (r) =>
            mapDecoded(decodeStored(PendingRequest, r.request), (request) => ({
              threadId: ThreadId.make(r.thread_id),
              request,
            })),
        );
      const openRequests = sql<RequestRow>`SELECT thread_id, id, request FROM pending_requests
        ORDER BY created_at, rowid`.pipe(
        Effect.flatMap(requestsOf),
        Effect.map((rows) => {
          const byThread = new Map<ThreadId, Array<PendingRequest>>();
          for (const { threadId, request } of rows) {
            const own = byThread.get(threadId);
            if (own === undefined) byThread.set(threadId, [request]);
            else own.push(request);
          }
          return byThread;
        }),
      );

      const writeThread = (unstamped: Thread) =>
        Effect.gen(function* () {
          if (unstamped.labels.length > 1)
            return yield* Effect.die(new Error(`thread ${unstamped.id} has more than one label`));
          const thread: Thread = { ...unstamped, revision: yield* nextRevision };
          noteForeignCheckouts(thread);
          notePrivacy(thread);
          noteReaders(thread);
          yield* sql`INSERT INTO threads
            (id, project_id, agent_session_id, pinned, parked, created_at, last_activity_at, thread_json,
              host_id)
          VALUES (${thread.id}, ${thread.projectId}, ${thread.agentSessionId ?? null},
            ${thread.pinned ? 1 : 0}, ${thread.parked ? 1 : 0}, ${thread.createdAt},
            ${thread.lastActivityAt}, ${toJson(Thread, thread)}, ${hostOf(thread.checkout)})
          ON CONFLICT (id) DO UPDATE SET
            agent_session_id = excluded.agent_session_id,
            host_id = excluded.host_id,
            pinned = excluded.pinned,
            parked = excluded.parked,
            last_activity_at = excluded.last_activity_at,
            thread_json = excluded.thread_json`;
          return thread;
        });

      const { listThreads, threadRows } = storedThreadList(sql, unreadable);

      const readThread = (id: ThreadId) =>
        sql<{ data: string }>`SELECT thread_json AS data FROM threads WHERE id = ${id}`.pipe(
          Effect.flatMap((rows) =>
            rows[0] === undefined
              ? Effect.succeed(undefined)
              : readableRow(unreadable, "threads", id, decodeStored(Thread, rows[0].data)),
          ),
          Effect.map((thread) => {
            if (thread !== undefined) {
              noteForeignCheckouts(thread);
              notePrivacy(thread);
            }
            return thread;
          }),
          Effect.flatMap((thread) =>
            thread === undefined
              ? Effect.fail(new ThreadNotFound({ threadId: id }))
              : Effect.succeed(thread),
          ),
        );

      const storedThreads: StoredThreads = {
        read: (id) =>
          readThread(id).pipe(Effect.catchTag("ThreadNotFound", () => Effect.succeed(undefined))),
        write: writeThread,
      };

      const editThread = (
        id: ThreadId,
        f: Parameters<ThreadStoreShape["updateThread"]>[1],
        authorityCaller: ThreadId | undefined,
        claimScan: Parameters<ThreadStoreShape["updateThread"]>[3],
        decision?: Parameters<ThreadStoreShape["updateThreadDeciding"]>[2],
      ) =>
        Effect.gen(function* () {
          const thread = yield* readThread(id);
          const base =
            authorityCaller === undefined && claimScan === undefined
              ? undefined
              : yield* readThreadAuthority(thread, authorityCaller ?? id);
          const context =
            claimScan === undefined
              ? base
              : {
                  ...base!,
                  prClaimedByOther: yield* otherThreadBindsPr(id, claimScan.pr),
                  prArmedByOther: armedByOther((yield* claimRows).threads, id, claimScan.pr),
                };
          const next = yield* holdForReservations(
            thread,
            keepReader(thread, normalizeThreadPrs(f(thread, context))),
          ).pipe(Effect.flatMap((held) => holdForArmedFollowers(thread, held)));
          const stamped = stampParked(thread, next, Date.now());
          const decided = decision?.(stamped);
          const written =
            decided === undefined
              ? stamped
              : ((yield* decideRevoking(sql, decided, Date.now(), storedThreads, stamped)) ??
                stamped);
          yield* wordRows.changes(thread, written);
          return yield* writeThread(yield* checkedDefaults(sql, thread, written, Date.now()));
        });
      const updateThread: ThreadStoreShape["updateThread"] = (id, f, authorityCaller, claimScan) =>
        tx(editThread(id, f, authorityCaller, claimScan));
      const updateThreadDeciding: ThreadStoreShape["updateThreadDeciding"] = (
        id,
        f,
        decision,
        authorityCaller,
        claimScan,
      ) =>
        durableRecord(sql, editThread(id, f, authorityCaller, claimScan, decision)).pipe(
          Effect.catch((e) => Effect.fail(e instanceof SqlError ? unrecordedFrom(e) : e)),
        );

      const takeRev = (threadId: string, reset = false) =>
        Effect.gen(function* () {
          const rev = yield* nextRevision;
          yield* reset
            ? sql`UPDATE threads SET feed_rev = ${rev}, feed_reset_rev = ${rev}
                WHERE id = ${threadId}`
            : sql`UPDATE threads SET feed_rev = ${rev} WHERE id = ${threadId}`;
          return rev;
        });

      const truncateMessages = (threadId: ThreadId, messageId: string, inclusive: boolean) =>
        Effect.gen(function* () {
          const [target] = yield* sql<{ seq: number }>`SELECT seq FROM messages
            WHERE thread_id = ${threadId} AND id = ${messageId}`;
          if (target === undefined) return 0;
          const removed = inclusive
            ? yield* sql<{
                id: string;
              }>`DELETE FROM messages WHERE thread_id=${threadId} AND seq >= ${target.seq} RETURNING id`
            : yield* sql<{
                id: string;
              }>`DELETE FROM messages WHERE thread_id=${threadId} AND seq > ${target.seq} RETURNING id`;
          yield* takeRev(threadId, true);
          return removed.length;
        });

      const progress = messageProgressRows(sql);
      const writeMessage = (
        threadId: ThreadId,
        message: GramUIMessage,
        turnId: string | undefined,
        open: boolean,
      ) =>
        Effect.gen(function* () {
          const rev = yield* takeRev(threadId);
          const words = Kept.wordsOfMessage(message);
          if (words !== undefined) {
            const known = yield* sql`SELECT 1 FROM messages
                WHERE thread_id = ${threadId} AND id = ${message.id}`;
            if (known.length === 0) yield* wordRows.add(threadId, words);
          }
          yield* sql`INSERT INTO messages (thread_id, id, seq, role, turn_id, message, rev, progress)
              VALUES (${threadId}, ${message.id},
                (SELECT COALESCE(MAX(seq), 0) + 1 FROM messages WHERE thread_id = ${threadId}),
                ${message.role}, ${turnId ?? null}, ${JSON.stringify(message)}, ${rev},
                ${open ? rev : null})
              ON CONFLICT (thread_id, id) DO UPDATE SET
                message = excluded.message,
                turn_id = COALESCE(excluded.turn_id, messages.turn_id),
                rev = excluded.rev,
                search_pending = NULL,
                progress = excluded.progress`;
          if (open) yield* progress.open(threadId, message);
          return rev;
        });
      const writeCopies = (to: ThreadId, copies: ReadonlyArray<GramUIMessage>, rev: number) =>
        Effect.forEach(
          copies.entries(),
          ([index, message]) =>
            sql`INSERT INTO messages (thread_id, id, seq, role, turn_id, message, rev)
              VALUES (${to}, ${message.id}, ${index + 1}, ${message.role}, NULL,
                ${JSON.stringify(message)}, ${rev})`,
          { discard: true },
        );
      const writeQueue = (threadId: ThreadId, queue: ReadonlyArray<StoredQueuedInput>) =>
        Effect.forEach(
          queue.entries(),
          ([position, item]) =>
            sql`INSERT OR REPLACE INTO queue_items
              (thread_id, id, position, input, notice_key, turn_id, actor)
              VALUES (${threadId}, ${item.id}, ${position}, ${toJson(UserInput, item.input)},
                ${item.noticeKey ?? null}, ${item.turnId ?? null},
                ${item.actor === undefined ? null : toJson(StoredActorJson, item.actor)})`,
          { discard: true },
        );
      const upsertMessage: ThreadStoreShape["upsertMessage"] = (threadId, message, turnId) =>
        tx(writeMessage(threadId, message, turnId, false));

      const entityStore = <S extends Schema.Top & { Type: { id: string } }>(
        table: "labels" | "palettes" | "profiles",
        entity: NotFound["entity"],
        schema: S,
      ) => ({
        list: run(
          sql<{ id: string; data: string }>`SELECT id, data FROM ${sql(table)} ORDER BY rowid`.pipe(
            Effect.flatMap((rows) =>
              readableRows(
                unreadable,
                table,
                rows,
                (r) => r.id,
                (r) => decodeStored(schema, r.data),
              ),
            ),
          ),
        ),
        upsert: (value: S["Type"]) =>
          run(
            sql`INSERT INTO ${sql(table)} (id, data) VALUES (${value.id}, ${toJson(schema, value)})
              ON CONFLICT (id) DO UPDATE SET data = excluded.data`,
          ),
        remove: (id: string) =>
          tx(
            Effect.gen(function* () {
              const rows = yield* sql<{
                id: string;
              }>`SELECT id FROM ${sql(table)} WHERE id = ${id}`;
              if (rows.length === 0) return yield* new NotFound({ entity, id });
              yield* sql`DELETE FROM ${sql(table)} WHERE id = ${id}`;
            }),
          ),
      });
      const labels = entityStore("labels", "label", Label);
      const palettes = entityStore("palettes", "palette", Palette);
      const profiles = entityStore("profiles", "profile", GatewayProfile);

      const storedSettings = sql<{
        value: string;
      }>`SELECT value FROM settings WHERE key = 'app'`.pipe(
        Effect.map((r) => graduatedAppRow(r[0]?.value)),
      );
      const SUPPLIED_KEY = "supplied";
      const KEYBINDINGS_KEY = "keybindings";
      let supplied: { readonly patch: SettingsPatch | undefined } | undefined;
      const readSupplied = Effect.gen(function* () {
        if (supplied !== undefined) return supplied.patch;
        const rows = yield* sql<{
          value: string;
        }>`SELECT value FROM settings WHERE key = ${SUPPLIED_KEY}`;
        let patch: SettingsPatch | undefined;
        try {
          patch =
            rows[0] === undefined
              ? undefined
              : Schema.decodeUnknownSync(SettingsPatch)(graduatedSuppliedJson(rows[0].value));
        } catch {
          yield* Effect.logWarning("supplied settings unreadable; ignored");
          patch = undefined;
        }
        supplied ??= { patch };
        return supplied.patch;
      });
      const withSupplied = (settings: Settings) =>
        Effect.map(readSupplied, (patch) =>
          patch === undefined || !embeddingOn(settings)
            ? settings
            : applySettingsPatch(settings, suppliedOverlay(patch)),
        );
      const readSettings = Effect.gen(function* () {
        return yield* withSupplied(yield* readStoredSettings);
      });
      const readPersonPatches = (person: string) =>
        Effect.gen(function* () {
          const rows = yield* sql<{
            key: string;
            value: string;
          }>`SELECT key, value FROM person_settings WHERE person = ${person}`;
          const held = new Map(rows.map((row) => [row.key, row.value]));
          const patches: Array<SettingsPatch> = [];
          for (const path of [...PERSONAL_SETTINGS, ...VIEW_SETTINGS]) {
            const stored = held.get(personalSettingKey(path));
            if (stored === undefined) continue;
            try {
              const value: unknown = JSON.parse(stored);
              patches.push(
                Schema.decodeUnknownSync(SettingsPatch)({ [path[0]]: { [path[1]]: value } }),
              );
            } catch {
              yield* Effect.logWarning("a person's setting is unreadable; ignored").pipe(
                Effect.annotateLogs({ key: personalSettingKey(path) }),
              );
            }
          }
          return patches;
        });
      const readSettingsFor = (person: string) =>
        Effect.gen(function* () {
          const shared = withoutPersonalSettings(yield* readStoredSettings);
          return yield* withSupplied(
            (yield* readPersonPatches(person)).reduce(applySettingsPatch, shared),
          );
        });
      const readStoredSettings = Effect.gen(function* () {
        const stored = yield* storedSettings;
        if (stored === undefined) return DEFAULT_SETTINGS;
        const { value, mended } = decodeMended(
          Settings,
          DEFAULT_SETTINGS,
          ENCODED_DEFAULT_SETTINGS,
          stored,
        );
        if (mended.length > 0) yield* unreadable("settings", "app", mended);
        return value;
      });
      const writeSettings = (given: Settings, givenTouched?: ReadonlyArray<FieldPath>) =>
        Effect.gen(function* () {
          const settings = yield* withSupplied(given);
          const patch = yield* readSupplied;
          const touched =
            givenTouched === undefined || patch === undefined || settings === given
              ? givenTouched
              : [...givenTouched, ...settingsPatchPaths(patch)];
          const stored = yield* storedSettings;
          const { json, replacesUnreadable } = mendedWrite(
            Settings,
            DEFAULT_SETTINGS,
            ENCODED_DEFAULT_SETTINGS,
            stored,
            Schema.encodeSync(Settings)(settings),
            touched,
          );
          if (replacesUnreadable) {
            const at = yield* Clock.currentTimeMillis;
            yield* sql`INSERT OR REPLACE INTO settings (key, value)
              VALUES (${`app.unreadable.${at}`}, ${stored!})`;
            yield* Effect.logWarning("stored row set aside").pipe(
              Effect.annotateLogs({
                table: "settings",
                key: "app",
                setAsideAs: `app.unreadable.${at}`,
              }),
            );
          }
          yield* sql`INSERT INTO settings (key, value) VALUES ('app', ${JSON.stringify(json)})
            ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
        });

      const SEEN_CONNECTORS_KEY = "claudeai.connectors";
      const readSeenConnectors = Effect.gen(function* () {
        const rows = yield* sql<{
          value: string;
        }>`SELECT value FROM settings WHERE key = ${SEEN_CONNECTORS_KEY}`;
        const stored = rows[0]?.value;
        if (stored === undefined) return [];
        const list = yield* readableRow(
          unreadable,
          "settings",
          SEEN_CONNECTORS_KEY,
          decodeStored(Schema.Array(Schema.Unknown), stored),
        );
        return yield* readableRows(
          unreadable,
          "settings",
          (list ?? []).map((value, index) => ({ value, index })),
          ({ index }) => `${SEEN_CONNECTORS_KEY}[${index}]`,
          ({ value }) => decodeStoredValue(SeenConnector, value),
        );
      });

      const updateCompletion: ThreadStoreShape["updateCompletion"] = (id, f) =>
        tx(
          Effect.gen(function* () {
            const current = yield* readThread(id);
            const next = f(current);
            if (next === undefined) return { thread: current, changed: false };
            const stored = yield* writeThread(next);
            yield* sql`UPDATE threads SET completed_reason = ${next.completedReason ?? null}
              WHERE id = ${id}`;
            return { thread: stored, changed: true };
          }),
        );

      const setCompletion: ThreadStoreShape["setCompletion"] = (id, completion) =>
        updateCompletion(id, (thread) => {
          const { completedAt, completedReason, ...rest } = thread;
          void completedAt;
          void completedReason;
          return completion === undefined
            ? rest
            : { ...rest, completedAt: completion.at, completedReason: completion.reason };
        }).pipe(Effect.map(({ thread }) => thread));

      const unlinkOrchestration = (id: ThreadId, keepReports = false) =>
        unlinkOrchestrationIn(sql, id, keepReports);

      const writeWorkspace = (state: WorkspaceState) =>
        Effect.gen(function* () {
          const id = state.workspace.id;
          yield* noteWithdrawals(sql, state);
          yield* textRows.writing(state);
          yield* sql`INSERT INTO workspaces (id, orchestrator_thread_id, created_at, data)
          VALUES (${id}, ${state.workspace.orchestratorThreadId ?? null},
            ${state.workspace.createdAt}, ${toJson(WorkspaceState, state)})
          ON CONFLICT (id) DO UPDATE SET
            orchestrator_thread_id = excluded.orchestrator_thread_id,
            data = excluded.data`;
        });

      const readWorkspace = (id: WorkspaceId) =>
        sql<{ data: string }>`SELECT data FROM workspaces WHERE id = ${id}`.pipe(
          Effect.flatMap((rows) =>
            rows[0] === undefined
              ? Effect.succeed(undefined)
              : readableRow(
                  unreadable,
                  "workspaces",
                  id,
                  decodeStored(WorkspaceState, rows[0].data),
                ),
          ),
          Effect.flatMap((state) =>
            state === undefined
              ? Effect.fail(
                  new NotFound({
                    entity: "workspace",
                    id,
                    message: "That workspace no longer exists.",
                  }),
                )
              : Effect.succeed(state),
          ),
        );

      const readThreadAuthority = (thread: Thread, callerId: ThreadId) =>
        Effect.gen(function* () {
          return {
            caller: yield* readThread(callerId).pipe(Effect.orElseSucceed(() => undefined)),
            workspace:
              thread.workspaceId === undefined
                ? undefined
                : yield* readWorkspace(thread.workspaceId).pipe(
                    Effect.orElseSucceed(() => undefined),
                  ),
            settings: yield* readSettings,
          };
        });

      const claimRows = sql<{
        id: string;
        data: string;
        parked: number;
      }>`SELECT id, thread_json AS data, parked FROM threads`.pipe(
        Effect.flatMap((rows) =>
          Effect.gen(function* () {
            const threads: Array<Thread> = [];
            const [unknown, unknownParked]: [Array<ThreadId>, Array<ThreadId>] = [[], []];
            for (const row of rows) {
              const decoded = threadRows.decode(row);
              if (decoded.ok) {
                threads.push(decoded.value);
                continue;
              }
              yield* unreadable("threads", row.id, decoded.paths);
              (row.parked === 1 ? unknownParked : unknown).push(ThreadId.make(row.id));
            }
            return { threads, unknown, unknownParked } as const;
          }),
        ),
      );

      const insertRow = (thread: Thread) =>
        Effect.gen(function* () {
          const before = Option.getOrUndefined(yield* readThread(thread.id).pipe(Effect.option));
          const incoming = yield* admitted(sql, before, thread, Date.now());
          yield* before === undefined ? wordRows.begin(thread) : wordRows.changes(before, incoming);
          return yield* writeThread(
            yield* holdForReservations(
              before,
              before === undefined ? incoming : keepReader(before, incoming),
            ).pipe(
              Effect.flatMap((held) => holdForArmedFollowers(before, held)),
              Effect.flatMap((held) => checkedDefaults(sql, [before, incoming], held, Date.now())),
            ),
          );
        });
      const placed = makePlacedThreads(sql, claimRows, unreadable);

      const takeFirst = (rows: ReadonlyArray<TakenRow>) =>
        Effect.gen(function* () {
          for (const { thread_id: id, data, closed_at: closedAt, workers: stored } of rows) {
            const decoded = decodeStored(Thread, data);
            if (!decoded.ok) continue;
            takenOut.add(id);
            placed.taken(decoded.value);
            yield* sql`DELETE FROM closed_threads WHERE thread_id = ${id}`;
            const workers = stored === null ? undefined : decodeStored(ClosedWorkers, stored);
            return {
              closed: { thread: decoded.value, closedAt: Number(closedAt) },
              workers: workers?.ok === true ? workers.value : [],
            };
          }
          return undefined;
        });

      const otherThreadBindsPr = (
        excludeId: ThreadId,
        pr: { readonly repo: string; readonly number: number },
      ) =>
        claimRows.pipe(
          Effect.map(
            ({ threads, unknown }) =>
              unknown.some((id) => id !== excludeId) ||
              threads.some(
                (thread) => thread.id !== excludeId && !thread.parked && claimsPr(thread, pr),
              ),
          ),
        );

      const reservationsOfOthers = (excludeId: ThreadId) =>
        sql<{ data: string }>`SELECT launch AS data FROM merge_fences`.pipe(
          Effect.map((rows) =>
            rows.flatMap((row) => {
              const pending = Schema.decodeUnknownSync(MergeFence)(JSON.parse(row.data)).pending;
              return pending === undefined || pending.threadId === excludeId ? [] : [pending];
            }),
          ),
        );

      const holdForReservations = (before: Thread | undefined, next: Thread) =>
        Effect.gen(function* () {
          if (next.parked) return next;
          const reserved = yield* reservationsOfOthers(next.id);
          if (reserved.length === 0) return next;
          if (before === undefined || before.parked) {
            for (const pending of reserved) {
              const sameProject =
                before !== undefined &&
                (yield* readThread(pending.threadId).pipe(Effect.option)).pipe(
                  Option.match({
                    onNone: () => true,
                    onSome: (owner) => owner.projectId === next.projectId,
                  }),
                );
              if (recordClaims(next, pending) || sameProject) {
                yield* Effect.logWarning("restoration deferred by a reserved merge").pipe(
                  Effect.annotateLogs({
                    threadId: next.id,
                    pr: `${pending.pr.repo}#${pending.pr.number}`,
                    reservedBy: pending.threadId,
                  }),
                );
                return { ...next, parked: true };
              }
            }
            return next;
          }
          const claimed = [
            ...(next.boundPr === undefined ? [] : [next.boundPr]),
            ...(next.extraPrs ?? []).filter((extra) => extra.mergeWhenReady !== undefined),
          ];
          const bound = claimed.find(
            (pr) => !claimsPr(before, pr) && reserved.some((each) => samePrRef(each.pr, pr)),
          );
          if (bound === undefined) return next;
          const pending = reserved.find((each) => samePrRef(each.pr, bound))!;
          yield* Effect.logWarning("binding of a reserved PR refused").pipe(
            Effect.annotateLogs({
              threadId: next.id,
              pr: `${bound.repo}#${bound.number}`,
              reservedBy: pending.threadId,
            }),
          );
          const { boundPr: _, extraPrs: __, ...rest } = next;
          return {
            ...rest,
            ...(before.boundPr === undefined ? {} : { boundPr: before.boundPr }),
            ...(before.extraPrs === undefined ? {} : { extraPrs: before.extraPrs }),
          };
        });

      const holdForArmedFollowers = (before: Thread | undefined, next: Thread) =>
        Effect.gen(function* () {
          const main = next.boundPr;
          if (next.parked) return next;
          if (before === undefined || before.parked) {
            if (main === undefined && !(next.extraPrs ?? []).some((e) => e.mergeWhenReady))
              return next;
            const held = reactivatedClaims((yield* claimRows).threads, next);
            if (held !== next)
              yield* Effect.logWarning("a thread came back without its claim on an armed PR").pipe(
                Effect.annotateLogs({ threadId: next.id }),
              );
            return held;
          }
          if (main === undefined) return next;
          if (before.boundPr !== undefined && samePrRef(before.boundPr, main)) return next;
          const armed = armedFollowerOf((yield* claimRows).threads, next.id, main);
          if (armed === undefined) return next;
          yield* Effect.logWarning("main binding of another thread's armed PR refused").pipe(
            Effect.annotateLogs({ threadId: next.id, pr: `${main.repo}#${main.number}` }),
          );
          const { boundPr: _, extraPrs: __, ...rest } = next;
          return {
            ...rest,
            ...(before.boundPr === undefined ? {} : { boundPr: before.boundPr }),
            ...(before.extraPrs === undefined ? {} : { extraPrs: before.extraPrs }),
          };
        });

      const messagesHolding = (
        threadId: ThreadId,
        needles: ReadonlyArray<string>,
        role: "user" | undefined,
      ) =>
        needles.length === 0
          ? Effect.succeed([])
          : run(
              sql<{ id: string; message: string }>`SELECT id, message FROM thread_messages
                WHERE thread_id = ${threadId}
                  AND ${role === undefined ? sql`1` : sql`role = 'user'`}
                  AND ${sql.or(
                    [...new Set(needles)].map((needle) => sql`instr(message, ${needle}) > 0`),
                  )}
                ORDER BY seq`.pipe(
                Effect.flatMap((rows) => messageRows("messages", threadId, rows)),
              ),
            );
      const messagesWith: ThreadStoreShape["messagesWith"] = (threadId, needles, role) =>
        messagesHolding(
          threadId,
          needles.map((needle) => JSON.stringify(needle).slice(1, -1)),
          role,
        );

      const store: ThreadStoreShape = {
        messageReceipt: makeMessageReceipts(sql, receiptScope, commitReservation),
        ...sideChatStore(sql, run),
        setCompletion,
        updateCompletion,
        listQueue: (threadId) =>
          run(
            sql<{
              id: string;
              input: string;
              notice_key: string | null;
              turn_id: string | null;
              actor: string | null;
            }>`SELECT id, input, notice_key, turn_id, actor FROM queue_items
              WHERE thread_id = ${threadId} ORDER BY position`.pipe(
              Effect.flatMap((rows) =>
                readableRows(
                  unreadable,
                  "queue_items",
                  rows,
                  (r) => `${threadId}/${r.id}`,
                  (r) =>
                    mapDecoded(decodeStored(UserInput, r.input), (input): StoredQueuedInput => {
                      const actor =
                        r.actor === null ? undefined : decodeStored(StoredActorJson, r.actor);
                      return {
                        id: QueueItemId.make(r.id),
                        input,
                        ...(r.notice_key === null ? {} : { noticeKey: r.notice_key }),
                        ...(r.turn_id === null ? {} : { turnId: TurnId.make(r.turn_id) }),
                        ...(actor === undefined ? {} : { actor: actor.ok ? actor.value : {} }),
                      };
                    }),
                ),
              ),
            ),
          ),
        putQueue: (threadId, queue) =>
          tx(
            Effect.gen(function* () {
              const stored = yield* sql<{ id: string; input: string }>`SELECT id, input
                FROM queue_items WHERE thread_id = ${threadId}`;
              for (const row of stored) {
                if (!decodeStored(UserInput, row.input).ok) continue;
                yield* sql`DELETE FROM queue_items WHERE thread_id = ${threadId} AND id = ${row.id}`;
              }
              yield* writeQueue(threadId, queue);
            }),
          ),
        getMessage: (threadId, messageId) =>
          run(
            sql<{ message: string }>`SELECT message FROM thread_messages
              WHERE thread_id = ${threadId} AND id = ${messageId}`.pipe(
              Effect.flatMap((rows) =>
                rows[0] === undefined
                  ? Effect.succeed(undefined)
                  : readableRow(
                      unreadable,
                      "messages",
                      `${threadId}/${messageId}`,
                      decodeStored(UIMessageSchema, rows[0].message),
                    ),
              ),
            ),
          ),
        getMessageTurn: (threadId, messageId) =>
          run(
            sql<{ role: string; turn_id: string | null }>`SELECT role, turn_id FROM messages
              WHERE thread_id = ${threadId} AND id = ${messageId}`.pipe(
              Effect.map((rows) =>
                rows[0] === undefined
                  ? undefined
                  : {
                      role: roleOf(rows[0].role),
                      turnId: rows[0].turn_id === null ? undefined : TurnId.make(rows[0].turn_id),
                    },
              ),
            ),
          ),
        lastSender: (threadId) =>
          run(
            sql<{
              person: string | null;
            }>`SELECT json_extract(message, '$.metadata.sentBy') AS person
              FROM thread_messages
              WHERE thread_id = ${threadId} AND role = 'user' AND json_valid(message)
                AND json_extract(message, '$.metadata.author') = 'user'
              ORDER BY seq DESC LIMIT 1`.pipe(
              Effect.map((rows) =>
                typeof rows[0]?.person === "string" ? rows[0].person : undefined,
              ),
            ),
          ),
        previousMessage: (threadId, messageId) =>
          run(
            sql<{ id: string; message: string }>`SELECT id, message FROM thread_messages
              WHERE thread_id = ${threadId} AND seq < (
                SELECT seq FROM messages WHERE thread_id = ${threadId} AND id = ${messageId}
              )
              ORDER BY seq DESC LIMIT 1`.pipe(
              Effect.flatMap((rows) =>
                rows[0] === undefined
                  ? Effect.succeed(undefined)
                  : readableRow(
                      unreadable,
                      "messages",
                      `${threadId}/${rows[0].id}`,
                      decodeStored(UIMessageSchema, rows[0].message),
                    ),
              ),
            ),
          ),
        rewindThread: (threadId, plan, restoreFiles = Effect.void) =>
          tx(
            Effect.gen(function* () {
              const { limitWait, limitCleared, ...settled } = yield* readThread(threadId);
              const waited = {
                ...(limitWait === undefined ? {} : { limitWait }),
                ...(limitCleared === undefined ? {} : { limitCleared }),
              };
              const before = plan.dropsWaiting === true ? settled : { ...settled, ...waited };
              const [target] = yield* sql<{
                role: string;
                turn_id: string | null;
              }>`SELECT role,turn_id FROM messages WHERE thread_id=${threadId} AND id=${plan.messageId}`;
              if (
                target === undefined ||
                target.role !== plan.role ||
                (target.turn_id ?? undefined) !== plan.turnId ||
                before.checkout.path !== plan.cwd
              )
                return yield* new InvalidState({
                  threadId,
                  message:
                    "The rewind target changed; history and files are preserved. Resolve the target again.",
                });
              yield* truncateMessages(
                threadId,
                plan.messageId,
                plan.inclusive ?? plan.role === "user",
              );
              const {
                agentSessionId,
                agentSessionUnused,
                codexHome,
                rewoundTo: _rewound,
                forkedFrom,
                ...rest
              } = before;
              void agentSessionId;
              void agentSessionUnused;
              void codexHome;
              if (plan.resumeAt === undefined)
                yield* writeThread({
                  ...rest,
                  ...(forkedFrom === undefined
                    ? {}
                    : {
                        forkedFrom:
                          forkedFrom.threadId === undefined
                            ? {}
                            : { threadId: forkedFrom.threadId },
                      }),
                });
              else yield* writeThread({ ...before, rewoundTo: plan.resumeAt });
              if (plan.retold !== undefined)
                yield* writeMessage(threadId, plan.retold, undefined, false);
              if (plan.dropsWaiting === true)
                yield* sql`DELETE FROM queue_items WHERE thread_id = ${threadId}`;
              yield* restoreFiles;
              return yield* readThread(threadId);
            }),
          ),
        truncateMessagesFrom: (threadId, messageId) =>
          tx(truncateMessages(threadId, messageId, true)),
        truncateMessagesAfter: (threadId, messageId) =>
          tx(truncateMessages(threadId, messageId, false)),
        deleteMessage: (threadId, messageId) =>
          tx(
            Effect.gen(function* () {
              const removed = yield* sql<{ id: string }>`DELETE FROM messages
                WHERE thread_id = ${threadId} AND id = ${messageId} RETURNING id`;
              if (removed.length === 0) return false;
              yield* takeRev(threadId, true);
              return true;
            }),
          ),
        deleteQueuedMessages: () =>
          Effect.gen(function* () {
            const queued = yield* sql<{ id: string }>`SELECT DISTINCT thread_id AS id
              FROM queue_items`;
            yield* loadThreads(sql, [JSON.stringify(queued.map(({ id }) => id))]);
            return yield* tx(
              Effect.gen(function* () {
                const removed = yield* queuedMessagesCleanup(sql);
                for (const threadId of new Set(removed.map((row) => row.thread_id))) {
                  yield* takeRev(threadId, true);
                }
                return removed.length;
              }),
            );
          }).pipe(run, namingThreads),
        getCompletedReason: (id) =>
          run(
            sql<{ completed_reason: string | null }>`SELECT completed_reason FROM threads
              WHERE id = ${id}`.pipe(
              Effect.map((rows) => completedReasonOf(rows[0]?.completed_reason)),
            ),
          ),
        updateSettings: (f, touched) =>
          tx(
            Effect.gen(function* () {
              yield* writeSettings(f(yield* readSettings), touched);
              return yield* readSettings;
            }),
          ),
        usageOverview: (query, history) =>
          run(
            readUsageOverview(usageRows, query, history).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              reads,
            ),
          ),
        ensureProject,
        registerProject,
        listProjects,
        updateProjectLocalCheckAudited: (id, writes, audit, expectedRevision) =>
          tx(
            Effect.gen(function* () {
              const row = (yield* sql<ProjectRow>`SELECT * FROM projects WHERE id = ${id}`)[0];
              if (row === undefined) return undefined;
              const before = toProject(row);
              if (before.localCheckRevision !== expectedRevision) return undefined;
              const next = applyProjectSettingsWrites(before, writes);
              if (next === undefined) return undefined;
              const checked = Schema.decodeUnknownSync(Project)(next);
              yield* sql`UPDATE projects SET local_check = ${checked.localCheck === undefined ? null : JSON.stringify(checked.localCheck)} WHERE id = ${id}`;
              const auditSeq = yield* insertSettingsAudit({ ...audit, projectId: id });
              return { auditSeq };
            }),
          ),
        setProjectBookmarked,
        setProjectFolderTrust,
        forgetProject,

        insertThread: (thread) => placed.settling(thread.id, tx(insertRow(thread))),
        setThreadReaders: (ids, readers) =>
          tx(
            Effect.gen(function* () {
              const changed: Array<ThreadId> = [];
              for (const id of ids) {
                const open = yield* readThread(id).pipe(Effect.option);
                if (Option.isSome(open)) {
                  if (open.value.readableBy === undefined) continue;
                  const { readers: _, ...rest } = open.value;
                  yield* writeThread(
                    readers.length === 0 ? rest : { ...rest, readers: [...readers] },
                  );
                  changed.push(id);
                  continue;
                }
                const rows = yield* sql<{ data: string }>`SELECT data FROM closed_threads
                  WHERE thread_id = ${id}`;
                for (const row of rows) {
                  const closed = decodeStored(Thread, row.data);
                  if (!closed.ok || closed.value.readableBy === undefined) continue;
                  const { readers: _, ...rest } = closed.value;
                  const next: Thread =
                    readers.length === 0 ? rest : { ...rest, readers: [...readers] };
                  yield* sql`UPDATE closed_threads SET data = ${toJson(Thread, next)}
                    WHERE thread_id = ${id}`;
                  noteReaders(next);
                  changed.push(id);
                }
              }
              return changed;
            }),
          ),
        getThread: (id) => run(readThread(id)),
        getThreadWithAuthority: (id, callerId) =>
          tx(
            Effect.gen(function* () {
              const thread = yield* readThread(id);
              return { thread, context: yield* readThreadAuthority(thread, callerId) };
            }),
          ),
        updateThreadDeciding,
        ...mergeRecordWrites(
          sql,
          yield* mergeHolder(sql),
          storedThreads,
          readThreadAuthority,
          claimRows,
          otherThreadBindsPr,
          writeMergeFence,
        ),
        prMergeDecision: (pr) => run(readPrMergeDecision(sql, pr)),
        listMergeFences: run(
          sql<{ data: string }>`SELECT launch AS data FROM merge_fences`.pipe(
            Effect.map((rows) =>
              rows.map((row) => Schema.decodeUnknownSync(MergeFence)(JSON.parse(row.data))),
            ),
          ),
        ),
        listThreads: run(listThreads),
        summaryItems: run(summaryItems(sql)),
        openRequests: run(openRequests),
        loadThreads: tx(
          Effect.gen(function* () {
            const threads = yield* listThreads;
            const queued = yield* sql<{ id: ThreadId }>`SELECT DISTINCT thread_id AS id
              FROM queue_items`;
            return {
              threads,
              queued: new Set(queued.map((row) => row.id)),
            };
          }),
        ),
        listThreadsForClaims: run(claimRows),
        placedThreads: (closedSince) => tx(placed.read(closedSince)),
        updateThread,
        removeThread: (id) =>
          tx(
            Effect.gen(function* () {
              const gone = yield* storedThreads.read(id);
              if (gone !== undefined) yield* invalidateCarried(sql, gone, Date.now());
              for (const table of [
                "queue_items",
                "pending_requests",
                "tasks",
                "messages",
                "turns",
                "draft_stashes",
                "thread_plans",
                "helper_outputs",
                "wait_items",
                "thread_wakes",
                "thread_outputs",
                "side_chats",
              ]) {
                yield* sql`DELETE FROM ${sql(table)} WHERE thread_id = ${id}`;
              }
              yield* rememberPrivate("threads", [id]);
              yield* rememberHolderIn(sql, id);
              yield* sql`DELETE FROM threads WHERE id = ${id}`;
              yield* sql`DELETE FROM message_receipts WHERE thread_id = ${id}
                AND thread_id NOT IN (SELECT thread_id FROM closed_threads)`;
              yield* sql`DELETE FROM side_answers WHERE thread_id = ${id}
                AND thread_id NOT IN (SELECT thread_id FROM closed_threads)`;
              yield* unlinkOrchestration(id);
            }),
          ),
        closeThread: (id, closedAt) =>
          loadingPushedOut(
            id,
            tx(
              Effect.gen(function* () {
                const live = yield* sql<{
                  data: string;
                }>`SELECT thread_json AS data FROM threads WHERE id = ${id}`;
                if (live.length === 0) return;
                const closing = yield* storedThreads.read(id);
                if (closing !== undefined) yield* invalidateCarried(sql, closing, Date.now());
                const linked = yield* sql<{ data: string }>`SELECT thread_json AS data FROM threads
                WHERE CASE WHEN json_valid(thread_json)
                  THEN json_extract(thread_json, '$.spawnedBy.threadId') = ${id} ELSE 0 END`;
                const workers = linked.flatMap((row): Array<ClosedWorker> => {
                  const decoded = decodeStored(Thread, row.data);
                  return decoded.ok && decoded.value.spawnedBy !== undefined
                    ? [{ threadId: decoded.value.id, feature: decoded.value.spawnedBy.feature }]
                    : [];
                });
                yield* keepClosed(id, closedAt, live[0]!.data, workers);
                yield* purgeHistory(id);
                yield* sql`INSERT INTO closed_messages (thread_id, id, seq, role, turn_id, message)
                SELECT thread_id, id, seq, role, turn_id, message FROM thread_messages
                WHERE thread_id = ${id}`;
                yield* sql`INSERT INTO closed_turns
                (id, thread_id, started_at, ended_at, reason, usage, cost_usd, checkpoint_ref,
                  words_kept)
                SELECT id, thread_id, started_at, ended_at, reason, usage, cost_usd, checkpoint_ref,
                  words_kept
                FROM turns WHERE thread_id = ${id}`;
                for (const table of [
                  "queue_items",
                  "pending_requests",
                  "tasks",
                  "messages",
                  "turns",
                  "draft_stashes",
                  "helper_outputs",
                  "wait_items",
                  "thread_wakes",
                  "thread_outputs",
                  "side_chats",
                ]) {
                  yield* sql`DELETE FROM ${sql(table)} WHERE thread_id = ${id}`;
                }
                yield* rememberHolderIn(sql, id);
                yield* sql`DELETE FROM threads WHERE id = ${id}`;
                yield* unlinkOrchestration(id, true);
              }),
            ),
          ),
        restoreClosedHistory: (id) =>
          tx(
            Effect.gen(function* () {
              const rev = yield* takeRev(id, true);
              yield* sql`INSERT INTO messages (thread_id, id, seq, role, turn_id, message, rev)
                SELECT thread_id, id, seq, role, turn_id, message, ${rev} FROM closed_messages
                WHERE thread_id = ${id} ORDER BY seq`;
              yield* sql`INSERT INTO turns
                (id, thread_id, started_at, ended_at, reason, usage, cost_usd, checkpoint_ref,
                  words_kept)
                SELECT id, thread_id, started_at, ended_at, reason, usage, cost_usd, checkpoint_ref,
                  words_kept
                FROM closed_turns WHERE thread_id = ${id}`;
              yield* purgeHistory(id);
            }),
          ),

        listClosed: run(
          closedRows(sql).pipe(
            Effect.flatMap((rows) =>
              readableRows(
                unreadable,
                "closed_threads",
                rows,
                (r) => r.id,
                (r) => r.read,
              ),
            ),
            Effect.tap((closed) =>
              Effect.sync(() => closed.forEach(({ thread }) => notePrivacy(thread))),
            ),
          ),
        ),
        closedWorkers: (id) =>
          run(
            sql<{ workers: string | null }>`SELECT workers FROM closed_threads
              WHERE thread_id = ${id}`.pipe(
              Effect.map((rows) => {
                const text = rows[0]?.workers;
                if (text === undefined || text === null) return [];
                const decoded = decodeStored(ClosedWorkers, text);
                return decoded.ok ? decoded.value : [];
              }),
            ),
          ),
        rememberClosed: (thread, closedAt, workers) =>
          placed.settling(
            thread.id,
            loadingPushedOut(
              thread.id,
              tx(keepClosed(thread.id, closedAt, toJson(Thread, thread), workers)),
            ),
          ),
        takeNewestClosed: tx(
          sql<TakenRow>`SELECT thread_id, data, closed_at, workers FROM closed_threads
            ORDER BY closed_at DESC, rowid DESC`.pipe(Effect.flatMap(takeFirst)),
        ),
        takeClosed: (threadId) =>
          tx(
            sql<TakenRow>`SELECT thread_id, data, closed_at, workers FROM closed_threads
              WHERE thread_id = ${threadId}`.pipe(Effect.flatMap(takeFirst)),
          ),
        closedHolderOf: (workspaceId) => run(holderMachinesIn(sql, workspaceId)),
        forgetClosed: (threadId) =>
          placed.settling(
            threadId,
            tx(
              Effect.gen(function* () {
                yield* rememberPrivate("closed_threads", [threadId]);
                yield* sql`DELETE FROM closed_threads WHERE thread_id = ${threadId}`;
                yield* sql`DELETE FROM message_receipts WHERE thread_id = ${threadId}
                AND thread_id NOT IN (SELECT id FROM threads)`;
              }),
            ),
          ),
        eraseClosed: (threadId) =>
          placed.settling(
            threadId,
            tx(
              Effect.gen(function* () {
                yield* rememberPrivate("closed_threads", [threadId]);
                yield* sql`DELETE FROM closed_threads WHERE thread_id = ${threadId}`;
                yield* purgeHistory(threadId);
                yield* wordRows.forget(threadId);
              }),
            ),
          ),

        listMessages: (threadId) =>
          run(
            sql<{ id: string; message: string }>`SELECT id, message FROM thread_messages
              WHERE thread_id = ${threadId} ORDER BY seq`.pipe(
              Effect.flatMap((rows) => messageRows("messages", threadId, rows)),
            ),
          ),
        userMessagePage: (threadId, { from, limit, after }) => {
          const take = Math.max(1, Math.floor(Math.min(limit, Number.MAX_SAFE_INTEGER)));
          const rows =
            from === "newest"
              ? after === undefined
                ? sql<{ id: string; seq: number; message: string }>`SELECT id, seq, message
                    FROM thread_messages WHERE thread_id = ${threadId} AND role = 'user'
                    ORDER BY seq DESC LIMIT ${take}`
                : sql<{ id: string; seq: number; message: string }>`SELECT id, seq, message
                    FROM thread_messages WHERE thread_id = ${threadId} AND role = 'user' AND seq < ${after}
                    ORDER BY seq DESC LIMIT ${take}`
              : after === undefined
                ? sql<{ id: string; seq: number; message: string }>`SELECT id, seq, message
                    FROM thread_messages WHERE thread_id = ${threadId} AND role = 'user'
                    ORDER BY seq LIMIT ${take}`
                : sql<{ id: string; seq: number; message: string }>`SELECT id, seq, message
                    FROM thread_messages WHERE thread_id = ${threadId} AND role = 'user' AND seq > ${after}
                    ORDER BY seq LIMIT ${take}`;
          return run(
            rows.pipe(
              Effect.flatMap((page) =>
                readableRows(
                  unreadable,
                  "messages",
                  page,
                  (r) => `${threadId}/${r.id}`,
                  (r) =>
                    mapDecoded(decodeStored(UIMessageSchema, r.message), (message): SeqMessage => ({
                      seq: Number(r.seq),
                      message,
                    })),
                ).pipe(
                  Effect.map((messages): UserMessagesRead => ({
                    messages,
                    next: page.length < take ? undefined : Number(page.at(-1)!.seq),
                  })),
                ),
              ),
            ),
          );
        },
        messagesWith,
        messagesWithParts: (threadId, types) =>
          types.length === 0
            ? Effect.succeed([])
            : run(
                sql<{ id: string; message: string }>`SELECT id, message FROM thread_messages
                  WHERE rowid IN (SELECT message_rowid FROM message_parts
                    WHERE thread_id = ${threadId} AND ${sql.or(
                      [...new Set(types)].map((type) => sql`type = ${type}`),
                    )})
                  ORDER BY seq`.pipe(
                  Effect.flatMap((rows) => messageRows("messages", threadId, rows)),
                  Effect.map((messages) =>
                    messages.filter((message) =>
                      message.parts.some((part) => types.includes(part.type)),
                    ),
                  ),
                ),
              ),
        firstMessages: (threadId, count) =>
          run(
            sql<{ id: string; message: string }>`SELECT id, message FROM thread_messages
              WHERE thread_id = ${threadId} ORDER BY seq
              LIMIT ${Math.max(0, Math.floor(Math.min(count, Number.MAX_SAFE_INTEGER)))}`.pipe(
              Effect.flatMap((rows) => messageRows("messages", threadId, rows)),
            ),
          ),
        lastMessages: (threadId, count) =>
          run(
            sql<{ id: string; message: string }>`SELECT id, message FROM (
                SELECT seq, id, message FROM thread_messages WHERE thread_id = ${threadId}
                ORDER BY seq DESC LIMIT ${Math.max(0, Math.floor(count))}
              ) ORDER BY seq`.pipe(
              Effect.flatMap((rows) => messageRows("messages", threadId, rows)),
            ),
          ),
        turnMessages: (threadId, turnId) =>
          run(
            sql<{ id: string; message: string }>`SELECT id, message FROM thread_messages
              WHERE turn_id = ${turnId} AND thread_id = ${threadId} ORDER BY seq`.pipe(
              Effect.flatMap((rows) => messageRows("messages", threadId, rows)),
            ),
          ),
        messageCount: (threadId) =>
          run(
            sql<{ count: number }>`SELECT count(*) AS count FROM messages
              WHERE thread_id = ${threadId}`.pipe(Effect.map(([row]) => Number(row?.count ?? 0))),
          ),
        hasMessages: (threadId, role) =>
          run(
            (role === undefined
              ? sql<{ found: number }>`SELECT EXISTS (SELECT 1 FROM messages
                  WHERE thread_id = ${threadId}) AS found`
              : sql<{ found: number }>`SELECT EXISTS (SELECT 1 FROM messages
                  WHERE thread_id = ${threadId} AND role = ${role}) AS found`
            ).pipe(Effect.map(([row]) => Number(row?.found) === 1)),
          ),
        messageTextsAfter: (threadId, after, limit) =>
          run(
            messageTextsAfter(threadId, after, limit).pipe(
              reads,
              Effect.provideService(SqlClient.SqlClient, sql),
            ),
          ),
        messageMarks: (threadId, closed = false) =>
          run(
            (closed
              ? sql<{ seq: number; id: string; rev: number; at: unknown; open: number }>`
                  SELECT m.seq, m.id, 0 AS rev,
                    COALESCE(CASE WHEN json_valid(m.message)
                      THEN json_extract(m.message, '$.metadata.createdAt') END,
                      t.ended_at, t.started_at) AS at,
                    0 AS open
                  FROM closed_messages m LEFT JOIN closed_turns t ON t.id = m.turn_id
                  WHERE m.thread_id = ${threadId} ORDER BY m.seq`
              : sql<{ seq: number; id: string; rev: number; at: unknown; open: number }>`
                  SELECT m.seq, m.id, m.rev,
                    COALESCE(CASE WHEN json_valid(m.message)
                      THEN json_extract(m.message, '$.metadata.createdAt') END,
                      t.ended_at, t.started_at) AS at,
                    (t.id IS NOT NULL AND t.ended_at IS NULL) AS open
                  FROM thread_messages m LEFT JOIN turns t ON t.id = m.turn_id
                  WHERE m.thread_id = ${threadId} ORDER BY m.seq`
            ).pipe(
              Effect.map((rows) =>
                rows.map((r): MessageMark => ({
                  seq: Number(r.seq),
                  id: r.id,
                  rev: Number(r.rev),
                  at: typeof r.at === "number" ? r.at : undefined,
                  open: Number(r.open) === 1,
                })),
              ),
            ),
          ),
        listMessagesFrom: (threadId, fromSeq, closed = false) =>
          run(
            (closed
              ? sql<{ id: string; seq: number; message: string }>`SELECT id, seq, message
                  FROM closed_messages WHERE thread_id = ${threadId} AND seq >= ${fromSeq}
                  ORDER BY seq`
              : sql<{ id: string; seq: number; message: string }>`SELECT id, seq, message
                  FROM thread_messages WHERE thread_id = ${threadId} AND seq >= ${fromSeq}
                  ORDER BY seq`
            ).pipe(
              Effect.flatMap((rows) =>
                readableRows(
                  unreadable,
                  closed ? "closed_messages" : "messages",
                  rows,
                  (r) => `${threadId}/${r.id}`,
                  (r) =>
                    mapDecoded(decodeStored(UIMessageSchema, r.message), (message): SeqMessage => ({
                      seq: Number(r.seq),
                      message,
                    })),
                ),
              ),
            ),
          ),
        storedMessages: (threadId, select) =>
          run(
            ("messageId" in select
              ? sql<StoredMessageRow>`SELECT id, seq, rev, role, turn_id, message FROM thread_messages
                  WHERE thread_id = ${threadId} AND id = ${select.messageId}`
              : sql<StoredMessageRow>`SELECT id, seq, rev, role, turn_id, message FROM thread_messages
                  WHERE thread_id = ${threadId} AND seq > ${select.afterSeq}
                    ${select.leastBytes === undefined ? sql`` : sql`AND octet_length(message) >= ${select.leastBytes}`}
                  ORDER BY seq LIMIT ${select.limit}`
            ).pipe(
              Effect.flatMap((rows) =>
                readableRows(
                  unreadable,
                  "messages",
                  rows,
                  (r) => `${threadId}/${r.id}`,
                  (r) =>
                    mapDecoded(
                      decodeStored(UIMessageSchema, r.message),
                      (message): StoredMessage => ({
                        seq: Number(r.seq),
                        rev: Number(r.rev),
                        role: r.role,
                        ...(r.turn_id === null ? {} : { turnId: r.turn_id }),
                        message,
                      }),
                    ),
                ),
              ),
            ),
          ),
        listClosedMessages: (threadId) =>
          run(
            sql<{ id: string; message: string }>`SELECT id, message FROM closed_messages
              WHERE thread_id = ${threadId} ORDER BY seq`.pipe(
              Effect.flatMap((rows) => messageRows("closed_messages", threadId, rows)),
            ),
          ),
        upsertMessage,
        openMessage: (threadId, message, turnId) =>
          tx(writeMessage(threadId, message, turnId, true)),
        appendToMessage: (threadId, messageId, delta) =>
          run(progress.append(threadId, messageId, delta)),
        settleMessage: (threadId, messageId, delta) =>
          tx(
            Effect.gen(function* () {
              if (!(yield* progress.append(threadId, messageId, delta))) return undefined;
              const rev = yield* takeRev(threadId);
              yield* progress.settle(threadId, messageId, rev);
              return rev;
            }),
          ),
        stampMessage: (threadId, messageId, entries) =>
          tx(
            Effect.gen(function* () {
              const rev = yield* takeRev(threadId);
              const rows = yield* progress.stamp(threadId, messageId, rev, entries);
              const [message] = yield* messageRows("messages", threadId, rows);
              return message === undefined ? undefined : { message, rev };
            }),
          ),
        refreshSearch: (threadId, messageId) =>
          run(
            progress.refresh(threadId, messageId).pipe(
              Effect.as(true),
              Effect.catch((error) =>
                isLockWait(error) ? Effect.succeed(false) : Effect.fail(error),
              ),
            ),
          ),
        feedRevision: (threadId) =>
          run(
            sql<{ feed_rev: number; feed_reset_rev: number }>`SELECT feed_rev, feed_reset_rev
              FROM threads WHERE id = ${threadId}`.pipe(
              Effect.map(([row]) =>
                row === undefined
                  ? undefined
                  : { rev: Number(row.feed_rev), resetRev: Number(row.feed_reset_rev) },
              ),
            ),
          ),
        messagesSince: (threadId, afterRev, limit, fromId) =>
          tx(
            Effect.gen(function* () {
              let from = 0;
              if (fromId !== undefined) {
                const [row] = yield* sql<{ seq: number }>`SELECT seq FROM messages
                  WHERE thread_id = ${threadId} AND id = ${fromId}`;
                if (row === undefined) return undefined;
                from = Number(row.seq);
              }
              const [count] = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM messages
                WHERE thread_id = ${threadId} AND rev > ${afterRev} AND seq >= ${from}`;
              if (Number(count?.n ?? 0) > limit) return undefined;
              const rows = yield* sql<{ id: string; message: string }>`SELECT id, message
                FROM thread_messages WHERE rowid IN (
                  SELECT rowid FROM messages INDEXED BY messages_thread_rev
                  WHERE thread_id = ${threadId} AND rev > ${afterRev} AND seq >= ${from})
                ORDER BY seq`;
              return yield* messageRows("messages", threadId, rows);
            }),
          ),
        recentMessages: (threadId, turns, beforeId) =>
          tx(
            Effect.gen(function* () {
              let end = Number.MAX_SAFE_INTEGER;
              if (beforeId !== undefined) {
                const [row] = yield* sql<{ seq: number }>`SELECT seq FROM messages
                  WHERE thread_id = ${threadId} AND id = ${beforeId}`;
                if (row === undefined) return { messages: [], earlier: false };
                end = Number(row.seq);
              }
              const [first] = yield* sql<{ seq: number }>`SELECT seq FROM messages
                WHERE thread_id = ${threadId} AND role = 'user' AND seq < ${end}
                ORDER BY seq DESC LIMIT 1 OFFSET ${turns - 1}`;
              const start = first === undefined ? Number.MIN_SAFE_INTEGER : Number(first.seq);
              const rows = yield* sql<{ id: string; message: string }>`SELECT id, message
                FROM thread_messages WHERE thread_id = ${threadId} AND seq >= ${start} AND seq < ${end}
                ORDER BY seq`;
              const [older] =
                first === undefined
                  ? []
                  : yield* sql<{ one: number }>`SELECT 1 AS one FROM messages
                      WHERE thread_id = ${threadId} AND seq < ${start} LIMIT 1`;
              return {
                messages: yield* messageRows("messages", threadId, rows),
                earlier: older !== undefined,
              };
            }),
          ),
        insertBranch: (thread, { from, messages, queued }) =>
          placed.settling(
            thread.id,
            tx(
              Effect.gen(function* () {
                const stored = yield* insertRow(thread);
                const rev = yield* takeRev(thread.id, true);
                yield* wordRows.add(thread.id, { threads: [from] });
                yield* writeCopies(thread.id, messages, rev);
                yield* writeQueue(thread.id, queued);
                return stored;
              }),
            ),
          ),
        copyMessages: (from, to, upToMessageId) =>
          tx(
            Effect.gen(function* () {
              const [target] = yield* sql<{ seq: number }>`SELECT seq FROM messages
                WHERE thread_id = ${from} AND id = ${upToMessageId}`;
              if (target === undefined) return [];
              const rows = yield* sql<{ id: string; message: string }>`SELECT id, message
                FROM thread_messages WHERE thread_id = ${from} AND seq <= ${target.seq} ORDER BY seq`;
              const copies = (yield* messageRows("messages", from, rows)).map(
                (message): GramUIMessage => ({ ...message, id: randomUUID() }),
              );
              const rev = yield* takeRev(to, true);
              yield* wordRows.add(to, { threads: [from] });
              yield* writeCopies(to, copies, rev);
              return copies;
            }),
          ),

        startTurn: (threadId, turnId, startedAt) =>
          run(
            sql`INSERT INTO turns (id, thread_id, started_at, words_kept)
              VALUES (${turnId}, ${threadId}, ${startedAt}, ${Kept.BESIDES_KEPT})`,
          ),
        ...Words.makeWordsSourceStore(sql, sourceRows, wordRows),
        textWriters: (state, keys) => run(textRows.writers(state, keys)),
        textsWithWriters: (state) => run(textRows.textsWithWriters(state)),
        endTurn: (turnId, { endedAt, reason, usage }) =>
          run(
            sql`UPDATE turns SET ended_at = ${endedAt}, reason = ${reason},
                usage = ${usage === undefined ? null : toJson(UsageSummary, usage)},
                cost_usd = ${usage?.costUsd ?? null}
              WHERE id = ${turnId} AND ended_at IS NULL`,
          ),
        exportHistory: (threadId) =>
          tx(
            Effect.gen(function* () {
              const storedMessages = yield* sql<{
                id: string;
                turn_id: string | null;
                message: string;
              }>`SELECT id, turn_id, message FROM thread_messages WHERE thread_id = ${threadId}
                ORDER BY seq`;
              const messages = (yield* readableRows(
                unreadable,
                "messages",
                storedMessages,
                (r) => `${threadId}/${r.id}`,
                (r) =>
                  mapDecoded(decodeStored(UIMessageSchema, r.message), (message) => ({
                    message,
                    ...(r.turn_id === null ? {} : { turnId: TurnId.make(r.turn_id) }),
                  })),
              )) satisfies MovedHistory["messages"];
              const turnRows = yield* sql<{
                id: string;
                started_at: number;
                ended_at: number | null;
                reason: string | null;
                usage: string | null;
              }>`SELECT id, started_at, ended_at, reason, usage FROM turns
                WHERE thread_id = ${threadId} ORDER BY started_at, rowid`;
              const turns = turnRows.map((r): MovedTurn => {
                const reason =
                  r.reason === null
                    ? undefined
                    : Schema.decodeUnknownOption(TurnEndReason)(r.reason);
                const usage = r.usage === null ? undefined : decodeStored(UsageSummary, r.usage);
                return {
                  id: TurnId.make(r.id),
                  startedAt: Number(r.started_at),
                  ...(r.ended_at === null ? {} : { endedAt: Number(r.ended_at) }),
                  ...(reason === undefined || Option.isNone(reason)
                    ? {}
                    : { reason: reason.value }),
                  ...(usage?.ok === true ? { usage: usage.value } : {}),
                };
              });
              return { messages, turns };
            }),
          ),
        closeOpenTurns: (endedAt, except) =>
          run(
            sql<{
              id: string;
              thread_id: string;
              started_at: number;
              ended_at: number;
            }>`UPDATE turns
              SET ended_at = MAX(started_at, ${endedAt}), reason = 'interrupted'
              WHERE ended_at IS NULL
                AND thread_id NOT IN (SELECT value FROM json_each(${JSON.stringify([...(except ?? [])])}))
              RETURNING id, thread_id, started_at, ended_at`.pipe(
              Effect.map((rows) =>
                rows.map((r): TurnRecord => ({
                  id: TurnId.make(r.id),
                  threadId: ThreadId.make(r.thread_id),
                  startedAt: Number(r.started_at),
                  endedAt: Number(r.ended_at),
                  reason: "interrupted",
                })),
              ),
            ),
          ),
        ledgerReads: (ids) => run(readLedger(sql, unreadable, ids)),
        lastTurnUsage: (threadId) =>
          run(
            sql<{ id: string; usage: string }>`SELECT id, usage FROM turns
              WHERE thread_id = ${threadId} AND ended_at IS NOT NULL AND usage IS NOT NULL
              ORDER BY ended_at DESC, rowid DESC LIMIT 1`.pipe(
              Effect.flatMap((rows) => {
                const row = rows[0];
                if (row === undefined) return Effect.succeed(undefined);
                return readableRow(
                  unreadable,
                  "turns.usage",
                  row.id,
                  decodeStored(UsageSummary, row.usage),
                );
              }),
            ),
          ),
        lastTurn: (threadId) =>
          run(
            sql<TurnRow>`SELECT id, thread_id, started_at, ended_at, reason FROM turns
              WHERE thread_id = ${threadId} ORDER BY rowid DESC LIMIT 1`.pipe(
              Effect.map((rows) => {
                const r = rows[0];
                if (r === undefined) return undefined;
                return turnRecord(r);
              }),
            ),
          ),
        listTurns: (threadId) =>
          run(
            sql<TurnRow>`SELECT id, thread_id, started_at, ended_at, reason FROM turns
              WHERE thread_id = ${threadId} ORDER BY started_at, rowid`.pipe(
              Effect.map((rows) =>
                rows.map((r): TurnRecord => ({
                  id: TurnId.make(r.id),
                  threadId: ThreadId.make(r.thread_id),
                  startedAt: Number(r.started_at),
                  endedAt: r.ended_at === null ? undefined : Number(r.ended_at),
                  reason: turnEndReasonOf(r.reason),
                })),
              ),
            ),
          ),

        putRequest: (threadId, request, createdAt) =>
          run(
            sql`INSERT INTO pending_requests (thread_id, id, created_at, request)
              VALUES (${threadId}, ${request.id}, ${createdAt}, ${toJson(PendingRequest, request)})
              ON CONFLICT (thread_id, id) DO UPDATE SET request = excluded.request`,
          ),
        removeRequest: (threadId, requestId) =>
          tx(
            Effect.gen(function* () {
              const rows = yield* sql<{ id: string }>`SELECT id FROM pending_requests
                WHERE thread_id = ${threadId} AND id = ${requestId}`;
              if (rows.length === 0) return false;
              yield* sql`DELETE FROM pending_requests WHERE thread_id = ${threadId} AND id = ${requestId}`;
              return true;
            }),
          ),
        listRequests: (threadId) =>
          run(
            sql<RequestRow>`SELECT thread_id, id, request FROM pending_requests
              WHERE thread_id = ${threadId} ORDER BY created_at, rowid`.pipe(
              Effect.flatMap(requestsOf),
              Effect.map((rows) => rows.map(({ request }) => request)),
            ),
          ),
        requestsRaisedAt: (threadId) =>
          run(
            sql<{ id: string; created_at: number }>`SELECT id, created_at FROM pending_requests
              WHERE thread_id = ${threadId}`.pipe(
              Effect.map(
                (rows) => new Map(rows.map((r) => [RequestId.make(r.id), Number(r.created_at)])),
              ),
            ),
          ),
        listThreadWakes: run(
          sql<WakeRow>`SELECT id, thread_id, at, set_at, note, pr FROM thread_wakes
            ORDER BY at, rowid`.pipe(Effect.flatMap((rows) => wakeRows(rows))),
        ),
        addThreadWake: (wake, max) =>
          tx(
            Effect.gen(function* () {
              const [row] = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM thread_wakes
                WHERE thread_id = ${wake.threadId}`;
              if (Number(row?.n ?? 0) >= max) return false;
              const pr = threadWakePrJson(wake);
              yield* sql`INSERT INTO thread_wakes (id, thread_id, at, set_at, note, pr)
                VALUES (${wake.id}, ${wake.threadId}, ${wake.at}, ${wake.setAt}, ${wake.note}, ${pr})`;
              return true;
            }),
          ),
        updateThreadWakePr: (id, change) =>
          tx(
            Effect.gen(function* () {
              const [row] = yield* sql<WakeRow>`SELECT id, thread_id, at, set_at, note, pr
                FROM thread_wakes WHERE id = ${id}`;
              if (row === undefined) return;
              const [wake] = yield* wakeRows([row]);
              if (wake?.onPr === undefined) return;
              const seen = change.seen ?? wake.seen;
              const fired = wake.fired ?? change.fired;
              const pr = threadWakePrJson({
                ...wake,
                ...(seen === undefined ? {} : { seen }),
                ...(fired === undefined ? {} : { fired }),
              });
              yield* sql`UPDATE thread_wakes SET pr = ${pr} WHERE id = ${id}`;
            }),
          ),
        updateThreadWakeCondition: (id, change) =>
          tx(
            Effect.gen(function* () {
              const [row] = yield* sql<WakeRow>`SELECT id, thread_id, at, set_at, note, pr
                FROM thread_wakes WHERE id = ${id}`;
              if (row === undefined) return false;
              const [wake] = yield* wakeRows([row]);
              const state = wake?.conditionState;
              if (wake === undefined || state === undefined || state.fired !== undefined)
                return false;
              const pr = threadWakePrJson({
                ...wake,
                conditionState: {
                  ...state,
                  ...(change.seen === undefined ? {} : { seen: change.seen }),
                  ...(change.fired === undefined ? {} : { fired: change.fired }),
                },
              });
              yield* sql`UPDATE thread_wakes SET pr = ${pr} WHERE id = ${id}`;
              return true;
            }),
          ),
        removeThreadWakes: (threadId, id) =>
          tx(
            Effect.gen(function* () {
              const rows =
                id === undefined
                  ? yield* sql<WakeRow>`SELECT id, thread_id, at, set_at, note, pr FROM thread_wakes
                      WHERE thread_id = ${threadId}`
                  : yield* sql<WakeRow>`SELECT id, thread_id, at, set_at, note, pr FROM thread_wakes
                      WHERE thread_id = ${threadId} AND id = ${id}`;
              for (const row of rows) yield* sql`DELETE FROM thread_wakes WHERE id = ${row.id}`;
              return yield* wakeRows(rows);
            }),
          ),
        getPlan: (threadId) => run(readPlan(threadId).pipe(Effect.map(({ record }) => record))),
        updatePlan: (threadId, f) =>
          tx(
            Effect.gen(function* () {
              const { record: current, unreadPlan, unreadTurnPlan } = yield* readPlan(threadId);
              const next = f(current);
              if (next === current) return current;
              const plan =
                next.plan === undefined ? (unreadPlan ?? null) : toJson(ThreadPlan, next.plan);
              const turnPlan =
                next.turnPlan === undefined
                  ? (unreadTurnPlan ?? null)
                  : toJson(TurnPlanJson, next.turnPlan);
              if (plan === null && turnPlan === null) {
                yield* sql`DELETE FROM thread_plans WHERE thread_id = ${threadId}`;
                return next;
              }
              yield* sql`INSERT INTO thread_plans (thread_id, plan, turn_plan, rev)
                VALUES (${threadId}, ${plan}, ${turnPlan}, 1)
                ON CONFLICT (thread_id) DO UPDATE
                SET plan = excluded.plan, turn_plan = excluded.turn_plan, rev = rev + 1`;
              return next;
            }),
          ),
        putTask: (threadId, messageId, task) =>
          run(
            sql`INSERT INTO tasks (thread_id, id, message_id, data)
              VALUES (${threadId}, ${task.id}, ${messageId}, ${toJson(TaskChipDataSchema, task)})
              ON CONFLICT (thread_id, id) DO UPDATE SET data = excluded.data`,
          ),
        getTask: (threadId, taskId) =>
          run(
            sql<{ message_id: string; data: string }>`SELECT message_id, data FROM tasks
              WHERE thread_id = ${threadId} AND id = ${taskId}`.pipe(
              Effect.flatMap((rows) =>
                rows[0] === undefined
                  ? Effect.succeed(undefined)
                  : readableRow(
                      unreadable,
                      "tasks",
                      `${threadId}/${taskId}`,
                      mapDecoded(
                        decodeStored(TaskChipDataSchema, rows[0].data),
                        (task): TaskRecord => ({ messageId: rows[0]!.message_id, task }),
                      ),
                    ),
              ),
              Effect.flatMap((record) =>
                record === undefined
                  ? Effect.fail(new NotFound({ entity: "task", id: taskId }))
                  : Effect.succeed(record),
              ),
            ),
          ),

        ...waitRows,

        getSettings: run(readSettings),
        putSettings: (settings) => tx(writeSettings(settings)),
        getSettingsFor: (person) => run(readSettingsFor(person)),
        putPersonSettings: (person, patch) =>
          tx(
            Effect.gen(function* () {
              const encoded = Schema.encodeSync(SettingsPatch)(
                splitSettingsPatch(patch, true).personal,
              );
              for (const path of [...PERSONAL_SETTINGS, ...VIEW_SETTINGS]) {
                const section = fieldsOf(encoded).get(path[0]);
                if (!Predicate.isObject(section) || !(path[1] in section)) continue;
                const value = section[path[1]];
                const key = personalSettingKey(path);
                const clears = value === null && PERSONAL_SETTINGS.includes(path);
                if (clears || value === undefined) {
                  yield* sql`DELETE FROM person_settings WHERE person = ${person} AND key = ${key}`;
                } else {
                  yield* sql`INSERT INTO person_settings (person, key, value)
                    VALUES (${person}, ${key}, ${JSON.stringify(value)})
                    ON CONFLICT (person, key) DO UPDATE SET value = excluded.value`;
                }
              }
              return yield* readSettingsFor(person);
            }),
          ),
        getPersonKeybindings: (person) =>
          run(
            Effect.gen(function* () {
              const rows = yield* sql<{ value: string }>`SELECT value FROM person_settings
                WHERE person = ${person} AND key = ${KEYBINDINGS_KEY}`;
              const stored = rows[0]?.value;
              if (stored === undefined) return undefined;
              return yield* readableRow(
                unreadable,
                "person_settings",
                KEYBINDINGS_KEY,
                decodeStored(KeybindingOverrides, stored),
              );
            }),
          ),
        putPersonKeybindings: (person, bindings) =>
          run(
            sql`INSERT INTO person_settings (person, key, value)
              VALUES (${person}, ${KEYBINDINGS_KEY}, ${JSON.stringify(bindings)})
              ON CONFLICT (person, key) DO UPDATE SET value = excluded.value`.pipe(Effect.asVoid),
          ),
        getSuppliedSettings: run(readSupplied),
        putSuppliedSettings: (patch) =>
          tx(
            Effect.gen(function* () {
              if (patch === undefined) {
                yield* sql`DELETE FROM settings WHERE key = ${SUPPLIED_KEY}`;
              } else {
                const json = JSON.stringify(Schema.encodeSync(SettingsPatch)(patch));
                yield* sql`INSERT INTO settings (key, value) VALUES (${SUPPLIED_KEY}, ${json})
                  ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
              }
              supplied = { patch };
              const stored = yield* readStoredSettings;
              yield* writeSettings(stored, patch === undefined ? [] : settingsPatchPaths(patch));
              return yield* readSettings;
            }),
          ).pipe(
            Effect.onExit((exit) =>
              Effect.sync(() => {
                if (exit._tag === "Failure") supplied = undefined;
              }),
            ),
          ),
        getSeenConnectors: run(readSeenConnectors),
        updateSeenConnectors: (f) =>
          tx(
            Effect.gen(function* () {
              const next = f(yield* readSeenConnectors);
              if (next === undefined) return;
              const json = JSON.stringify(Schema.encodeSync(Schema.Array(SeenConnector))(next));
              yield* sql`INSERT INTO settings (key, value) VALUES (${SEEN_CONNECTORS_KEY}, ${json})
                ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
            }),
          ),

        listWorkspaces: run(
          sql<{
            id: string;
            data: string;
          }>`SELECT id, data FROM workspaces ORDER BY created_at, rowid`.pipe(
            Effect.flatMap((rows) =>
              readableRows(
                unreadable,
                "workspaces",
                rows,
                (r) => r.id,
                (r) => decodeStored(WorkspaceState, r.data),
              ),
            ),
          ),
        ),
        getWorkspace: (id) => run(readWorkspace(id)),
        putWorkspace: (state) => tx(writeWorkspace(state)),
        updateWorkspace: (id, f) =>
          tx(
            Effect.gen(function* () {
              const next = f(yield* readWorkspace(id));
              if (next.workspace.id !== id) {
                return yield* Effect.die(new Error(`workspace ${id} cannot change its id`));
              }
              yield* writeWorkspace(next);
              return next;
            }),
          ),
        removeWorkspace: (id) =>
          tx(
            Effect.gen(function* () {
              const state = yield* readWorkspace(id);
              const [holder] = yield* sql<{ id: string }>`SELECT id FROM threads WHERE id IN (
                SELECT orchestrator_thread_id FROM workspaces WHERE id = ${id})`;
              if (holder !== undefined) {
                return yield* new InvalidState({
                  message: `Close the orchestrator of ${state.workspace.name} before removing the workspace.`,
                  threadId: ThreadId.make(holder.id),
                });
              }
              const [dreaming] = yield* sql<{ id: string }>`SELECT id FROM threads WHERE id IN (
                SELECT thread_id FROM dreams WHERE workspace_id = ${id})`;
              if (dreaming !== undefined) {
                return yield* new InvalidState({
                  message: `A memory update thread of ${state.workspace.name} is still open. Try removing it again.`,
                  threadId: ThreadId.make(dreaming.id),
                });
              }
              for (const table of [
                "worker_reports",
                "orchestration_outbox",
                "orchestration_events",
                "feature_cards",
                "dreams",
                "automatic_dream",
                "dream_watermarks",
                "dream_cursors",
                "shared_log",
                "shared_reads",
              ]) {
                yield* sql`DELETE FROM ${sql(table)} WHERE workspace_id = ${id}`;
              }
              yield* textRows.forget(id);
              yield* sql`DELETE FROM workspaces WHERE id = ${id}`;
            }),
          ),
        movedConflict: (workspaceId, threadId, turnIds) =>
          tx(movedConflictOf(workspaceId, threadId, turnIds)),
        stageMovedWorkspace: (moved) =>
          run(
            sql
              .withTransaction(
                Effect.gen(function* () {
                  const id = moved.state.workspace.id;
                  const conflict = yield* movedConflictOf(
                    id,
                    moved.orchestrator?.thread.id,
                    moved.orchestrator?.turns.map((turn) => turn.id) ?? [],
                  );
                  if (conflict !== undefined) return yield* alreadyHere(conflict);
                  yield* writeWorkspace(moved.state).pipe(Words.byNobodyKnown);
                  for (const card of moved.featureCards) {
                    yield* sql`INSERT INTO feature_cards
                        (workspace_id, feature, version, created_at, data)
                      VALUES (${id}, ${card.feature}, ${card.version}, ${card.createdAt},
                        ${toJson(FeatureCard, { ...card, workspaceId: id })})`;
                  }
                  for (const event of moved.events) {
                    yield* sql`INSERT INTO orchestration_events (workspace_id, at, kind, data)
                      VALUES (${id}, ${event.at}, ${event.kind},
                        ${JSON.stringify(event.data ?? null)})`;
                  }
                  yield* sql`INSERT INTO orchestration_outbox (workspace_id, data)
                    VALUES (${id}, ${moved.outbox})`;
                  const orchestrator = moved.orchestrator;
                  if (orchestrator === undefined) return;
                  yield* writeMovedClosed(orchestrator);
                }),
              )
              .pipe(
                Effect.catch((e) =>
                  e instanceof SqlError
                    ? Effect.fail(
                        new InvalidState({
                          message:
                            "The workspace couldn't be stored here, and nothing of it was kept. Part of it may already be on this server.",
                        }),
                      )
                    : Effect.fail(e),
                ),
              ),
          ),
        movedThreadConflict: (threadId, turnIds) =>
          tx(movedThreadConflictOf(threadId, turnIds, "This thread")),
        stageMovedThread: (moved) =>
          run(
            sql
              .withTransaction(
                Effect.gen(function* () {
                  const conflict = yield* movedThreadConflictOf(
                    moved.thread.id,
                    moved.turns.map((turn) => turn.id),
                    "This thread",
                  );
                  if (conflict !== undefined) return yield* alreadyHere(conflict);
                  yield* writeMovedClosed(moved);
                }),
              )
              .pipe(
                Effect.catch((e) =>
                  e instanceof SqlError
                    ? Effect.fail(
                        new InvalidState({
                          message:
                            "The thread couldn't be stored here, and nothing of it was kept. Part of it may already be on this server.",
                        }),
                      )
                    : Effect.fail(e),
                ),
              ),
          ),
        returnMovedThread: (moved) =>
          run(
            sql
              .withTransaction(
                Effect.gen(function* () {
                  const threadId = moved.thread.id;
                  const [open] = yield* sql<{ id: string }>`SELECT id FROM threads
                    WHERE id = ${threadId}`;
                  if (open !== undefined) return yield* alreadyHere("This thread is open here.");
                  const [kept] = yield* sql<{ data: string }>`SELECT data FROM closed_threads
                    WHERE thread_id = ${threadId}`;
                  const copy = kept === undefined ? undefined : decodeStored(Thread, kept.data);
                  if (copy === undefined || !copy.ok || copy.value.transferredTo === undefined)
                    return yield* alreadyHere(
                      "This thread's copy here isn't there to come back to.",
                    );
                  for (const turn of moved.turns) {
                    const [other] = yield* sql<{ thread_id: string }>`SELECT thread_id FROM turns
                      WHERE id = ${turn.id} AND thread_id != ${threadId}
                      UNION ALL SELECT thread_id FROM closed_turns
                      WHERE id = ${turn.id} AND thread_id != ${threadId} LIMIT 1`;
                    if (other !== undefined)
                      return yield* alreadyHere("A turn of this thread is already on this server.");
                  }
                  const before = yield* sql<{ id: string }>`SELECT id FROM closed_messages
                    WHERE thread_id = ${threadId}`;
                  const [last] = yield* sql<{ seq: number | null }>`SELECT MAX(seq) AS seq
                    FROM closed_messages WHERE thread_id = ${threadId}`;
                  const onCopy = new Set(before.map((row) => row.id));
                  const added = moved.messages.filter(({ message }) => !onCopy.has(message.id));
                  const from = last?.seq ?? 0;
                  for (const [index, { message, turnId }] of added.entries()) {
                    yield* sql`INSERT INTO closed_messages
                        (thread_id, id, seq, role, turn_id, message)
                      VALUES (${threadId}, ${message.id}, ${from + index + 1},
                        ${message.role}, ${turnId ?? null}, ${JSON.stringify(message)})`;
                  }
                  for (const turn of moved.turns) {
                    yield* sql`DELETE FROM closed_turns WHERE id = ${turn.id}`;
                    yield* sql`INSERT INTO closed_turns
                        (id, thread_id, started_at, ended_at, reason, usage, cost_usd)
                      VALUES (${turn.id}, ${threadId}, ${turn.startedAt}, ${turn.endedAt ?? null},
                        ${turn.reason ?? null},
                        ${turn.usage === undefined ? null : toJson(UsageSummary, turn.usage)},
                        ${turn.usage?.costUsd ?? null})`;
                  }
                  yield* sql`DELETE FROM thread_plans WHERE thread_id = ${threadId}`;
                  const plan = moved.plan === undefined ? null : toJson(ThreadPlan, moved.plan);
                  const turnPlan =
                    moved.turnPlan === undefined ? null : toJson(TurnPlanJson, moved.turnPlan);
                  if (plan !== null || turnPlan !== null) {
                    yield* sql`INSERT INTO thread_plans (thread_id, plan, turn_plan, rev)
                      VALUES (${threadId}, ${plan}, ${turnPlan}, 1)`;
                  }
                  yield* sql`UPDATE closed_threads SET closed_at = ${moved.closedAt},
                      data = ${toJson(Thread, moved.thread)}
                    WHERE thread_id = ${threadId}`;
                }),
              )
              .pipe(
                Effect.catch((e) =>
                  e instanceof SqlError
                    ? Effect.fail(
                        new InvalidState({
                          message:
                            "The thread couldn't be stored here, and its copy here was kept as it was.",
                        }),
                      )
                    : Effect.fail(e),
                ),
              ),
          ),
        claimOrchestratorSlot: (workspaceId, threadId) =>
          run(
            sql<{ id: string }>`UPDATE workspaces SET orchestrator_thread_id = ${threadId},
                data = CASE WHEN json_valid(data)
                  THEN json_set(data, '$.workspace.orchestratorThreadId', ${threadId})
                  ELSE data END
              WHERE id = ${workspaceId}
                AND ${threadId} IN (SELECT id FROM threads)
                AND (orchestrator_thread_id IS NULL
                  OR orchestrator_thread_id = ${threadId}
                  OR orchestrator_thread_id NOT IN (SELECT id FROM threads))
              RETURNING id`.pipe(Effect.map((rows) => rows.length > 0)),
          ),
        releaseOrchestratorSlot: (threadId) =>
          run(
            sql`UPDATE workspaces SET orchestrator_thread_id = NULL,
                data = CASE WHEN json_valid(data)
                  THEN json_remove(data, '$.workspace.orchestratorThreadId') ELSE data END
              WHERE orchestrator_thread_id = ${threadId}`.pipe(Effect.asVoid),
          ),

        addWorkerReport: (workspaceId, report) =>
          run(
            sql<{ seq: number }>`INSERT INTO worker_reports (thread_id, workspace_id, at, data)
              VALUES (${report.threadId}, ${workspaceId}, ${report.at},
                ${toJson(WorkerReport, report)})
              RETURNING seq`.pipe(Effect.map((rows) => Number(rows[0]!.seq))),
          ),
        listWorkerReports: (workspaceId, afterSeq) =>
          run(
            sql<{ seq: number; data: string }>`SELECT seq, data FROM worker_reports
              WHERE workspace_id = ${workspaceId} AND seq > ${afterSeq ?? 0}
              ORDER BY seq`.pipe(
              Effect.flatMap((rows) =>
                readableRows(
                  unreadable,
                  "worker_reports",
                  rows,
                  (r) => String(r.seq),
                  (r) =>
                    mapDecoded(
                      decodeStored(WorkerReport, r.data),
                      (report): WorkerReportRecord => ({ seq: Number(r.seq), report }),
                    ),
                ),
              ),
            ),
          ),
        latestWorkerReports: (workspaceId, threadIds) =>
          run(
            sql<{ thread_id: string; data: string | null; stated: string | null }>`SELECT
                ids.value AS thread_id,
                (SELECT r.data FROM worker_reports r
                  WHERE r.workspace_id = ${workspaceId} AND r.thread_id = ids.value
                  ORDER BY r.seq DESC LIMIT 1) AS data,
                (SELECT json_extract(r.data, '$.interface') FROM worker_reports r
                  WHERE r.workspace_id = ${workspaceId} AND r.thread_id = ids.value
                    AND json_extract(r.data, '$.interface') IS NOT NULL
                  ORDER BY r.seq DESC LIMIT 1) AS stated
              FROM json_each(${JSON.stringify(threadIds)}) ids
              ORDER BY ids.key`.pipe(
              Effect.flatMap((rows) =>
                readableRows(
                  unreadable,
                  "worker_reports",
                  rows.flatMap((r) => (r.data === null ? [] : [{ ...r, data: r.data }])),
                  (r) => `latest of ${r.thread_id}`,
                  (r) =>
                    mapDecoded(
                      decodeStored(WorkerReport, r.data),
                      (report): LatestWorkerReport => ({
                        report,
                        ...(r.stated === null ? {} : { interface: r.stated }),
                      }),
                    ),
                ),
              ),
            ),
          ),
        latestWorkerReportSeq: (workspaceId) =>
          run(
            sql<{ seq: number | null }>`SELECT MAX(seq) AS seq FROM worker_reports
              WHERE workspace_id = ${workspaceId}`.pipe(
              Effect.map((rows) => Number(rows[0]?.seq ?? 0)),
            ),
          ),

        listOrchestrationEventsAfter: (workspaceId, afterSeq, kinds) =>
          run(eventsAfter(sql, workspaceId, afterSeq, kinds)),
        getDreamCursor: (id) => run(readDreamCursor(sql, id)),
        advanceDreamCursor: (id, cursor) => tx(advanceDreamCursor(sql, id, cursor)),
        withDreamFileCommit: (effect) => tx(Effect.uninterruptible(effect)),
        putDream: (dream) =>
          run(
            sql`INSERT INTO dreams (id, workspace_id, thread_id, created_at, data)
              VALUES (${dream.id}, ${dream.workspaceId}, ${dream.threadId ?? null},
                ${dream.createdAt}, ${toJson(Dream, dream)})
              ON CONFLICT (id) DO UPDATE SET
                thread_id = excluded.thread_id,
                data = excluded.data`.pipe(Effect.asVoid),
          ),
        getDream: (id) =>
          run(
            sql<{ data: string }>`SELECT data FROM dreams WHERE id = ${id}`.pipe(
              Effect.flatMap((rows) =>
                rows[0] === undefined
                  ? Effect.succeed(undefined)
                  : readableRow(unreadable, "dreams", id, decodeStored(Dream, rows[0].data)),
              ),
              Effect.flatMap((dream) =>
                dream === undefined
                  ? Effect.fail(
                      new NotFound({
                        entity: "dream",
                        id,
                        message: "That memory update no longer exists.",
                      }),
                    )
                  : Effect.succeed(dream),
              ),
            ),
          ),
        listDreams: (workspaceId) =>
          run(
            sql<{ id: string; data: string }>`SELECT id, data FROM dreams
              WHERE workspace_id = ${workspaceId} ORDER BY created_at DESC, rowid DESC`.pipe(
              Effect.flatMap((rows) =>
                readableRows(
                  unreadable,
                  "dreams",
                  rows,
                  (r) => r.id,
                  (r) => decodeStored(Dream, r.data),
                ),
              ),
            ),
          ),
        listRunningDreams: run(
          sql<{ id: string; data: string }>`SELECT id, data FROM dreams
            WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.status') = 'running'
              ELSE 1 END
            ORDER BY created_at, rowid`.pipe(
            Effect.flatMap((rows) =>
              readableRows(
                unreadable,
                "dreams",
                rows,
                (r) => r.id,
                (r) => decodeStored(Dream, r.data),
              ),
            ),
          ),
        ),
        removeDream: (id) => run(sql`DELETE FROM dreams WHERE id = ${id}`.pipe(Effect.asVoid)),

        listDreamWatermarks: (workspaceId, version) =>
          run(
            sql<{ thread_id: string; data: string }>`SELECT thread_id, data FROM dream_watermarks
              WHERE workspace_id = ${workspaceId} AND memory_version = ${version}
              ORDER BY thread_id`.pipe(
              Effect.flatMap((rows) =>
                readableRows(
                  unreadable,
                  "dream_watermarks",
                  rows,
                  (r) => `${workspaceId}/${version}/${r.thread_id}`,
                  (r) => decodeStored(DreamWatermark, r.data),
                ),
              ),
            ),
          ),
        putDreamWatermarks: (workspaceId, version, marks) =>
          tx(
            Effect.gen(function* () {
              yield* sql`DELETE FROM dream_watermarks
                WHERE workspace_id = ${workspaceId} AND memory_version = ${version}`;
              for (const mark of marks) {
                yield* sql`INSERT OR REPLACE INTO dream_watermarks
                  (workspace_id, memory_version, thread_id, data)
                  VALUES (${workspaceId}, ${version}, ${mark.threadId},
                    ${toJson(DreamWatermark, mark)})`;
              }
            }),
          ),
        forgetDreamThreads: (workspaceId, threadIds) =>
          tx(
            Effect.gen(function* () {
              for (const threadId of threadIds) {
                yield* sql`DELETE FROM dream_watermarks
                  WHERE workspace_id = ${workspaceId} AND thread_id = ${threadId}`;
              }
            }),
          ),
        pruneDreamWatermarks: (workspaceId, keep) =>
          tx(
            Effect.gen(function* () {
              const versions = yield* sql<{ memory_version: string }>`SELECT DISTINCT
                memory_version FROM dream_watermarks WHERE workspace_id = ${workspaceId}`;
              for (const { memory_version: version } of versions) {
                if (keep.includes(version)) continue;
                yield* sql`DELETE FROM dream_watermarks
                  WHERE workspace_id = ${workspaceId} AND memory_version = ${version}`;
              }
            }),
          ),

        getOutbox: (workspaceId) =>
          run(
            sql<{ data: string }>`SELECT data FROM orchestration_outbox
              WHERE workspace_id = ${workspaceId}`.pipe(Effect.map((rows) => rows[0]?.data)),
          ),
        putOutbox: (workspaceId, json) =>
          run(
            sql`INSERT INTO orchestration_outbox (workspace_id, data)
              VALUES (${workspaceId}, ${json})
              ON CONFLICT (workspace_id) DO UPDATE SET data = excluded.data`.pipe(Effect.asVoid),
          ),

        appendActorEvents: (entries) =>
          entries.length === 0
            ? Effect.succeed(0)
            : run(
                sql.withTransaction(
                  Effect.forEach(entries, (entry) =>
                    sql<{ seq: number }>`INSERT INTO actor_events
                        (at, actor_id, actor_name, actor_role, action, thread_id, workspace_id, data)
                        VALUES (${entry.at}, ${entry.actor.id}, ${entry.actor.name},
                          ${entry.actor.role}, ${entry.action}, ${entry.threadId ?? null},
                          ${entry.workspaceId ?? null}, ${JSON.stringify(entry.data)})
                        RETURNING seq`.pipe(Effect.map((rows) => Number(rows[0]!.seq))),
                  ).pipe(Effect.map((seqs) => seqs.at(-1) ?? 0)),
                ),
              ),
        listActorEvents: (options = {}) =>
          run(
            sql<{
              seq: number;
              at: number;
              actor_id: string;
              actor_name: string;
              actor_role: string;
              action: string;
              thread_id: string | null;
              workspace_id: string | null;
              data: string;
            }>`SELECT * FROM actor_events WHERE seq > ${options.afterSeq ?? 0}
              ORDER BY seq LIMIT ${Math.max(1, Math.min(options.limit ?? 200, 1_000))}`.pipe(
              Effect.map((rows) =>
                rows.map((r): ActorEventRecord => {
                  let data: Record<string, unknown> = {};
                  try {
                    const parsed: unknown = JSON.parse(r.data);
                    if (Predicate.isObject(parsed)) data = parsed;
                  } catch (_aRowWhoseDetailDoesntParseStillSaysWho) {}
                  return {
                    seq: Number(r.seq),
                    at: Number(r.at),
                    actor: { id: r.actor_id, name: r.actor_name, role: r.actor_role },
                    action: r.action,
                    ...(r.thread_id === null ? {} : { threadId: r.thread_id }),
                    ...(r.workspace_id === null ? {} : { workspaceId: r.workspace_id }),
                    data,
                  };
                }),
              ),
            ),
          ),

        personNames: (ids) =>
          run(
            Effect.forEach([...new Set(ids)].slice(0, PERSON_NAMES_MAX), (id) =>
              sql<{ actor_name: string }>`SELECT actor_name FROM actor_events
                  WHERE actor_id = ${id} ORDER BY seq DESC LIMIT 1`.pipe(
                Effect.map((rows) =>
                  rows[0] === undefined ? [] : [[id, rows[0].actor_name] as const],
                ),
              ),
            ).pipe(Effect.map((found) => new Map(found.flat()))),
          ),

        appendOrchestrationEvent: (workspaceId, entry) =>
          run(
            sql<{ seq: number }>`INSERT INTO orchestration_events (workspace_id, at, kind, data)
              VALUES (${workspaceId}, ${entry.at}, ${entry.kind},
                ${JSON.stringify(entry.data ?? null)})
              RETURNING seq`.pipe(Effect.map((rows) => Number(rows[0]!.seq))),
          ),
        listFeatureCards: (workspaceId) =>
          run(
            sql<{ data: string }>`SELECT data FROM feature_cards
              WHERE workspace_id = ${workspaceId}
              ORDER BY created_at, feature`.pipe(
              Effect.map((rows) =>
                rows.flatMap((row) => {
                  const decoded = decodeStored(FeatureCard, row.data);
                  return decoded.ok ? [decoded.value] : [];
                }),
              ),
            ),
          ),
        putFeatureCard: (card) =>
          run(
            sql`INSERT INTO feature_cards (workspace_id, feature, version, created_at, data)
              VALUES (${card.workspaceId}, ${card.feature}, ${card.version}, ${card.createdAt},
                ${toJson(FeatureCard, card)})
              ON CONFLICT (workspace_id, feature) DO UPDATE SET
                version = excluded.version, data = excluded.data`.pipe(Effect.asVoid),
          ),
        renameFeature: ({ workspaceId, holder, from, to, workspace, cards, outbox }) =>
          tx(
            Effect.gen(function* () {
              const state = yield* readWorkspace(workspaceId);
              const next = workspace(state);
              if (next.workspace.id !== workspaceId) {
                return yield* Effect.die(
                  new Error(`workspace ${workspaceId} cannot change its id`),
                );
              }
              yield* textRows.renaming(state, from, to, writeWorkspace(next));
              const rows =
                holder === undefined
                  ? []
                  : yield* sql<{ id: string }>`SELECT id FROM threads
                      WHERE json_extract(thread_json, '$.spawnedBy.threadId') = ${holder}
                        AND json_extract(thread_json, '$.spawnedBy.feature') = ${from}`;
              const renamed: Array<Thread> = [];
              for (const row of rows) {
                const thread = yield* readThread(ThreadId.make(row.id)).pipe(
                  Effect.catchTag("ThreadNotFound", () => Effect.succeed(undefined)),
                );
                if (thread?.spawnedBy?.feature !== from) continue;
                const after: Thread = {
                  ...thread,
                  spawnedBy: { ...thread.spawnedBy, feature: to },
                };
                renamed.push(yield* writeThread(after));
              }
              for (const card of cards) {
                yield* sql`INSERT INTO feature_cards (workspace_id, feature, version, created_at, data)
                  VALUES (${card.workspaceId}, ${card.feature}, ${card.version}, ${card.createdAt},
                    ${toJson(FeatureCard, card)})
                  ON CONFLICT (workspace_id, feature) DO UPDATE SET
                    version = excluded.version, data = excluded.data`;
              }
              if (outbox !== undefined) {
                yield* sql`INSERT INTO orchestration_outbox (workspace_id, data)
                  VALUES (${workspaceId}, ${outbox})
                  ON CONFLICT (workspace_id) DO UPDATE SET data = excluded.data`;
              }
              return renamed;
            }),
          ),
        putFeatureCardSummary: (workspaceId, feature, summary) =>
          run(
            sql<{ feature: string }>`UPDATE feature_cards
              SET data = json_set(data, '$.summary', json(${toJson(FeatureCardSummary, summary)}))
              WHERE workspace_id = ${workspaceId} AND feature = ${feature}
                AND version = ${summary.version}
              RETURNING feature`.pipe(Effect.map((rows) => rows.length > 0)),
          ),
        updateSettingsAudited: (f, touched, audit) =>
          tx(
            Effect.gen(function* () {
              const next = f(yield* readSettings);
              if (next === undefined) return undefined;
              yield* writeSettings(next, touched);
              const auditSeq = yield* insertSettingsAudit(audit);
              return { settings: yield* readSettings, auditSeq };
            }),
          ),
        updateWorkspaceAudited: (id, f, audit, holds) =>
          tx(
            Effect.gen(function* () {
              if (holds !== undefined && !holds(yield* readSettings)) return undefined;
              const next = f(yield* readWorkspace(id));
              if (next === undefined) return undefined;
              if (next.workspace.id !== id) {
                return yield* Effect.die(new Error(`workspace ${id} cannot change its id`));
              }
              yield* writeWorkspace(next);
              const auditSeq = yield* insertSettingsAudit({ ...audit, workspaceId: id });
              return { state: next, auditSeq };
            }),
          ),
        commitWorkspaceAudited: (change) =>
          Effect.forEach(change.register, (repo) =>
            originFor({ ...repo, repoRoot: repo.root }),
          ).pipe(
            Effect.flatMap((origins) =>
              tx(
                Effect.gen(function* () {
                  if (change.holds !== undefined && !change.holds(yield* readSettings)) {
                    return yield* Effect.fail(WORKSPACE_MOVED);
                  }
                  const current = yield* readWorkspace(change.id).pipe(
                    Effect.catchTag("NotFound", () => Effect.succeed(undefined)),
                  );
                  if (!change.unchanged(current)) return yield* Effect.fail(WORKSPACE_MOVED);
                  const projects: Array<Project> = [];
                  for (const [i, repo] of change.register.entries()) {
                    const registering = { ...repo, repoRoot: repo.root };
                    projects.push((yield* registerIn(registering, origins[i] ?? null)).project);
                  }
                  const next = change.next(current, projects);
                  if (next.workspace.id !== change.id) {
                    return yield* Effect.die(
                      new Error(`workspace ${change.id} cannot change its id`),
                    );
                  }
                  for (const id of next.workspace.projectIds) {
                    const [row] = yield* sql<{
                      root: string;
                    }>`SELECT root FROM projects WHERE id = ${id}`;
                    const checked = change.roots?.[id];
                    if (row === undefined || (checked !== undefined && row.root !== checked)) {
                      return yield* new NotFound({
                        entity: "project",
                        id,
                        message: "A project on the card no longer exists in Gram.",
                      });
                    }
                  }
                  yield* writeWorkspace(next);
                  const auditSeq = yield* insertSettingsAudit({
                    ...change.audit(next),
                    workspaceId: change.id,
                  });
                  return { state: next, auditSeq, projects };
                }),
              ).pipe(
                Effect.catchIf(
                  (e): e is typeof WORKSPACE_MOVED => e === WORKSPACE_MOVED,
                  () => Effect.succeed(undefined),
                ),
              ),
            ),
          ),
        listSettingsAudit: (limit) =>
          run(
            sql<{
              seq: number;
              at: number;
              thread_id: string;
              proposer_role: string;
              scope: string;
              workspace_id: string | null;
              project_id: string | null;
              request_id: string | null;
              approved_by: string;
              approved_at: number;
              changes: string;
              shown: string;
              reason: string | null;
            }>`SELECT * FROM settings_audit ORDER BY seq DESC LIMIT ${limit}`.pipe(
              Effect.map((rows) =>
                rows.map((r): SettingsAuditRecord => ({
                  seq: Number(r.seq),
                  at: Number(r.at),
                  threadId: ThreadId.make(r.thread_id),
                  proposerRole: r.proposer_role,
                  scope:
                    r.scope === "project"
                      ? "project"
                      : r.scope === "workspace"
                        ? "workspace"
                        : "app",
                  ...(r.project_id == null ? {} : { projectId: ProjectId.make(r.project_id) }),
                  ...(r.workspace_id === null
                    ? {}
                    : { workspaceId: WorkspaceId.make(r.workspace_id) }),
                  ...(r.request_id === null ? {} : { requestId: r.request_id }),
                  approvedBy: "user",
                  approvedAt: Number(r.approved_at),
                  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the audit row holds the changes this store wrote as JSON
                  changes: JSON.parse(r.changes) as SettingsAuditEntry["changes"],
                  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the audit row holds the rows this store wrote as JSON
                  shown: JSON.parse(r.shown) as SettingsAuditEntry["shown"],
                  ...(r.reason === null ? {} : { reason: r.reason }),
                })),
              ),
            ),
          ),
        listOrchestrationEvents: (workspaceId, since) =>
          run(
            sql<{ seq: number; at: number; kind: string; data: string }>`SELECT seq, at, kind, data
              FROM orchestration_events
              WHERE workspace_id = ${workspaceId} AND at >= ${since}
              ORDER BY seq`.pipe(
              Effect.map((rows) =>
                rows.map((r): OrchestrationEventRecord => ({
                  seq: Number(r.seq),
                  workspaceId,
                  at: Number(r.at),
                  kind: r.kind,
                  data: JSON.parse(r.data) as unknown,
                })),
              ),
            ),
          ),

        listStashes: (threadId) =>
          run(
            sql<{ id: string; data: string }>`SELECT id, data FROM draft_stashes
              WHERE thread_id = ${threadId} ORDER BY created_at DESC, rowid DESC`.pipe(
              Effect.flatMap((rows) =>
                readableRows(
                  unreadable,
                  "draft_stashes",
                  rows,
                  (r) => r.id,
                  (r) => decodeStored(DraftStash, r.data),
                ),
              ),
            ),
          ),
        putStash: (stash) =>
          tx(
            Effect.gen(function* () {
              yield* sql`INSERT INTO draft_stashes (id, thread_id, created_at, data)
                VALUES (${stash.id}, ${stash.threadId}, ${stash.createdAt}, ${toJson(DraftStash, stash)})
                ON CONFLICT (id) DO NOTHING`;
              const dropped = yield* sql<{ id: string; data: string }>`SELECT id, data
                FROM draft_stashes WHERE thread_id = ${stash.threadId}
                ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ${DRAFT_STASH_LIMIT}`;
              const gone = yield* readableRows(
                unreadable,
                "draft_stashes",
                dropped,
                (row) => row.id,
                (row) => decodeStored(DraftStash, row.data),
              );
              for (const { id } of gone) yield* sql`DELETE FROM draft_stashes WHERE id = ${id}`;
              return gone;
            }),
          ),
        takeStash: (threadId, stashId) =>
          tx(
            Effect.gen(function* () {
              const rows = yield* sql<{ data: string }>`SELECT data FROM draft_stashes
                WHERE id = ${stashId} AND thread_id = ${threadId}`;
              const stash =
                rows[0] === undefined
                  ? undefined
                  : yield* readableRow(
                      unreadable,
                      "draft_stashes",
                      stashId,
                      decodeStored(DraftStash, rows[0].data),
                    );
              if (stash === undefined) {
                return yield* new NotFound({ entity: "stash", id: stashId });
              }
              yield* sql`DELETE FROM draft_stashes WHERE id = ${stashId}`;
              return stash;
            }),
          ),

        listLabels: labels.list,
        upsertLabel: labels.upsert,
        removeLabel: labels.remove,
        listPalettes: palettes.list,
        upsertPalette: palettes.upsert,
        removePalette: palettes.remove,
        listProfiles: profiles.list,
        upsertProfile: profiles.upsert,
        removeProfile: profiles.remove,
      };
      return ThreadStore.of(loadingThreads(sql, store));
    }),
  );

  /**
   * A migrated SQLite database at `filename` (`:memory:` in tests). The server's database checkpoints its
   * WAL on a worker (`wal-checkpointer.ts`); the tests' leave that to SQLite, on the event loop.
   * Ordinary commits use NORMAL (no sync per streamed update); safety reservations use FULL.
   * The owned client replaces a connection whose durable-transaction cleanup failed. With
   * `writerOffLoop`, that connection runs on its own worker thread (`writer-worker.ts`), so no
   * statement on it holds the event loop.
   */
  static readonly layerSqlite = (
    filename: string,
    options: {
      readonly checkpointOffLoop?: boolean | undefined;
      readonly writerOffLoop?: boolean | undefined;
      /** Each write is kept here first (`kept-store.ts`). Needs `writerOffLoop`. */
      readonly keep?: WriterKeep | undefined;
      readonly checkpointer?:
        | Omit<WalCheckpointer.CheckpointerOptions, "connectionPolicy">
        | undefined;
    } = {},
  ): Layer.Layer<ThreadStore | ServerRecords | SqlClient.SqlClient, unknown> => {
    const seal = options.checkpointOffLoop === true ? UpdateSeal.layers(filename) : undefined;
    return Layer.suspend(() => {
      const policy = WalCheckpointer.makeConnectionPolicy();
      const initialize = (sql: SqlClient.SqlClient) =>
        configurePageCache(sql).pipe(Effect.andThen(policy.apply(sql)));
      return Layer.merge(ThreadStore.layerNoDeps, sqliteRecords).pipe(
        Layer.provideMerge(
          options.checkpointOffLoop === true ? readWorkerLayer(filename) : Layer.empty,
        ),
        Layer.provideMerge(SearchCatchUp),
        Layer.provideMerge(MigrationsLayer),
        Layer.provideMerge(
          options.checkpointOffLoop === true
            ? WalCheckpointer.layer(filename, { ...options.checkpointer, connectionPolicy: policy })
            : Layer.empty,
        ),
        Layer.provideMerge(seal?.over ?? Layer.empty),
        Layer.provideMerge(
          durableSqliteLayer(
            options.writerOffLoop === true
              ? { filename, offLoop: true, keep: options.keep }
              : { filename },
            initialize,
          ),
        ),
        Layer.provideMerge(seal?.under ?? Layer.empty),
      );
    });
  };
}
