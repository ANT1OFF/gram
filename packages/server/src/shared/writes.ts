import type { Thread, WorkspaceId } from "@gram/contracts";
import { SHARED_ABSENT, SHARED_PART_BYTES } from "@gram/contracts/server";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { SharedCause, SharedChange, SharedVersion } from "./shared-log.ts";
import {
  type SharedKept,
  SharedRefused,
  type SharedStoreAccess,
  type SharedStoreChanging,
} from "./store-actions.ts";
import { SHARED_FOLDER_FULL, type SharedDisplaced, type SharedPlaced } from "./tree.ts";

/** The most files one `shared_rm`, `shared_archive` or prefix restore tries in one call. */
export const SHARED_TOOL_FILES_MAX = 500;
const NAMED_MOST = 50;
const NAMED_IN_A_REFUSAL = 5;
const NAME_MOST = 160;
const CAREFUL = { careful: true } as const;

/** What `shared_restore` puts back: one path at a version, or what is archived under a prefix. */
export type SharedRestoreTarget =
  | { readonly path: string; readonly version?: number }
  | { readonly prefix: string; readonly after?: string };

/** What `shared_rm` takes out: named paths, or everything under a prefix. */
export type SharedRemoveTarget =
  | { readonly paths: ReadonlyArray<string> }
  | { readonly prefix: string; readonly after?: string };

type Changing = <A>(
  thread: Thread,
  use: (access: SharedStoreChanging, workspaceId: WorkspaceId) => Effect.Effect<A, SharedRefused>,
) => Effect.Effect<A, SharedRefused>;

const refuse = (message: string) => new SharedRefused({ message });

/**
 * Orders paths by their code units, so two names that differ at all are never equal: a locale's
 * order takes a name in two Unicode forms as one, and a batch would then skip the second.
 */
export const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const named = (path: string) => `<shared>/${path}`;
const iso = (ms: number) => new Date(ms).toISOString();
const shortly = (path: string) =>
  path.length > NAME_MOST ? `${named(path).slice(0, NAME_MOST)}…` : named(path);

/**
 * Whether `thread` may delete or archive: its workspace's orchestrator alone. Who wrote a version
 * is put down to a machine's one thread when the change is logged, never told by the writer, so
 * it describes a file and grants no right to take it out of every copy.
 */
export const mayTakeOut = (thread: Thread): boolean => thread.role === "orchestrator";

const asItWas = ({ seq: _seq, ...change }: SharedVersion): SharedChange => change;

const whyNotKept = (kept: Exclude<SharedKept, "kept">, what: string) =>
  kept === "full"
    ? `the store of earlier versions has no room to keep ${what} first`
    : kept === "changed"
      ? "it changed since the folder was last listed; look again and retry"
      : `the store couldn't keep ${what} first (the app's log says why)`;

const whyNotWritten = (cause: Cause.Cause<unknown>) => {
  const message = String(Cause.squash(cause));
  if (message.includes(SHARED_FOLDER_FULL))
    return "the shared folder is full here: the restored file and the one it replaces must both fit";
  if (message.includes("isn't spelled as the folder has it"))
    return "the folder has that name in another spelling (case or accents), which could be another file";
  return "it isn't a plain file reached through plain folders inside the shared folder, or couldn't be written (the app's log says why)";
};

const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

/**
 * An answer cut to `bytesMax` bytes of UTF-8 JSON, envelope included: entries come off the end of
 * its longest `lists` until it fits, and `unnamed` counts what each list then leaves out.
 */
export const answerWithinBytes = (
  answer: Readonly<Record<string, unknown>>,
  lists: Readonly<Record<string, ReadonlyArray<unknown>>>,
  bytesMax: number,
): Record<string, unknown> => {
  const shown = new Map(Object.entries(lists).map(([key, list]) => [key, [...list]]));
  const sizes = new Map([...shown].map(([key, list]) => [key, list.map(bytesOf)]));
  const made = () => {
    const unnamed = Object.fromEntries(
      [...shown].flatMap(([key, list]) =>
        list.length < lists[key]!.length ? [[key, lists[key]!.length - list.length]] : [],
      ),
    );
    return {
      ...answer,
      ...Object.fromEntries([...shown].filter(([, list]) => list.length > 0)),
      ...(Object.keys(unnamed).length === 0 ? {} : { unnamed }),
    };
  };
  let over = bytesOf(made()) - bytesMax;
  while (over > 0) {
    let longest: string | undefined;
    let most = 0;
    for (const [key, each] of sizes) {
      const total = each.reduce((sum, size) => sum + size, 0);
      if (total > most) [longest, most] = [key, total];
    }
    if (longest === undefined) break;
    shown.get(longest)!.pop();
    sizes.get(longest)!.pop();
    over = bytesOf(made()) - bytesMax;
  }
  return made();
};

const writeBody = (
  access: SharedStoreChanging,
  path: string,
  body: string,
  version: SharedVersion,
  ifMatch: string,
  mtimeMs: number,
): Effect.Effect<SharedPlaced, unknown> =>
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

const keepAndLogLeft = (
  access: SharedStoreChanging,
  path: string,
  left: SharedDisplaced,
  now: number,
) =>
  Effect.gen(function* () {
    const got = yield* access.writes.keepLeft(left);
    if (got === undefined)
      return "another writer replaced it meanwhile: what was there is in the folder's trash, unread";
    yield* access.writes
      .append([
        {
          path,
          sha256: got.sha256,
          size: got.size,
          at: now,
          hostId: undefined,
          threadId: undefined,
          conflict: true,
          refused: false,
          kept: got.kept,
        },
      ])
      .pipe(Effect.orDie);
    return got.kept
      ? "another writer replaced it meanwhile: the version in between is kept, as `shared_history` shows"
      : "another writer replaced it meanwhile: the version in between is in the folder's trash, which the store had no room for";
  });

const restoreOne = (
  access: SharedStoreChanging,
  thread: Thread,
  version: SharedVersion,
  now: number,
): Effect.Effect<{ readonly why?: string; readonly note?: string }, SharedRefused> =>
  Effect.gen(function* () {
    const path = version.path;
    const target = version.sha256!;
    const was = access.latest.get(path)?.sha256;
    if (was === target) return { why: "it is already the current version" };
    const source = yield* access.writes.source(path, target);
    if (source === undefined)
      return {
        why: `version ${version.seq} is no longer kept: the store has dropped its body and the folder's trash holds no copy of it`,
      };
    return yield* Effect.gen(function* () {
      if (was !== undefined) {
        const kept = yield* access.writes.keepFrom(was, path);
        if (kept !== "kept")
          return { why: `${whyNotKept(kept, "the current version")}, so nothing was put over it` };
      }
      const written = yield* writeBody(
        access,
        path,
        source.file,
        version,
        was ?? SHARED_ABSENT,
        now,
      ).pipe(
        Effect.map((done) => ({ done })),
        Effect.catchCause((cause) =>
          Effect.logWarning("shared folder: a restore couldn't write").pipe(
            Effect.annotateLogs({ path, cause: String(cause) }),
            Effect.as({ failed: whyNotWritten(cause) }),
          ),
        ),
      );
      if ("failed" in written) return { why: written.failed };
      if (!written.done.placed) {
        const left = written.done.displaced;
        const note =
          left === undefined ? undefined : yield* keepAndLogLeft(access, path, left, now);
        return {
          why: "the file changed while it was being restored, so it was left; look again and retry",
          ...(note === undefined ? {} : { note }),
        };
      }
      const logged = yield* access.writes
        .append([
          {
            path,
            sha256: target,
            size: version.size,
            at: now,
            hostId: undefined,
            threadId: thread.id,
            conflict: false,
            refused: false,
            kept: yield* access.hasBody(target),
            cause: "restore",
          },
        ])
        .pipe(Effect.orDie);
      if (!logged) return yield* refuse("The workspace is gone.");
      return {};
    }).pipe(Effect.ensuring(source.done));
  });

/**
 * The archived entries under `inPrefix` that can be restored: those whose last body the store
 * holds, by its hash, and whose time isn't up. What only the folder's trash still has isn't
 * listed (the trash is emptied when the folder needs room), though a restore by path looks there.
 */
export const restorableArchives = (
  access: SharedStoreAccess,
  bodies: ReadonlyMap<string, SharedVersion>,
  inPrefix: (path: string) => boolean,
  until: (archivedAt: number) => number,
  now: number,
) =>
  Effect.gen(function* () {
    const found: Array<{ entry: SharedVersion; body: SharedVersion }> = [];
    for (const entry of access.latest.values()) {
      const body = bodies.get(entry.path);
      if (entry.sha256 !== undefined || entry.cause !== "archive" || body?.sha256 === undefined)
        continue;
      if (!inPrefix(entry.path) || now >= until(entry.at)) continue;
      if (!(yield* access.hasBody(body.sha256))) continue;
      found.push({ entry, body });
    }
    return found.toSorted((a, b) => byPath(a.entry.path, b.entry.path));
  });

const batchOf = <A>(sorted: ReadonlyArray<A>, pathOf: (each: A) => string, after?: string) => {
  const rest =
    after === undefined ? sorted : sorted.filter((each) => byPath(pathOf(each), after) > 0);
  const batch = rest.slice(0, SHARED_TOOL_FILES_MAX);
  const left = rest.length - batch.length;
  return {
    batch,
    more: left === 0 ? {} : { left, after: named(pathOf(batch.at(-1)!)) },
  };
};

/**
 * `shared_restore`, `shared_rm` and `shared_archive` over `changing`, which runs each in the
 * workspace's store worker once a listing has logged what the folder holds. Each step is in an
 * order that loses no bytes if the next never runs.
 *
 * A delete or an archive of a file at version S: keep S's body in the store, flushed to disk, or
 * leave the file; log the tombstone, in a commit that is on disk before the next step; let the
 * tree move the file to the trash, which it does only if the file it takes hashes to S. A file
 * that turns out to be another is put back, and the log gets S's entry again.
 *
 * A restore of version T over the current version C: find T's body, in the store or as a copy of
 * the trash's; keep C's body in the store, flushed; let the tree replace the file, which it does
 * only if the file it takes out hashes to C, and by a link that can't land on another file;
 * log the restore.
 *
 * A file a step took out and couldn't put back, because another writer took the name meanwhile,
 * is kept in the store under the hash its bytes have and logged as a version of its own.
 *
 * A call tries at most `SHARED_TOOL_FILES_MAX` files, in path order past `after`, and says how to
 * go on.
 */
export const sharedWrites = (deps: {
  readonly changing: Changing;
  readonly pathOf: (input: string) => Effect.Effect<string, SharedRefused>;
  readonly prefixOf: (input: string) => Effect.Effect<string, SharedRefused>;
  readonly under: (prefix: string) => (path: string) => boolean;
  readonly keepMs: number;
  readonly archiveKeepMs: number;
  /** The most bytes an answer takes as UTF-8 JSON. */
  readonly bytesMax: number;
}) => {
  const afterOf = (after: string | undefined) =>
    after === undefined ? Effect.succeed(undefined) : deps.pathOf(after);

  const restore = (thread: Thread, target: SharedRestoreTarget) =>
    deps.changing(thread, (access, workspaceId) =>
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
                  ? `${shortly(path)} has no history in the shared folder's log.`
                  : `${shortly(path)} is there now: name the version to put back (\`shared_history\` lists them).`
                : `${shortly(path)} has no version ${target.version}: \`shared_history\` lists its versions.`,
            );
          if (chosen.sha256 === undefined)
            return yield* refuse(
              `Version ${chosen.seq} of ${shortly(path)} is a delete: name a version with a body.`,
            );
          const done = yield* restoreOne(access, thread, chosen, now);
          if (done.why !== undefined)
            return yield* refuse(
              `${shortly(path)} wasn't restored: ${done.why}.${done.note === undefined ? "" : ` Also, ${done.note}.`}`,
            );
          return { restored: [{ path: named(path), version: chosen.seq }] };
        }
        const prefix = yield* deps.prefixOf(target.prefix);
        const after = yield* afterOf(target.after);
        const bodies = yield* access.log.lastBodies(workspaceId).pipe(Effect.orDie);
        const archived = yield* restorableArchives(
          access,
          bodies,
          deps.under(prefix),
          (at) => at + deps.archiveKeepMs,
          now,
        );
        const { batch, more } = batchOf(archived, ({ entry }) => entry.path, after);
        if (batch.length === 0)
          return yield* refuse(
            `Nothing restorable is archived under ${shortly(prefix)}${after === undefined ? "" : " past that path"}: \`shared_ls {archived: true}\` lists what is.`,
          );
        const restored: string[] = [];
        const skipped: Array<{ path: string; why: string }> = [];
        for (const { entry, body } of batch) {
          const done = yield* restoreOne(access, thread, body, now);
          if (done.why === undefined) restored.push(named(entry.path));
          else
            skipped.push({
              path: named(entry.path),
              why: done.note === undefined ? done.why : `${done.why}; ${done.note}`,
            });
        }
        return answerWithinBytes(
          { restored: restored.length, ...more },
          { paths: restored.slice(0, NAMED_MOST), skipped: skipped.slice(0, NAMED_MOST) },
          deps.bytesMax,
        );
      }),
    );

  const takeOut = (
    thread: Thread,
    pick: (latest: ReadonlyMap<string, SharedVersion>) => {
      readonly found: ReadonlyArray<SharedVersion>;
      readonly missing: ReadonlyArray<string>;
      readonly more: { readonly left?: number; readonly after?: string };
    },
    cause: Extract<SharedCause, "rm" | "archive">,
  ) =>
    mayTakeOut(thread)
      ? deps.changing(thread, (access) =>
          Effect.gen(function* () {
            const { found, missing, more } = pick(access.latest);
            if (found.length === 0)
              return yield* refuse(
                missing.length === 0
                  ? "Nothing there to take out of the shared folder."
                  : `Not in the shared folder: ${missing.slice(0, NAMED_IN_A_REFUSAL).map(shortly).join(", ")}${missing.length > NAMED_IN_A_REFUSAL ? ` and ${missing.length - NAMED_IN_A_REFUSAL} more` : ""}.`,
              );
            const now = yield* Clock.currentTimeMillis;
            const taken: string[] = [];
            const skipped: Array<{ path: string; why: string }> = [];
            for (const entry of found) {
              const path = entry.path;
              const sha256 = entry.sha256!;
              const kept = yield* access.writes.keepFrom(sha256, path);
              if (kept !== "kept") {
                skipped.push({
                  path: named(path),
                  why: `${whyNotKept(kept, "a copy to restore it from")}, so it was left`,
                });
                continue;
              }
              const logged = yield* access.writes
                .append([
                  {
                    path,
                    sha256: undefined,
                    size: 0,
                    at: now,
                    hostId: undefined,
                    threadId: thread.id,
                    conflict: false,
                    refused: false,
                    kept: false,
                    cause,
                  },
                ])
                .pipe(Effect.orDie);
              if (!logged) return yield* refuse("The workspace is gone.");
              const removed = yield* access.tree
                .remove(path, sha256)
                .pipe(
                  Effect.catchCause((failed) =>
                    Effect.logWarning("shared folder: a tool couldn't take a file out").pipe(
                      Effect.annotateLogs({ path, cause: String(failed) }),
                      Effect.as({ removed: false as const, failed: whyNotWritten(failed) }),
                    ),
                  ),
                );
              if (removed.removed) {
                taken.push(named(path));
                continue;
              }
              const left = "displaced" in removed ? removed.displaced : undefined;
              if (left === undefined) {
                yield* access.writes.append([asItWas(entry)]).pipe(Effect.orDie);
                skipped.push({
                  path: named(path),
                  why:
                    "failed" in removed
                      ? `${removed.failed}, so it was left`
                      : "it changed meanwhile, so it was left; look again and retry",
                });
                continue;
              }
              skipped.push({
                path: named(path),
                why: `it changed meanwhile, so it was left; ${yield* keepAndLogLeft(access, path, left, now)}`,
              });
            }
            return answerWithinBytes(
              {
                [cause === "rm" ? "deleted" : "archived"]: taken.length,
                ...more,
                ...(taken.length === 0
                  ? {}
                  : {
                      restorableAtMostUntil: iso(
                        now + (cause === "archive" ? deps.archiveKeepMs : deps.keepMs),
                      ),
                    }),
              },
              {
                paths: taken.slice(0, NAMED_MOST),
                skipped: skipped.slice(0, NAMED_MOST),
                notFound: missing.slice(0, NAMED_MOST).map(named),
              },
              deps.bytesMax,
            );
          }),
        )
      : Effect.fail(
          refuse("Only the workspace's orchestrator deletes or archives in the shared folder."),
        );

  const livePrefix =
    (prefix: string, after: string | undefined) => (latest: ReadonlyMap<string, SharedVersion>) => {
      const inPrefix = deps.under(prefix);
      const live = [...latest.values()]
        .filter((entry) => entry.sha256 !== undefined && inPrefix(entry.path))
        .toSorted((a, b) => byPath(a.path, b.path));
      const { batch, more } = batchOf(live, (entry) => entry.path, after);
      return { found: batch, missing: batch.length === 0 ? [prefix] : [], more };
    };

  const prefixAndAfter = (prefix: string, after: string | undefined) =>
    Effect.all([deps.prefixOf(prefix), afterOf(after)]);

  const remove = (thread: Thread, target: SharedRemoveTarget) =>
    "prefix" in target
      ? prefixAndAfter(target.prefix, target.after).pipe(
          Effect.flatMap(([prefix, after]) => takeOut(thread, livePrefix(prefix, after), "rm")),
        )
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
                return { found: found.slice(0, SHARED_TOOL_FILES_MAX), missing, more: {} };
              },
              "rm",
            ),
          ),
        );

  const archive = (thread: Thread, target: { readonly prefix: string; readonly after?: string }) =>
    prefixAndAfter(target.prefix, target.after).pipe(
      Effect.flatMap(([prefix, after]) => takeOut(thread, livePrefix(prefix, after), "archive")),
    );

  return { restore, remove, archive };
};
