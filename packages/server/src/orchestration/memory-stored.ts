import { FsError, type MemoryWrite, NotFound } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { createHash, randomUUID } from "node:crypto";
import { makeKeyedLock } from "../git/keyed-lock.ts";
import { redactText } from "../logging/redact.ts";
import {
  byPath,
  capForDiff,
  capProblem,
  checkMemorySet,
  FIRST_VERSION,
  guarded,
  MEMORY_INDEX,
  MEMORY_INDEX_TEMPLATE,
  MEMORY_MAX_FILES,
  MEMORY_VERSIONS_KEEP,
  type MemoryChangeOptions,
  type MemoryError,
  type MemoryFile,
  memoryRevision,
  type MemorySetFile,
  type MemorySnapshot,
  memorySnapshotDigest,
  type OrchestrationMemoryShape,
  VERSION,
  versionMissing,
} from "./memory.ts";
import {
  changedSince,
  heldToRemover,
  heldToWriter,
  keptFromWorkerReads,
  memoryFull,
  movedOn,
  nextVersion,
  refuse,
  workerMayChange,
} from "./memory-writer.ts";
import { workerReadProblem, workerSees } from "./memory-filter.ts";
import { adoptionNote, type MemoryVersionSource } from "./memory-versions.ts";

/** One note as a store keeps it. */
export interface StoredFile extends MemorySetFile {
  /** Epoch ms. */
  readonly modifiedAt: number;
}

/** What is kept of a version beside its files. */
export interface StoredVersionNote {
  readonly version: string;
  /** Epoch ms. */
  readonly adoptedAt: number;
  readonly basedOn?: string | undefined;
  readonly source?: MemoryVersionSource | undefined;
}

/** A workspace's memory now: the current version whole, and which versions are kept. */
export interface StoredMemory {
  /** Changes with every change, whoever makes it. Named by whoever made the change. */
  readonly revision: string;
  readonly version: string;
  readonly files: ReadonlyArray<StoredFile>;
  /** Every kept version, the current one included. */
  readonly versions: ReadonlyArray<StoredVersionNote & { readonly files: number }>;
}

/** A text a note held before it was changed. */
export interface ReplacedText extends MemorySetFile {
  /** When it was replaced, epoch ms. */
  readonly at: number;
}

/** A version carried over whole from another store. */
export interface CarriedVersion extends StoredVersionNote {
  readonly files: ReadonlyArray<StoredFile>;
  readonly history: ReadonlyArray<ReplacedText>;
}

/**
 * What a change does. `set` writes one note of the current version and `remove` deletes one, each
 * keeping the text that was there. `adopt` adds a version, makes it the current one and deletes
 * those in `drop`. `restore` makes a kept version the current one.
 */
export type StoredOperation =
  | { readonly set: MemorySetFile }
  | { readonly remove: string }
  | {
      readonly adopt: StoredVersionNote & {
        readonly files: ReadonlyArray<MemorySetFile>;
        readonly drop: ReadonlyArray<string>;
      };
    }
  | { readonly restore: string };

/** One change, made only if memory is still at `expect` (`null`: there is none yet). */
export type StoredChange = StoredOperation & {
  readonly expect: string | null;
  /** The revision memory has once this is made. */
  readonly revision: string;
  /** Epoch ms. */
  readonly at: number;
};

/** The store gave no usable answer. `refused` when it answered, and nothing was changed. */
export class MemoryStoreFailed extends Data.TaggedError("MemoryStoreFailed")<{
  readonly message: string;
  readonly refused: boolean;
}> {}

/** Where memory is kept when it isn't this server's disk. */
export interface MemoryStore {
  /** A workspace's memory, `undefined` when there is none, or `unchanged` since `known`. */
  load(
    workspaceId: string,
    known: string | undefined,
  ): Effect.Effect<StoredMemory | "unchanged" | undefined, MemoryStoreFailed>;
  /** One kept version's files, or `undefined` when it isn't kept. */
  version(
    workspaceId: string,
    version: string,
  ): Effect.Effect<ReadonlyArray<StoredFile> | undefined, MemoryStoreFailed>;
  /**
   * Keeps a version of a workspace that has no memory in the store yet, replacing what an earlier
   * try left of it. Nothing shows it until a `restore` names the current one. `conflict` once the
   * workspace has memory.
   */
  carry(
    workspaceId: string,
    version: CarriedVersion,
  ): Effect.Effect<"done" | "conflict", MemoryStoreFailed>;
  /** Makes one change whole or not at all, and answers with memory after it. */
  change(
    workspaceId: string,
    change: StoredChange,
  ): Effect.Effect<StoredMemory | "conflict", MemoryStoreFailed>;
}

/** What a workspace has on this server's disk, to carry over. */
export interface MemoryToCarry {
  readonly current: string;
  readonly versions: ReadonlyArray<CarriedVersion>;
}

const TRIES = 3;
const RETRY_SCHEDULE = Schedule.exponential("200 millis");
const ROUNDS_WHEN_OVERTAKEN = 8;
const LAST_COPY_FOR_MS = 15_000;

const unreachable = (error: MemoryStoreFailed) =>
  new FsError({ path: "", message: `Memory can't be reached right now. ${error.message}` });

const unsure = new FsError({
  path: "",
  message:
    "Memory stopped answering while this was being saved, so it may or may not have been. Read it again before you try once more.",
});

const overtaken = new FsError({
  path: "",
  message: "Memory kept changing while this was being saved. Nothing was written; try again.",
});

const missingFile = (path: string) =>
  new NotFound({ entity: "file", id: path, message: `No memory file ${path}` });

const bytesOfText = (text: string): number => Buffer.byteLength(text, "utf8");

const fileOf = (memory: StoredMemory | undefined, path: string): string | undefined =>
  memory?.files.find((file) => file.path === path)?.content;

const listed = (file: StoredFile): MemoryFile => ({
  path: file.path,
  bytes: bytesOfText(file.content),
  modifiedAt: file.modifiedAt,
});

const snapshotOf = (memory: StoredMemory | undefined): MemorySnapshot => ({
  version: memory?.version ?? "",
  files: Object.fromEntries(
    (memory?.files ?? []).map(({ path, content }) => [
      path,
      {
        sha256: createHash("sha256").update(content, "utf8").digest("hex"),
        bytes: bytesOfText(content),
      },
    ]),
  ),
});

const foldersOf = (key: string): ReadonlyArray<string> => {
  const segments = key.split("/");
  return segments.slice(1).map((_segment, i) => segments.slice(0, i + 1).join("/"));
};

const clashProblem = (path: string, files: ReadonlyArray<StoredFile>): string | undefined => {
  const key = path.normalize("NFC").toLowerCase();
  const folders = foldersOf(key);
  for (const file of files) {
    const other = file.path.normalize("NFC").toLowerCase();
    if (other === key) return `${path} and ${file.path} differ only in case`;
    if (foldersOf(other).includes(key)) return `${path} is a folder`;
    if (folders.includes(other)) return `${file.path} is a file, not a folder`;
  }
  return undefined;
};

interface Planned<A> {
  readonly operation: StoredOperation | undefined;
  readonly result: A;
}

const retried = <A>(ask: Effect.Effect<A, MemoryStoreFailed>) =>
  ask.pipe(
    Effect.retry({
      times: TRIES - 1,
      while: (error) => !error.refused,
      schedule: RETRY_SCHEDULE,
    }),
  );

/**
 * Memory kept in `store`, under the rules memory on the disk has. A change is worked out from what
 * the store holds and saved only if that is still what it holds; otherwise it is worked out again,
 * so someone changing memory elsewhere at the same time is never overwritten. What `carried` finds
 * on this server's disk moves to the store the first time a workspace with none there is used.
 */
export const memoryInStore = (
  store: MemoryStore,
  carried: (workspaceId: string) => Effect.Effect<MemoryToCarry | undefined, MemoryError>,
): OrchestrationMemoryShape => {
  const locks = makeKeyedLock<string>();
  const last = new Map<string, StoredMemory>();
  let awayUntil = 0;

  const loadFrom = (
    workspaceId: string,
  ): Effect.Effect<StoredMemory | undefined, MemoryStoreFailed> =>
    Effect.gen(function* () {
      const known = last.get(workspaceId);
      const found = yield* retried(store.load(workspaceId, known?.revision));
      awayUntil = 0;
      if (found === "unchanged") return known;
      if (found === undefined) last.delete(workspaceId);
      else last.set(workspaceId, found);
      return found;
    });

  const send = (
    workspaceId: string,
    change: StoredChange,
  ): Effect.Effect<StoredMemory | "conflict", FsError> =>
    Effect.gen(function* () {
      for (let tried = 1; ; tried++) {
        const answer = yield* Effect.result(store.change(workspaceId, change));
        if (answer._tag === "Success" && answer.success !== "conflict") {
          last.set(workspaceId, answer.success);
          return answer.success;
        }
        if (answer._tag === "Failure" && answer.failure.refused)
          return yield* unreachable(answer.failure);
        const now = yield* loadFrom(workspaceId).pipe(Effect.mapError(() => unsure));
        if (now?.revision === change.revision) return now;
        if (answer._tag === "Success") return tried === 1 ? "conflict" : yield* unsure;
        if ((now?.revision ?? null) !== change.expect) return yield* unsure;
        if (tried >= TRIES) return yield* unreachable(answer.failure);
      }
    });

  const carryOver = (workspaceId: string): Effect.Effect<StoredMemory | undefined, MemoryError> =>
    Effect.gen(function* () {
      const there = yield* loadFrom(workspaceId).pipe(Effect.mapError(unreachable));
      if (there !== undefined) return there;
      const found = yield* carried(workspaceId);
      if (found === undefined) return undefined;
      for (const version of found.versions) {
        const kept = yield* retried(store.carry(workspaceId, version)).pipe(
          Effect.mapError(unreachable),
        );
        if (kept === "conflict")
          return yield* loadFrom(workspaceId).pipe(Effect.mapError(unreachable));
      }
      const made = yield* send(workspaceId, {
        restore: found.current,
        expect: null,
        revision: randomUUID(),
        at: yield* Clock.currentTimeMillis,
      });
      if (made === "conflict")
        return yield* loadFrom(workspaceId).pipe(Effect.mapError(unreachable));
      yield* Effect.logInfo("memory moved from this server's disk to its store").pipe(
        Effect.annotateLogs({ workspaceId, versions: found.versions.length }),
      );
      return made;
    });

  const fresh = (workspaceId: string) =>
    loadFrom(workspaceId).pipe(
      Effect.mapError(unreachable),
      Effect.flatMap((found) =>
        found === undefined
          ? locks.withLock(`carry:${workspaceId}`, carryOver(workspaceId))
          : Effect.succeed(found),
      ),
    );

  const seenOrLastCopy = (workspaceId: string) =>
    Effect.gen(function* () {
      const known = last.get(workspaceId);
      if (known === undefined) return yield* fresh(workspaceId);
      if ((yield* Clock.currentTimeMillis) < awayUntil) return known;
      const found = yield* Effect.result(store.load(workspaceId, known.revision));
      if (found._tag === "Success" && found.success !== undefined) {
        if (found.success === "unchanged") return known;
        last.set(workspaceId, found.success);
        return found.success;
      }
      if (found._tag === "Success") return yield* fresh(workspaceId);
      awayUntil = (yield* Clock.currentTimeMillis) + LAST_COPY_FOR_MS;
      yield* Effect.logWarning("memory read from the last copy", found.failure.message).pipe(
        Effect.annotateLogs({ workspaceId }),
      );
      return last.get(workspaceId) ?? known;
    });

  const changing = <A, E>(
    workspaceId: string,
    plan: (memory: StoredMemory | undefined) => Effect.Effect<Planned<A>, MemoryError | E>,
  ): Effect.Effect<A, MemoryError | E> =>
    locks.withLock(
      workspaceId,
      Effect.gen(function* () {
        for (let round = 0; round < ROUNDS_WHEN_OVERTAKEN; round++) {
          const memory = yield* fresh(workspaceId);
          const { operation, result } = yield* plan(memory);
          if (operation === undefined) return result;
          const made = yield* send(workspaceId, {
            ...operation,
            expect: memory?.revision ?? null,
            revision: randomUUID(),
            at: yield* Clock.currentTimeMillis,
          });
          if (made !== "conflict") return result;
        }
        return yield* overtaken;
      }),
    );

  const initialised = (workspaceId: string): Effect.Effect<void, MemoryError> =>
    changing(workspaceId, (memory) =>
      Effect.map(Clock.currentTimeMillis, (now) => ({
        operation:
          memory !== undefined
            ? undefined
            : {
                adopt: {
                  version: FIRST_VERSION,
                  adoptedAt: now,
                  files: [{ path: MEMORY_INDEX, content: MEMORY_INDEX_TEMPLATE }],
                  drop: [],
                },
              },
        result: undefined,
      })),
    );

  const filesOf = (workspaceId: string, version: string) =>
    Effect.gen(function* () {
      if (!VERSION.test(version))
        return yield* refuse("A memory version is four digits, e.g. 0007");
      const memory = yield* seenOrLastCopy(workspaceId);
      if (memory?.version === version) return memory.files;
      if (memory?.versions.some((kept) => kept.version === version) !== true)
        return yield* versionMissing(version);
      const files = yield* retried(store.version(workspaceId, version)).pipe(
        Effect.mapError(unreachable),
      );
      return files ?? (yield* versionMissing(version));
    });

  const writing = <A, E>(
    workspaceId: string,
    path: string,
    change: (
      current: string | undefined,
    ) => Effect.Effect<{ readonly content: string; readonly result: A }, E>,
    options?: MemoryChangeOptions,
  ) =>
    Effect.gen(function* () {
      if (options?.asWorker === true) yield* workerMayChange(path, undefined);
      yield* initialised(workspaceId);
      return yield* changing(workspaceId, (memory) =>
        Effect.gen(function* () {
          const raw = fileOf(memory, path);
          if (options?.asWorker === true && raw !== undefined) yield* workerMayChange(path, raw);
          const current = raw === undefined ? undefined : redactText(raw);
          const { content, result } = yield* change(current);
          const after = redactText(yield* heldToWriter(path, current, content, options));
          const bytes = bytesOfText(after);
          const tooBig = capProblem(path, bytes);
          if (tooBig !== undefined) return yield* refuse(tooBig);
          if (raw === undefined) {
            const files = memory?.files ?? [];
            const clash = clashProblem(path, files);
            if (clash !== undefined) return yield* refuse(clash);
            if (files.length >= MEMORY_MAX_FILES) return yield* memoryFull(files.length);
          }
          const write: MemoryWrite = {
            path,
            action: "write",
            ...(current === undefined ? {} : { before: capForDiff(current) }),
            after: capForDiff(after),
            bytes,
          };
          return {
            operation: raw === after ? undefined : { set: { path, content: after } },
            result: { write, result, revision: memoryRevision(redactText(after)) },
          };
        }),
      );
    });

  return {
    init: (workspaceId) => guarded(workspaceId, undefined, () => initialised(workspaceId)),

    list: (workspaceId) =>
      guarded(workspaceId, undefined, () =>
        Effect.map(seenOrLastCopy(workspaceId), (memory) =>
          (memory?.files ?? []).map(listed).toSorted(byPath),
        ),
      ),

    read: (workspaceId, path) =>
      guarded(workspaceId, path, () =>
        Effect.gen(function* () {
          const text = fileOf(yield* seenOrLastCopy(workspaceId), path);
          return text === undefined ? yield* missingFile(path) : redactText(text);
        }),
      ),

    listForWorker: (workspaceId) =>
      guarded(workspaceId, undefined, () =>
        Effect.map(seenOrLastCopy(workspaceId), (memory) => {
          const files: Array<MemoryFile> = [];
          const withheld: Array<{ readonly path: string; readonly reason: string }> = [];
          for (const file of (memory?.files ?? []).toSorted(byPath)) {
            const sight = workerSees(file.path, file.content);
            if (sight.withheld !== undefined)
              withheld.push({ path: file.path, reason: sight.withheld });
            if (sight.shown !== undefined) files.push(listed(file));
          }
          return { files, withheld };
        }),
      ),

    readForWorker: (workspaceId, path) =>
      guarded(workspaceId, path, () =>
        Effect.gen(function* () {
          const text = fileOf(yield* seenOrLastCopy(workspaceId), path);
          if (text === undefined) return yield* missingFile(path);
          const sight = workerSees(path, text);
          if (sight.shown !== undefined) return redactText(sight.shown);
          if (sight.withheld === undefined) return yield* missingFile(path);
          return yield* refuse(keptFromWorkerReads(path, sight.withheld));
        }),
      ),

    workerProblem: (workspaceId, path) =>
      guarded(workspaceId, path, () =>
        Effect.gen(function* () {
          const named = workerReadProblem(path);
          if (named !== undefined) return `Workers can't read this file: ${named.reason}`;
          const text = fileOf(yield* seenOrLastCopy(workspaceId), path);
          return text === undefined ? undefined : workerSees(path, text).note;
        }),
      ),

    index: (workspaceId) =>
      guarded(workspaceId, undefined, () =>
        Effect.map(seenOrLastCopy(workspaceId), (memory) =>
          redactText(fileOf(memory, MEMORY_INDEX) ?? ""),
        ),
      ),

    write: (workspaceId, path, content) =>
      guarded(workspaceId, path, () =>
        Effect.map(
          writing(workspaceId, path, () => Effect.succeed({ content, result: undefined })),
          ({ write }) => write,
        ),
      ),

    modify: (workspaceId, path, change, options) =>
      guarded(workspaceId, path, () => writing(workspaceId, path, change, options)),

    remove: (workspaceId, path, options) =>
      guarded(workspaceId, path, () =>
        changing(workspaceId, (memory) =>
          Effect.gen(function* () {
            if (options?.asWorker === true) yield* workerMayChange(path, undefined);
            if (memory === undefined) return yield* refuse("This workspace has no memory yet");
            const before = fileOf(memory, path);
            if (before === undefined) return yield* missingFile(path);
            yield* heldToRemover(path, before, options);
            const text = redactText(before);
            if (options?.check !== undefined) yield* options.check(text);
            const write: MemoryWrite = {
              path,
              action: "delete",
              before: capForDiff(text),
              bytes: 0,
            };
            return { operation: { remove: path }, result: write };
          }),
        ),
      ),

    currentVersion: (workspaceId) =>
      guarded(workspaceId, undefined, () =>
        Effect.flatMap(seenOrLastCopy(workspaceId), (memory) =>
          memory === undefined
            ? Effect.fail(refuse("This workspace has no memory yet"))
            : Effect.succeed(memory.version),
        ),
      ),

    root: (workspaceId) =>
      guarded(workspaceId, undefined, () =>
        Effect.fail(refuse("This workspace's memory isn't kept in a folder on this server")),
      ),

    versions: (workspaceId) =>
      guarded(workspaceId, undefined, () =>
        Effect.map(seenOrLastCopy(workspaceId), (memory) =>
          (memory?.versions ?? [])
            .map((kept) => ({ ...kept, current: kept.version === memory?.version }))
            .toSorted((a, b) => (a.version < b.version ? -1 : 1)),
        ),
      ),

    readVersion: (workspaceId, version, path) =>
      guarded(workspaceId, path, () =>
        Effect.gen(function* () {
          const files = yield* filesOf(workspaceId, version);
          const text = files.find((file) => file.path === path)?.content;
          return text === undefined ? yield* missingFile(path) : redactText(text);
        }),
      ),

    snapshot: (workspaceId) =>
      guarded(workspaceId, undefined, () => Effect.map(seenOrLastCopy(workspaceId), snapshotOf)),

    adopt: (workspaceId, files, options) =>
      guarded(workspaceId, undefined, () =>
        Effect.gen(function* () {
          const checked = checkMemorySet(files);
          if (!checked.ok) return yield* refuse(checked.problem);
          return yield* changing(workspaceId, (memory) =>
            Effect.gen(function* () {
              const current = memory?.version;
              if (options !== undefined && options.basedOn !== (current ?? ""))
                return yield* movedOn(current, options.basedOn);
              if (
                options?.basedOnDigest !== undefined &&
                memorySnapshotDigest(snapshotOf(memory)) !== options.basedOnDigest
              )
                return yield* changedSince();
              const names = (memory?.versions ?? []).map((kept) => kept.version).toSorted();
              const version = yield* nextVersion(names.at(-1) ?? "0000");
              const now = yield* Clock.currentTimeMillis;
              return {
                operation: {
                  adopt: {
                    version,
                    ...adoptionNote(now, current, options?.source),
                    files: checked.files,
                    drop: names.slice(0, Math.max(0, names.length - MEMORY_VERSIONS_KEEP)),
                  },
                },
                result: version,
              };
            }),
          );
        }),
      ),

    restore: (workspaceId, version) =>
      guarded(workspaceId, undefined, () =>
        changing(workspaceId, (memory) =>
          Effect.gen(function* () {
            if (!VERSION.test(version))
              return yield* refuse("A memory version is four digits, e.g. 0007");
            if (memory?.versions.some((kept) => kept.version === version) !== true)
              return yield* versionMissing(version);
            return {
              operation: memory.version === version ? undefined : { restore: version },
              result: undefined,
            };
          }),
        ),
      ),
  };
};
