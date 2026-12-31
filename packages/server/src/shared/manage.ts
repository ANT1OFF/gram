import {
  effectiveCheckout,
  type HostId,
  hostOf,
  isLocalHost,
  type Thread,
  type ThreadId,
  type WorkspaceId,
} from "@gram/contracts";
import { isSharedHeldName, isSharedPath } from "@gram/contracts/server";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { keyOf, seenOn, type SharedRoundsSeen } from "./copy-status.ts";
import type { SharedLog, SharedVersion } from "./shared-log.ts";
import {
  SHARED_ARCHIVE_KEEP_FOR,
  SHARED_STORE_KEEP_FOR,
  SharedRefused,
  type SharedStore,
  type SharedStoreAccess,
  type SharedStoreChanging,
} from "./shared-store.ts";
import { byPath, restorableArchives, sharedWrites } from "./writes.ts";
import { sharedWorkspaceOf } from "./shared-workspace.ts";

/** The most rows one `shared_ls` or `shared_history` answer holds. */
export const SHARED_LIST_ROWS_MAX = 500;
/** The most bytes one answer takes as UTF-8 JSON: past it the rest wait for the next page. */
export const SHARED_LIST_BYTES_MAX = 48_000;
const ROWS_DEFAULT = 100;
const HISTORY_DEFAULT = 50;
const TITLE_MOST = 80;
const ID_MOST = 100;
const ECHOED_MOST = 120;

export interface SharedLsQuery {
  readonly prefix?: string;
  readonly sort?: "size" | "age" | "read";
  /** A thread id, or `me`. */
  readonly writer?: string;
  /** List what `shared_archive` took out, while it can be restored, in place of the live files. */
  readonly archived?: boolean;
  readonly limit?: number;
  /** Where to start in the sorted listing: the last answer's `next`. */
  readonly offset?: number;
}

export interface SharedHistoryQuery {
  readonly path: string;
  readonly limit?: number;
  readonly offset?: number;
}

const iso = (ms: number) => new Date(ms).toISOString();
const named = (path: string) => `<shared>/${path}`;
const under = (prefix: string) => {
  const parts = prefix === "" ? [] : prefix.split("/");
  return (path: string) => {
    const of = path.split("/");
    return of.length >= parts.length && parts.every((part, at) => of[at] === part);
  };
};

const refuse = (message: string) => new SharedRefused({ message });

const workspaceOf = (thread: Thread) =>
  thread.role === "dream" ? undefined : sharedWorkspaceOf(thread);

const echoed = (input: string) =>
  input.startsWith("/") || input.startsWith("~")
    ? "That path"
    : JSON.stringify(input.length > ECHOED_MOST ? `${input.slice(0, ECHOED_MOST)}…` : input);

/** `path` as the log names it, refused when it isn't a path the folder carries. */
export const sharedPathOf = (input: string): Effect.Effect<string, SharedRefused> => {
  let path = input.trim();
  if (path.startsWith("<shared>/")) path = path.slice("<shared>/".length);
  if (path.startsWith("./")) path = path.slice(2);
  while (path.endsWith("/")) path = path.slice(0, -1);
  if (!isSharedPath(path) || isSharedHeldName(path))
    return Effect.fail(
      refuse(
        `${echoed(input)} isn't a path the shared folder carries: name it as \`<shared>/…\` or relative to the folder, without \`..\`, a part starting with a dot or a \`.gram-\` name.`,
      ),
    );
  return Effect.succeed(path);
};

const prefixOf = (input: string | undefined) => {
  const trimmed = (input ?? "").trim();
  if (trimmed === "" || trimmed === "<shared>" || trimmed === "<shared>/" || trimmed === "/")
    return Effect.succeed("");
  return sharedPathOf(trimmed);
};

const clipped = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most)}…` : text;

const writerOf = (titled: ReadonlyMap<ThreadId, string>, threadId: ThreadId | undefined) => {
  if (threadId === undefined) return undefined;
  const title = titled.get(threadId);
  const id = clipped(threadId, ID_MOST);
  if (title === undefined) return id;
  return `${clipped(title, TITLE_MOST)} (${id})`;
};

const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

const answerWithinBytes = <B, R>(
  page: ReadonlyArray<B>,
  offset: number,
  total: number,
  answer: (rows: ReadonlyArray<B>, next: number | undefined) => R,
): R => {
  const room = SHARED_LIST_BYTES_MAX - bytesOf(answer([], Number.MAX_SAFE_INTEGER));
  const out: B[] = [];
  let used = 2;
  for (const row of page) {
    used += bytesOf(row) + 1;
    if (used > room) break;
    out.push(row);
  }
  const next = offset + out.length;
  return answer(out, next < total ? next : undefined);
};

const SEEN_BY =
  "as the store last listed the folder, which notices a change by size and modification time: an edit that keeps both shows only once the file changes again; the files' bytes aren't read to answer";

const listedOf = (listed: SharedStoreAccess["listed"]) => ({
  ...(listed.at === undefined ? {} : { listedAt: iso(listed.at) }),
  ...(listed.complete
    ? {}
    : {
        incomplete:
          "the folder's last listing didn't cover all of it, so the log may miss recent changes",
      }),
});

const bounded = (value: number | undefined, fallback: number) =>
  Math.max(1, Math.min(value ?? fallback, SHARED_LIST_ROWS_MAX));

/**
 * The tools' work on a workspace's shared folder. The read-only ones answer from the log as it
 * is, in the store worker, with when the store last listed the folder into it. They change
 * nothing: the store's own listing, every few seconds, is what brings the log in step with the
 * folder. The ones that write (`sharedWrites`) start the folder and its store as a session does,
 * and act once a listing has logged what the folder holds.
 */
export const sharedManage = (deps: {
  readonly store: SharedStore | undefined;
  readonly log: SharedLog | undefined;
  /** Where the control plane's copy of a workspace's folder is, without making or opening it. */
  readonly rootOf: (workspaceId: WorkspaceId) => Effect.Effect<string | undefined>;
  /** Starts the workspace's folder and store, as a session's does: for the tools that write. */
  readonly folderOf: (workspaceId: WorkspaceId) => Effect.Effect<string | undefined>;
  readonly rounds: SharedRoundsSeen;
  /** The disk a machine is on (`seenOn`). */
  readonly disk?: (hostId: HostId) => string | undefined;
  readonly threads: Effect.Effect<ReadonlyArray<Thread>>;
  readonly keepFor?: Duration.Input;
  readonly archiveKeepFor?: Duration.Input;
}) => {
  const keepMs = Duration.toMillis(Duration.fromInputUnsafe(deps.keepFor ?? SHARED_STORE_KEEP_FOR));
  const archiveKeepMs = Duration.toMillis(
    Duration.fromInputUnsafe(deps.archiveKeepFor ?? SHARED_ARCHIVE_KEEP_FOR),
  );
  const titles = deps.threads.pipe(
    Effect.map((threads) => new Map(threads.map((thread) => [thread.id, thread.title]))),
    Effect.catchCause(() => Effect.succeed(new Map<ThreadId, string>())),
  );

  const acting = <A>(
    thread: Thread,
    use: (access: SharedStoreAccess, workspaceId: WorkspaceId) => Effect.Effect<A, SharedRefused>,
  ) =>
    Effect.gen(function* () {
      const workspaceId = workspaceOf(thread);
      if (workspaceId === undefined) return yield* refuse("This thread has no shared folder.");
      const store = deps.store;
      if (store === undefined)
        return yield* refuse("This server keeps no log of the shared folder to list it by.");
      return yield* store.act(workspaceId, (access) => use(access, workspaceId));
    });

  const changing = <A>(
    thread: Thread,
    use: (access: SharedStoreChanging, workspaceId: WorkspaceId) => Effect.Effect<A, SharedRefused>,
  ) =>
    Effect.gen(function* () {
      const workspaceId = workspaceOf(thread);
      if (workspaceId === undefined) return yield* refuse("This thread has no shared folder.");
      const store = deps.store;
      if (store === undefined)
        return yield* refuse("This server keeps no log of the shared folder to change it by.");
      if ((yield* deps.folderOf(workspaceId)) === undefined)
        return yield* refuse("The shared folder can't be opened just now; the app's log says why.");
      return yield* store.change(workspaceId, (access) => use(access, workspaceId));
    });

  const hereFor = (thread: Thread, workspaceId: WorkspaceId) => {
    const checkout = effectiveCheckout(thread);
    if (isLocalHost(checkout)) return () => true;
    const hostId = hostOf(checkout);
    const last = seenOn(deps.rounds, keyOf(hostId, workspaceId), deps.disk?.(hostId));
    const agreed = last?.agreed ?? {};
    return (version: SharedVersion) =>
      agreed[version.path] === version.sha256 && last?.here.has(version.path) === true;
  };

  const ls = (thread: Thread, query: SharedLsQuery) =>
    acting(thread, (access, workspaceId) =>
      Effect.gen(function* () {
        const prefix = yield* prefixOf(query.prefix);
        const writer = query.writer === "me" ? thread.id : query.writer?.trim();
        const inPrefix = under(prefix);
        const titled = yield* titles;
        const reads = yield* access.log.reads(workspaceId).pipe(Effect.orDie);
        if (query.archived === true) {
          const now = yield* Clock.currentTimeMillis;
          const bodies = yield* access.log.lastBodies(workspaceId).pipe(Effect.orDie);
          const archived = (yield* restorableArchives(
            access,
            bodies,
            inPrefix,
            (at) => at + archiveKeepMs,
            now,
          )).filter(({ body }) => writer === undefined || body.threadId === writer);
          const readOf = (path: string) => reads.get(path) ?? Number.NEGATIVE_INFINITY;
          const ordered = archived.toSorted((a, b) =>
            query.sort === "size"
              ? b.body.size - a.body.size || byPath(a.entry.path, b.entry.path)
              : query.sort === "age"
                ? a.body.at - b.body.at || byPath(a.entry.path, b.entry.path)
                : query.sort === "read"
                  ? readOf(a.entry.path) - readOf(b.entry.path) ||
                    a.body.at - b.body.at ||
                    byPath(a.entry.path, b.entry.path)
                  : byPath(a.entry.path, b.entry.path),
          );
          const from = Math.max(0, query.offset ?? 0);
          const shown = ordered
            .slice(from, from + bounded(query.limit, ROWS_DEFAULT))
            .map(({ entry, body }) => {
              const by = writerOf(titled, body.threadId);
              const archivedBy = writerOf(titled, entry.threadId);
              return {
                path: named(entry.path),
                size: body.size,
                ...(by === undefined ? {} : { writer: by }),
                written: iso(body.at),
                archivedAt: iso(entry.at),
                ...(archivedBy === undefined ? {} : { archivedBy }),
                restorableAtMostUntil: iso(entry.at + archiveKeepMs),
              };
            });
          return answerWithinBytes(shown, from, ordered.length, (rows, next) => ({
            archived: rows,
            total: archived.length,
            bytes: archived.reduce((sum, { body }) => sum + body.size, 0),
            ...(next === undefined ? {} : { next }),
            ...listedOf(access.listed),
          }));
        }
        const here = hereFor(thread, workspaceId);
        const live = [...access.latest.values()].filter(
          (entry) =>
            entry.sha256 !== undefined &&
            inPrefix(entry.path) &&
            (writer === undefined || entry.threadId === writer),
        );
        const readAt = (path: string) => reads.get(path) ?? Number.NEGATIVE_INFINITY;
        const sorted = live.toSorted((a, b) =>
          query.sort === "size"
            ? b.size - a.size || a.path.localeCompare(b.path)
            : query.sort === "age"
              ? a.at - b.at || a.path.localeCompare(b.path)
              : query.sort === "read"
                ? readAt(a.path) - readAt(b.path) || a.at - b.at || a.path.localeCompare(b.path)
                : a.path.localeCompare(b.path),
        );
        const offset = Math.max(0, query.offset ?? 0);
        const page = sorted.slice(offset, offset + bounded(query.limit, ROWS_DEFAULT));
        const counts = yield* access.log
          .versionCounts(
            workspaceId,
            page.map((entry) => entry.path),
          )
          .pipe(Effect.orDie);
        const rows = page.map((entry) => {
          const by = writerOf(titled, entry.threadId);
          const read = reads.get(entry.path);
          return {
            path: named(entry.path),
            size: entry.size,
            ...(by === undefined ? {} : { writer: by }),
            written: iso(entry.at),
            ...(read === undefined ? {} : { lastRead: iso(read) }),
            here: here(entry),
            versions: counts.get(entry.path) ?? 1,
          };
        });
        return answerWithinBytes(rows, offset, sorted.length, (files, next) => ({
          files,
          total: live.length,
          bytes: live.reduce((sum, entry) => sum + entry.size, 0),
          ...(next === undefined ? {} : { next }),
          ...listedOf(access.listed),
          seen: SEEN_BY,
        }));
      }),
    );

  const history = (thread: Thread, query: SharedHistoryQuery) =>
    acting(thread, (access, workspaceId) =>
      Effect.gen(function* () {
        const path = yield* sharedPathOf(query.path);
        const offset = Math.max(0, query.offset ?? 0);
        const limit = bounded(query.limit, HISTORY_DEFAULT);
        const { entries, total } = yield* access.log
          .historyPage(workspaceId, path, offset, limit)
          .pipe(Effect.orDie);
        const latest = access.latest.get(path);
        if (total === 0 || latest === undefined)
          return yield* refuse(`${named(path)} has no history in the shared folder's log.`);
        const titled = yield* titles;
        const kept = new Map<string, boolean>();
        for (const entry of entries)
          if (entry.sha256 !== undefined && !kept.has(entry.sha256))
            kept.set(entry.sha256, yield* access.hasBody(entry.sha256));
        const rows = entries.map((entry) => {
          const by = writerOf(titled, entry.threadId);
          const current = entry.seq === latest.seq;
          return {
            version: entry.seq,
            change:
              entry.sha256 === undefined
                ? entry.cause === "archive"
                  ? "archived"
                  : "deleted"
                : entry.cause === "restore"
                  ? "restored"
                  : "written",
            at: iso(entry.at),
            ...(entry.sha256 === undefined
              ? {}
              : { size: entry.size, sha256: entry.sha256.slice(0, 12) }),
            ...(by === undefined ? {} : { by }),
            ...(entry.hostId === undefined ? {} : { machine: clipped(entry.hostId, ID_MOST) }),
            ...(entry.conflict ? { conflict: true } : {}),
            ...(entry.refused ? { refusedDelete: true } : {}),
            ...(current ? { current: true } : {}),
            ...(entry.sha256 === undefined || current
              ? {}
              : { bodyKept: kept.get(entry.sha256) === true }),
          };
        });
        return answerWithinBytes(rows, offset, total, (versions, next) => ({
          path: named(path),
          entries: total,
          versions,
          ...(next === undefined ? {} : { next }),
          ...listedOf(access.listed),
          seen: SEEN_BY,
        }));
      }),
    );

  const noteToolRead = (thread: Thread, path: string) =>
    Effect.gen(function* () {
      const workspaceId = workspaceOf(thread);
      if (workspaceId === undefined || deps.log === undefined) return;
      yield* deps.log.read(workspaceId, path, yield* Clock.currentTimeMillis);
    }).pipe(Effect.ignore);

  const rootOf = (thread: Thread) => {
    const workspaceId = workspaceOf(thread);
    return workspaceId === undefined ? Effect.succeed(undefined) : deps.rootOf(workspaceId);
  };

  const writes = sharedWrites({
    changing,
    pathOf: sharedPathOf,
    prefixOf: (input) =>
      prefixOf(input).pipe(
        Effect.filterOrFail(
          (prefix) => prefix !== "",
          () => refuse("Name a folder (or file) in the shared folder, not the whole of it."),
        ),
      ),
    under,
    keepMs,
    archiveKeepMs,
    bytesMax: SHARED_LIST_BYTES_MAX,
  });

  return { ls, history, noteRead: noteToolRead, rootOf, ...writes };
};

export type SharedManage = ReturnType<typeof sharedManage>;
