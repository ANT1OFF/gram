import {
  effectiveCheckout,
  hostOf,
  isLocalHost,
  type Thread,
  type ThreadId,
  type WorkspaceId,
} from "@gram/contracts";
import {
  isSharedHeldName,
  isSharedPath,
  isSharedWorkspaceId,
  SHARED_ABSENT,
} from "@gram/contracts/server";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { keyOf, type SharedRoundsSeen } from "./copy-status.ts";
import type { SharedLog, SharedVersion } from "./shared-log.ts";
import { hashNowAt } from "./tree.ts";
import {
  SHARED_ARCHIVE_KEEP_FOR,
  SHARED_STORE_KEEP_FOR,
  SharedRefused,
  type SharedStore,
  type SharedStoreAccess,
  type SharedStoreChanging,
} from "./shared-store.ts";
import { restorableArchives, sharedWrites } from "./writes.ts";

/** The most rows one `shared_ls` or `shared_history` answer holds. */
export const SHARED_LIST_ROWS_MAX = 500;
/** The most bytes one answer takes as UTF-8 JSON: past it the rest wait for the next page. */
export const SHARED_LIST_BYTES_MAX = 48_000;
const ROWS_DEFAULT = 100;
const HISTORY_DEFAULT = 50;
const TITLE_MOST = 80;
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

const workspaceOf = (thread: Thread): WorkspaceId | undefined => {
  const workspaceId = thread.workspaceId;
  if (workspaceId === undefined || thread.role === "dream") return undefined;
  return isSharedWorkspaceId(workspaceId) ? workspaceId : undefined;
};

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

const writerOf = (titled: ReadonlyMap<ThreadId, string>, threadId: ThreadId | undefined) => {
  if (threadId === undefined) return undefined;
  const title = titled.get(threadId);
  if (title === undefined) return threadId;
  const short = title.length > TITLE_MOST ? `${title.slice(0, TITLE_MOST)}…` : title;
  return `${short} (${threadId})`;
};

const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

const answerWithinBytes = <A, B, R>(
  rows: ReadonlyArray<A>,
  offset: number,
  limit: number,
  shown: (row: A) => B,
  answer: (page: ReadonlyArray<B>, next: number | undefined) => R,
): R => {
  const room = SHARED_LIST_BYTES_MAX - bytesOf(answer([], Number.MAX_SAFE_INTEGER));
  const out: B[] = [];
  let used = 0;
  for (const row of rows.slice(offset, offset + limit)) {
    const each = shown(row);
    used += bytesOf(each) + 1;
    if (used > room && out.length > 0) break;
    out.push(each);
  }
  const next = offset + out.length;
  return answer(out, next < rows.length ? next : undefined);
};

const SEEN_BY =
  "as the store last listed the folder, which notices a change by size and modification time: an edit that keeps both shows only once the file changes again (shared_history checks a file's bytes)";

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
 * The read-only tools' answers on a workspace's shared folder, from the log as it is, in the store
 * worker, with when the store last listed the folder into it. They change nothing: the store's own
 * listing, every few seconds, is what brings the log in step with the folder.
 */
export const sharedManage = (deps: {
  readonly store: SharedStore | undefined;
  readonly log: SharedLog | undefined;
  /** Starts the workspace's folder and store, as a session's does. */
  readonly folderOf: (workspaceId: WorkspaceId) => Effect.Effect<string | undefined>;
  readonly rounds: SharedRoundsSeen;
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

  const storeFor = (thread: Thread) =>
    Effect.gen(function* () {
      const workspaceId = workspaceOf(thread);
      if (workspaceId === undefined) return yield* refuse("This thread has no shared folder.");
      const store = deps.store;
      if (store === undefined)
        return yield* refuse("This server keeps no log of the shared folder to list it by.");
      if ((yield* deps.folderOf(workspaceId)) === undefined)
        return yield* refuse("The shared folder can't be opened just now; the app's log says why.");
      return { store, workspaceId };
    });

  const acting = <A>(
    thread: Thread,
    use: (access: SharedStoreAccess, workspaceId: WorkspaceId) => Effect.Effect<A, SharedRefused>,
  ) =>
    storeFor(thread).pipe(
      Effect.flatMap(({ store, workspaceId }) =>
        store.act(workspaceId, (access) => use(access, workspaceId)),
      ),
    );

  const changing = <A>(
    thread: Thread,
    use: (access: SharedStoreChanging, workspaceId: WorkspaceId) => Effect.Effect<A, SharedRefused>,
  ) =>
    storeFor(thread).pipe(
      Effect.flatMap(({ store, workspaceId }) =>
        store.change(workspaceId, (access) => use(access, workspaceId)),
      ),
    );

  const hereFor = (thread: Thread, workspaceId: WorkspaceId) => {
    const checkout = effectiveCheckout(thread);
    if (isLocalHost(checkout)) return () => true;
    const agreed = deps.rounds.get(keyOf(hostOf(checkout), workspaceId))?.agreed ?? {};
    return (version: SharedVersion) => agreed[version.path] === version.sha256;
  };

  const ls = (thread: Thread, query: SharedLsQuery) =>
    acting(thread, (access, workspaceId) =>
      Effect.gen(function* () {
        const prefix = yield* prefixOf(query.prefix);
        const writer = query.writer === "me" ? thread.id : query.writer?.trim();
        const inPrefix = under(prefix);
        const titled = yield* titles;
        const counts = yield* access.log.versionCounts(workspaceId).pipe(Effect.orDie);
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
              ? b.body.size - a.body.size
              : query.sort === "age"
                ? a.body.at - b.body.at
                : query.sort === "read"
                  ? readOf(a.entry.path) - readOf(b.entry.path) || a.body.at - b.body.at
                  : a.entry.path.localeCompare(b.entry.path),
          );
          return answerWithinBytes(
            ordered,
            Math.max(0, query.offset ?? 0),
            bounded(query.limit, ROWS_DEFAULT),
            ({ entry, body }) => {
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
            },
            (rows, next) => ({
              archived: rows,
              total: archived.length,
              bytes: archived.reduce((sum, { body }) => sum + body.size, 0),
              ...(next === undefined ? {} : { next }),
              ...listedOf(access.listed),
            }),
          );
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
        return answerWithinBytes(
          sorted,
          Math.max(0, query.offset ?? 0),
          bounded(query.limit, ROWS_DEFAULT),
          (entry) => {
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
          },
          (files, next) => ({
            files,
            total: live.length,
            bytes: live.reduce((sum, entry) => sum + entry.size, 0),
            ...(next === undefined ? {} : { next }),
            ...listedOf(access.listed),
            seen: SEEN_BY,
          }),
        );
      }),
    );

  const history = (thread: Thread, query: SharedHistoryQuery) =>
    acting(thread, (access, workspaceId) =>
      Effect.gen(function* () {
        const path = yield* sharedPathOf(query.path);
        const entries = yield* access.log.history(workspaceId, path).pipe(Effect.orDie);
        if (entries.length === 0)
          return yield* refuse(`${named(path)} has no history in the shared folder's log.`);
        const titled = yield* titles;
        const latest = entries.at(-1)!;
        const newestFirst = entries.toReversed();
        const offset = Math.max(0, query.offset ?? 0);
        const limit = bounded(query.limit, HISTORY_DEFAULT);
        const kept = new Map<string, boolean>();
        for (const entry of newestFirst.slice(offset, offset + limit))
          if (entry.sha256 !== undefined && !kept.has(entry.sha256))
            kept.set(entry.sha256, yield* access.hasBody(entry.sha256));
        const now = yield* Effect.promise(() => hashNowAt(access.tree.root, path));
        const onDisk =
          now === undefined
            ? "unreadable: it isn't a plain file reached through plain folders"
            : now === (latest.sha256 ?? SHARED_ABSENT)
              ? "the latest version"
              : now === SHARED_ABSENT
                ? "gone: deleted since the store last listed the folder"
                : "changed since the store last logged it: an edit it hasn't seen yet";
        return answerWithinBytes(
          newestFirst,
          offset,
          limit,
          (entry) => {
            const by = writerOf(titled, entry.threadId);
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
              ...(entry.hostId === undefined ? {} : { machine: entry.hostId }),
              ...(entry.conflict ? { conflict: true } : {}),
              ...(entry.refused ? { refusedDelete: true } : {}),
              ...(entry === latest ? { current: true } : {}),
              ...(entry.sha256 === undefined || entry === latest
                ? {}
                : { bodyKept: kept.get(entry.sha256) === true }),
            };
          },
          (versions, next) => ({
            path: named(path),
            onDisk,
            entries: entries.length,
            versions,
            ...(next === undefined ? {} : { next }),
            ...listedOf(access.listed),
          }),
        );
      }),
    );

  const noteToolRead = (thread: Thread, path: string) =>
    Effect.gen(function* () {
      const workspaceId = workspaceOf(thread);
      if (workspaceId === undefined || deps.log === undefined) return;
      yield* deps.log.read(workspaceId, path, yield* Clock.currentTimeMillis);
    }).pipe(Effect.ignore);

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

  return { ls, history, noteRead: noteToolRead, ...writes };
};

export type SharedManage = ReturnType<typeof sharedManage>;
