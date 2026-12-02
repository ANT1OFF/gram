import {
  effectiveCheckout,
  hostOf,
  isLocalHost,
  type Thread,
  type ThreadId,
  type WorkspaceId,
} from "@gram/contracts";
import { isSharedHeldName, isSharedPath, isSharedWorkspaceId } from "@gram/contracts/server";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { keyOf, type SharedRoundsSeen } from "./copy-status.ts";
import type { SharedLog, SharedVersion } from "./shared-log.ts";
import { SharedRefused, type SharedStore, type SharedStoreAccess } from "./shared-store.ts";

/** The most rows one `shared_ls` or `shared_history` answer holds. */
export const SHARED_LIST_ROWS_MAX = 500;
/** About the most characters one answer's rows take: past it the rest wait for the next page. */
export const SHARED_LIST_CHARS_MAX = 48_000;
const ROWS_DEFAULT = 100;
const HISTORY_DEFAULT = 50;
const TITLE_MOST = 80;
const ECHOED_MOST = 120;

export interface SharedLsQuery {
  readonly prefix?: string;
  readonly sort?: "size" | "age" | "read";
  /** A thread id, or `me`. */
  readonly writer?: string;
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

const pageWithinCharsMax = <A, B>(
  rows: ReadonlyArray<A>,
  offset: number,
  limit: number,
  shown: (row: A) => B,
) => {
  const out: B[] = [];
  let chars = 0;
  for (const row of rows.slice(offset, offset + limit)) {
    const each = shown(row);
    chars += JSON.stringify(each).length + 1;
    if (chars + 1 > SHARED_LIST_CHARS_MAX && out.length > 0) break;
    out.push(each);
  }
  const next = offset + out.length;
  return { rows: out, ...(next < rows.length ? { next } : {}) };
};

const bounded = (value: number | undefined, fallback: number) =>
  Math.max(1, Math.min(value ?? fallback, SHARED_LIST_ROWS_MAX));

/**
 * The read-only tools' answers on a workspace's shared folder, from the log in the store worker,
 * after a listing has logged whatever the control plane's folder holds that the log doesn't.
 */
export const sharedManage = (deps: {
  readonly store: SharedStore | undefined;
  readonly log: SharedLog | undefined;
  /** Starts the workspace's folder and store, as a session's does. */
  readonly folderOf: (workspaceId: WorkspaceId) => Effect.Effect<string | undefined>;
  readonly rounds: SharedRoundsSeen;
  readonly threads: Effect.Effect<ReadonlyArray<Thread>>;
}) => {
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
      if ((yield* deps.folderOf(workspaceId)) === undefined)
        return yield* refuse("The shared folder can't be opened just now; the app's log says why.");
      return yield* store.act(workspaceId, (access) => use(access, workspaceId));
    });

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
        const { rows, ...rest } = pageWithinCharsMax(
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
        );
        return {
          files: rows,
          total: live.length,
          bytes: live.reduce((sum, entry) => sum + entry.size, 0),
          ...rest,
        };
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
        const { rows, ...rest } = pageWithinCharsMax(newestFirst, offset, limit, (entry) => {
          const by = writerOf(titled, entry.threadId);
          return {
            version: entry.seq,
            change: entry.sha256 === undefined ? "deleted" : "written",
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
        });
        return { path: named(path), entries: entries.length, versions: rows, ...rest };
      }),
    );

  const noteToolRead = (thread: Thread, path: string) =>
    Effect.gen(function* () {
      const workspaceId = workspaceOf(thread);
      if (workspaceId === undefined || deps.log === undefined) return;
      yield* deps.log.read(workspaceId, path, yield* Clock.currentTimeMillis);
    }).pipe(Effect.ignore);

  return { ls, history, noteRead: noteToolRead };
};

export type SharedManage = ReturnType<typeof sharedManage>;
