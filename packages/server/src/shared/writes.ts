import type { Thread, WorkspaceId } from "@gram/contracts";
import { SHARED_ABSENT, SHARED_PART_BYTES } from "@gram/contracts/server";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { SharedCause, SharedVersion } from "./shared-log.ts";
import {
  SharedRefused,
  type SharedStoreAccess,
  type SharedStoreChanging,
} from "./store-actions.ts";

/** The most files one `shared_rm` or `shared_archive` takes out, or one restore puts back. */
export const SHARED_TOOL_FILES_MAX = 500;
const NAMED_MOST = 50;
const CAREFUL = { careful: true } as const;

/** What `shared_restore` puts back: one path at a version, or everything archived under a prefix. */
export type SharedRestoreTarget =
  | { readonly path: string; readonly version?: number }
  | { readonly prefix: string };

/** What `shared_rm` takes out: named paths, or everything under a prefix. */
export type SharedRemoveTarget =
  | { readonly paths: ReadonlyArray<string> }
  | { readonly prefix: string };

type Acting = <A>(
  thread: Thread,
  use: (access: SharedStoreChanging, workspaceId: WorkspaceId) => Effect.Effect<A, SharedRefused>,
) => Effect.Effect<A, SharedRefused>;

const refuse = (message: string) => new SharedRefused({ message });
const named = (path: string) => `<shared>/${path}`;
const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Whether `thread` may delete or archive: its workspace's orchestrator alone. Who wrote a version
 * is put down to a machine's one thread when the change is logged, never told by the writer, so
 * it describes a file and grants no right to take it out of every copy.
 */
export const mayTakeOut = (thread: Thread): boolean => thread.role === "orchestrator";

const bodyFromTrashCopy = (
  access: SharedStoreChanging,
  path: string,
  sha256: string,
  spare: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const index = yield* access.tree.trashed.pipe(
      Effect.catchCause(() => Effect.succeed(new Map<string, ReadonlyArray<string>>())),
    );
    for (const trash of index.get(path) ?? []) {
      const got = yield* access.writes.keepTrashed(trash, spare, sha256);
      if (got?.sha256 === sha256 && got.kept) return yield* access.writes.bodyOf(sha256);
    }
    return undefined;
  });

const writeBody = (
  access: SharedStoreChanging,
  path: string,
  body: string,
  version: SharedVersion,
  ifMatch: string,
  mtimeMs: number,
) =>
  Effect.gen(function* () {
    const { size } = version;
    const handle = yield* Effect.tryPromise(() =>
      open(body, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)),
    );
    return yield* Effect.gen(function* () {
      let offset = 0;
      for (;;) {
        const buffer = Buffer.alloc(Math.min(SHARED_PART_BYTES, size - offset));
        const { bytesRead } = yield* Effect.tryPromise(() =>
          handle.read(buffer, 0, buffer.length, offset),
        );
        if (bytesRead !== buffer.length) return yield* Effect.fail(new Error("short body"));
        const done = yield* access.tree.write(
          {
            path,
            offset,
            data: buffer.toString("base64"),
            size,
            mtimeMs,
            sha256: version.sha256!,
            ifMatch,
          },
          CAREFUL,
        );
        offset += bytesRead;
        if (offset >= size) return done;
      }
    }).pipe(Effect.ensuring(Effect.promise(() => handle.close())));
  });

const keepAndLogDisplaced = (
  access: SharedStoreChanging,
  path: string,
  trash: string,
  expected: string,
  spare: ReadonlyArray<string>,
  now: number,
  again: Effect.Effect<unknown, unknown>,
) =>
  Effect.gen(function* () {
    const got = yield* access.writes.keepTrashed(trash, [expected, ...spare]);
    if (got === undefined) return "what was there is in the folder's trash, unread";
    if (got.sha256 === expected) return undefined;
    yield* access.writes
      .append({
        path,
        sha256: got.sha256,
        size: got.size,
        at: now,
        hostId: undefined,
        threadId: undefined,
        conflict: true,
        refused: false,
        kept: got.kept,
      })
      .pipe(Effect.orDie);
    yield* again.pipe(Effect.orDie);
    return got.kept
      ? "another writer changed it meanwhile: that version is kept too"
      : "another writer changed it meanwhile: that version is in the folder's trash";
  });

const restoreInStatedOrder = (
  access: SharedStoreChanging,
  thread: Thread,
  version: SharedVersion,
  now: number,
): Effect.Effect<{ readonly why?: string; readonly note?: string }, SharedRefused> =>
  Effect.gen(function* () {
    const path = version.path;
    const target = version.sha256!;
    const current = access.latest.get(path);
    const was = current?.sha256;
    if (was === target) return { why: "it is already the current version" };
    const spare = was === undefined ? [] : [was];
    const body =
      (yield* access.writes.bodyOf(target)) ??
      (yield* bodyFromTrashCopy(access, path, target, spare));
    if (body === undefined)
      return { why: `version ${version.seq} is no longer kept, in the store or the trash` };
    if (was !== undefined && !(yield* access.writes.keepFrom(was, path, [target])))
      return { why: "the store couldn't keep the current version, so nothing was put over it" };
    const restored = access.writes.append({
      path,
      sha256: target,
      size: version.size,
      at: now,
      hostId: undefined,
      threadId: thread.id,
      conflict: false,
      refused: false,
      kept: true,
      cause: "restore",
    });
    if ((yield* restored.pipe(Effect.orDie)) === undefined)
      return yield* refuse("The workspace is gone.");
    const done = yield* writeBody(access, path, body, version, was ?? SHARED_ABSENT, now).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("shared folder: a restore couldn't write").pipe(
          Effect.annotateLogs({ path, cause: String(cause) }),
          Effect.as(undefined),
        ),
      ),
    );
    if (done?.placed !== true) {
      if (current !== undefined)
        yield* access.writes.append({ ...current, at: now }).pipe(Effect.orDie);
      return {
        why:
          done === undefined
            ? "it couldn't be written: the folder is full, or the path isn't plainly inside it"
            : "the file changed meanwhile, or what is there couldn't be set aside first; look again and retry",
      };
    }
    if (done.setAside === undefined || was === undefined) return {};
    const note = yield* keepAndLogDisplaced(
      access,
      path,
      done.setAside,
      was,
      [target],
      now,
      restored,
    );
    return note === undefined ? {} : { note };
  });

/** The archived entries under `inPrefix` whose last body the store or the trash still has. */
export const restorableArchives = (
  access: SharedStoreAccess,
  bodies: ReadonlyMap<string, SharedVersion>,
  inPrefix: (path: string) => boolean,
  until: (archivedAt: number) => number,
  now: number,
) =>
  Effect.gen(function* () {
    const index = yield* access.tree.trashed.pipe(
      Effect.catchCause(() => Effect.succeed(new Map<string, ReadonlyArray<string>>())),
    );
    const found: Array<{ entry: SharedVersion; body: SharedVersion }> = [];
    for (const entry of access.latest.values()) {
      const body = bodies.get(entry.path);
      if (entry.sha256 !== undefined || entry.cause !== "archive" || body?.sha256 === undefined)
        continue;
      if (!inPrefix(entry.path) || now >= until(entry.at)) continue;
      if (!(yield* access.hasBody(body.sha256)) && (index.get(entry.path)?.length ?? 0) === 0)
        continue;
      found.push({ entry, body });
    }
    return found.toSorted((a, b) => a.entry.path.localeCompare(b.entry.path));
  });

/**
 * `shared_restore`, `shared_rm` and `shared_archive` over `acting`, each in the order the PR's
 * statement gives, so a crash at any step leaves what the next listing repairs.
 */
export const sharedWrites = (deps: {
  readonly acting: Acting;
  readonly pathOf: (input: string) => Effect.Effect<string, SharedRefused>;
  readonly prefixOf: (input: string) => Effect.Effect<string, SharedRefused>;
  readonly under: (prefix: string) => (path: string) => boolean;
  readonly keepMs: number;
  readonly archiveKeepMs: number;
}) => {
  const restore = (thread: Thread, target: SharedRestoreTarget) =>
    deps.acting(thread, (access, workspaceId) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if ("path" in target) {
          const path = yield* deps.pathOf(target.path);
          const entries = yield* access.log.history(workspaceId, path).pipe(Effect.orDie);
          const latest = entries.at(-1);
          const chosen =
            target.version === undefined
              ? latest?.sha256 === undefined
                ? entries.findLast((entry) => entry.sha256 !== undefined)
                : undefined
              : entries.find((entry) => entry.seq === target.version);
          if (chosen === undefined)
            return yield* refuse(
              target.version === undefined
                ? latest === undefined
                  ? `${named(path)} has no history in the shared folder's log.`
                  : `${named(path)} is there now: name the version to put back (\`shared_history\` lists them).`
                : `${named(path)} has no version ${target.version}: \`shared_history\` lists its versions.`,
            );
          if (chosen.sha256 === undefined)
            return yield* refuse(
              `Version ${chosen.seq} of ${named(path)} is a delete: name a version with a body.`,
            );
          const done = yield* restoreInStatedOrder(access, thread, chosen, now);
          if (done.why !== undefined)
            return yield* refuse(`${named(path)} wasn't restored: ${done.why}.`);
          return {
            restored: [{ path: named(path), version: chosen.seq }],
            ...(done.note === undefined ? {} : { note: done.note }),
          };
        }
        const prefix = yield* deps.prefixOf(target.prefix);
        const bodies = yield* access.log.lastBodies(workspaceId).pipe(Effect.orDie);
        const archived = yield* restorableArchives(
          access,
          bodies,
          deps.under(prefix),
          (at) => at + deps.archiveKeepMs,
          now,
        );
        if (archived.length === 0)
          return yield* refuse(
            `Nothing restorable is archived under ${named(prefix)}: \`shared_ls {archived: true}\` lists what is.`,
          );
        const restored: string[] = [];
        const skipped: Array<{ path: string; why: string }> = [];
        const notes: Array<{ path: string; note: string }> = [];
        for (const { entry, body } of archived.slice(0, SHARED_TOOL_FILES_MAX)) {
          const done = yield* restoreInStatedOrder(access, thread, body, now);
          if (done.why !== undefined) skipped.push({ path: named(entry.path), why: done.why });
          else restored.push(named(entry.path));
          if (done.note !== undefined) notes.push({ path: named(entry.path), note: done.note });
        }
        return {
          restored: restored.length,
          ...(restored.length === 0 ? {} : { paths: restored.slice(0, NAMED_MOST) }),
          ...(skipped.length === 0 ? {} : { skipped: skipped.slice(0, NAMED_MOST) }),
          ...(notes.length === 0 ? {} : { notes: notes.slice(0, NAMED_MOST) }),
          ...(archived.length > SHARED_TOOL_FILES_MAX
            ? { left: archived.length - SHARED_TOOL_FILES_MAX }
            : {}),
        };
      }),
    );

  const takeOut = (
    thread: Thread,
    pick: (latest: ReadonlyMap<string, SharedVersion>) => {
      readonly found: ReadonlyArray<SharedVersion>;
      readonly missing: ReadonlyArray<string>;
    },
    cause: Extract<SharedCause, "rm" | "archive">,
  ) =>
    deps.acting(thread, (access) =>
      Effect.gen(function* () {
        if (!mayTakeOut(thread))
          return yield* refuse(
            "Only the workspace's orchestrator deletes or archives in the shared folder.",
          );
        const { found, missing } = pick(access.latest);
        if (found.length === 0)
          return yield* refuse(
            missing.length === 0
              ? "Nothing there to take out of the shared folder."
              : `Not in the shared folder: ${missing.slice(0, NAMED_MOST).map(named).join(", ")}.`,
          );
        const now = yield* Clock.currentTimeMillis;
        const taken: string[] = [];
        const skipped: Array<{ path: string; why: string }> = [];
        const notes: Array<{ path: string; note: string }> = [];
        for (const entry of found.slice(0, SHARED_TOOL_FILES_MAX)) {
          const sha256 = entry.sha256!;
          if (!(yield* access.writes.keepFrom(sha256, entry.path, []))) {
            skipped.push({
              path: named(entry.path),
              why: "the store couldn't keep a copy to restore it from, so it was left",
            });
            continue;
          }
          const tombstone = access.writes.append({
            path: entry.path,
            sha256: undefined,
            size: 0,
            at: now,
            hostId: undefined,
            threadId: thread.id,
            conflict: false,
            refused: false,
            kept: false,
            cause,
          });
          if ((yield* tombstone.pipe(Effect.orDie)) === undefined)
            return yield* refuse("The workspace is gone.");
          const removed = yield* access.tree
            .remove(entry.path, sha256, CAREFUL)
            .pipe(
              Effect.catchCause((failed) =>
                Effect.logWarning("shared folder: a tool couldn't take a file out").pipe(
                  Effect.annotateLogs({ path: entry.path, cause: String(failed) }),
                  Effect.as(undefined),
                ),
              ),
            );
          if (removed?.removed !== true) {
            yield* access.writes.append({ ...entry, at: now }).pipe(Effect.orDie);
            skipped.push({
              path: named(entry.path),
              why:
                removed === undefined
                  ? "it isn't plainly inside the shared folder, so it was left"
                  : "it changed meanwhile, so it was left",
            });
            continue;
          }
          taken.push(named(entry.path));
          if (removed.trash === undefined) continue;
          const note = yield* keepAndLogDisplaced(
            access,
            entry.path,
            removed.trash,
            sha256,
            [],
            now,
            tombstone,
          );
          if (note !== undefined) notes.push({ path: named(entry.path), note });
        }
        return {
          [cause === "rm" ? "deleted" : "archived"]: taken.length,
          ...(taken.length === 0 ? {} : { paths: taken.slice(0, NAMED_MOST) }),
          ...(taken.length > NAMED_MOST ? { morePaths: taken.length - NAMED_MOST } : {}),
          ...(skipped.length === 0 ? {} : { skipped: skipped.slice(0, NAMED_MOST) }),
          ...(notes.length === 0 ? {} : { notes: notes.slice(0, NAMED_MOST) }),
          ...(missing.length === 0 ? {} : { notFound: missing.slice(0, NAMED_MOST).map(named) }),
          ...(found.length > SHARED_TOOL_FILES_MAX
            ? { left: found.length - SHARED_TOOL_FILES_MAX }
            : {}),
          ...(taken.length === 0
            ? {}
            : {
                restorableAtMostUntil: iso(
                  now + (cause === "archive" ? deps.archiveKeepMs : deps.keepMs),
                ),
              }),
        };
      }),
    );

  const livePrefix = (prefix: string) => (latest: ReadonlyMap<string, SharedVersion>) => {
    const inPrefix = deps.under(prefix);
    const found = [...latest.values()]
      .filter((entry) => entry.sha256 !== undefined && inPrefix(entry.path))
      .toSorted((a, b) => a.path.localeCompare(b.path));
    return { found, missing: found.length === 0 ? [prefix] : [] };
  };

  const remove = (thread: Thread, target: SharedRemoveTarget) =>
    "prefix" in target
      ? deps
          .prefixOf(target.prefix)
          .pipe(Effect.flatMap((prefix) => takeOut(thread, livePrefix(prefix), "rm")))
      : Effect.forEach(target.paths, deps.pathOf).pipe(
          Effect.flatMap((paths) =>
            takeOut(
              thread,
              (latest) => {
                const found: SharedVersion[] = [];
                const missing: string[] = [];
                for (const path of new Set(paths)) {
                  const entry = latest.get(path);
                  if (entry?.sha256 === undefined) missing.push(path);
                  else found.push(entry);
                }
                return { found, missing };
              },
              "rm",
            ),
          ),
        );

  const archive = (thread: Thread, prefixInput: string) =>
    deps
      .prefixOf(prefixInput)
      .pipe(Effect.flatMap((prefix) => takeOut(thread, livePrefix(prefix), "archive")));

  return { restore, remove, archive };
};
