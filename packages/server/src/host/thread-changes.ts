import {
  effectiveCheckout,
  type HostId,
  hostOf,
  isCredentialPath,
  isLocalHost,
  type SavedDiff,
  type Thread,
  ThreadChanges,
  type ThreadChangesFolder,
  THREAD_CHANGES_VERSION,
} from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { changesKey, type ObjectStoreShape } from "../embedding/object-store.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";
import { repositoryOfIdentity } from "./repos.ts";
import type { HeardChanges, StopMarks } from "./stop-marks.ts";
import { checkoutsOf } from "./stop-prepare.ts";

/** The patches one thread's record holds at most, its own folder's first. */
export const CHANGES_PATCH_BYTES = 2 * 2 ** 20;
/** The most folders one thread's record holds. */
export const CHANGES_FOLDERS_MAX = 16;

const CUT = "Some files are listed without their changes.";

export interface ThreadChangesDeps {
  readonly stops: Pick<StopMarks, "onChanges">;
  readonly store: Pick<ThreadStore["Service"], "getThread">;
  readonly objects: Pick<ObjectStoreShape, "on" | "read" | "write">;
}

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(ThreadChanges));

/** The record as the object store holds it; undefined for none, or one this Gram can't read. */
export const readThreadChanges = (
  objects: Pick<ObjectStoreShape, "read">,
  threadId: Thread["id"],
) =>
  objects
    .read(changesKey(threadId))
    .pipe(
      Effect.map((text) => (text === undefined ? undefined : Option.getOrUndefined(decode(text)))),
    );

/**
 * The diff behind the thread's last save, read back from the object store: what this Gram no longer
 * holds once it restarted. Only while the record is of the very commit it remembers having kept.
 */
export const storedDiffOf = (
  objects: Pick<ObjectStoreShape, "read">,
  stops: Pick<StopMarks, "keptOf">,
  thread: Thread,
): Effect.Effect<SavedDiff | undefined> =>
  Effect.gen(function* () {
    const kept = (path: string, id: HostId) => stops.keptOf(id, thread.id, path)?.commit;
    const folders = foldersOf(thread);
    if (!folders.some(({ path, hostId }) => kept(path, hostId) !== undefined)) return undefined;
    const record = yield* readThreadChanges(objects, thread.id);
    for (const { path, hostId } of folders) {
      const commit = kept(path, hostId);
      const found = record?.folders.find((each) => each.path === path && each.commit === commit);
      if (found === undefined) continue;
      const { base, files, uncommitted, note } = found;
      return {
        ...(base === undefined ? {} : { base }),
        files,
        uncommitted,
        ...(note === undefined ? {} : { note }),
      };
    }
    return undefined;
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("couldn't read a thread's changes from the object store").pipe(
        Effect.annotateLogs({ threadId: thread.id, error: error.message }),
        Effect.as(undefined),
      ),
    ),
  );

const foldersOf = (thread: Thread) => {
  const main = effectiveCheckout(thread).path;
  const found = new Map<
    string,
    { readonly path: string; readonly hostId: HostId; readonly repository: string | undefined }
  >();
  for (const checkout of checkoutsOf(thread)) {
    if (isLocalHost(checkout) || found.has(checkout.path)) continue;
    found.set(checkout.path, {
      path: checkout.path,
      hostId: hostOf(checkout),
      repository:
        checkout.cloneIdentity === undefined
          ? undefined
          : repositoryOfIdentity(checkout.cloneIdentity),
    });
  }
  return [...found.values()]
    .toSorted((a, b) => Number(b.path === main) - Number(a.path === main))
    .slice(0, CHANGES_FOLDERS_MAX);
};

const secret = (file: SavedDiff["files"][number]) =>
  file.patch !== "" &&
  (isCredentialPath(file.path) || (file.oldPath !== undefined && isCredentialPath(file.oldPath)));

const withoutSecrets = (saved: SavedDiff): SavedDiff =>
  saved.files.some(secret)
    ? {
        ...saved,
        files: saved.files.map((file) => (secret(file) ? { ...file, patch: "" } : file)),
        note: saved.note ?? CUT,
      }
    : saved;

const within = (
  folders: ReadonlyArray<ThreadChangesFolder>,
): ReadonlyArray<ThreadChangesFolder> => {
  let left = CHANGES_PATCH_BYTES;
  return folders.map((folder) => {
    const bytes = folder.files.reduce((sum, file) => sum + Buffer.byteLength(file.patch), 0);
    if (bytes <= left) {
      left -= bytes;
      return folder;
    }
    return {
      ...folder,
      files: folder.files.map((file) =>
        file.patch === "" ? file : { ...file, patch: "", tooLarge: true },
      ),
      note: folder.note ?? CUT,
    };
  });
};

/**
 * Keeps what a thread's folders on other machines changed in the deployment's object store, each
 * time a machine says so: after a turn, while a long one runs, and as the machine is readied to
 * stop. One record per thread, replaced whole; a folder its machine said nothing of this time
 * stays as it was recorded, and one the thread no longer has goes.
 */
export const startThreadChanges = (
  deps: ThreadChangesDeps,
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    const pending = yield* Queue.unbounded<HeardChanges>();
    const off = deps.stops.onChanges((heard) => void Queue.offerUnsafe(pending, heard));
    yield* Effect.addFinalizer(() => Effect.sync(off));

    const record = (heard: HeardChanges) =>
      Effect.gen(function* () {
        if (!(yield* deps.objects.on)) return;
        const thread = yield* deps.store.getThread(heard.threadId).pipe(Effect.option);
        if (thread._tag === "None") return;
        const places = foldersOf(thread.value);
        const fresh = new Map(heard.folders.map((folder) => [folder.cwd, folder]));
        const before = places.every(({ path }) => fresh.has(path))
          ? undefined
          : yield* readThreadChanges(deps.objects, heard.threadId);
        const folders = places.flatMap(({ path, repository }): Array<ThreadChangesFolder> => {
          const said = fresh.get(path);
          if (said === undefined) return before?.folders.filter((each) => each.path === path) ?? [];
          return [
            {
              path,
              ...(repository === undefined ? {} : { repository }),
              ...(said.branch === undefined ? {} : { branch: said.branch }),
              commit: said.commit,
              pushed: said.pushed,
              at: said.at,
              ...withoutSecrets(said.saved),
            },
          ];
        });
        if (folders.length === 0) return;
        const kept: ThreadChanges = { version: THREAD_CHANGES_VERSION, folders: within(folders) };
        yield* deps.objects.write(changesKey(heard.threadId), JSON.stringify(kept));
      }).pipe(
        Effect.retry({ schedule: Schedule.exponential("1 second"), times: 3 }),
        Effect.catchCause((cause) =>
          Effect.logWarning("couldn't keep a thread's changes in the object store").pipe(
            Effect.annotateLogs({ threadId: heard.threadId, cause: Cause.pretty(cause) }),
          ),
        ),
      );

    yield* Queue.take(pending).pipe(Effect.flatMap(record), Effect.forever, Effect.forkScoped);
  });
