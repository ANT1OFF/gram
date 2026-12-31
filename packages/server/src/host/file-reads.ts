import {
  type FileImage,
  type FsFile,
  type FsResolveResult,
  InvalidState,
  isCredentialPath,
  MAX_ATTACHMENT_BYTES,
  type NotFound,
  type ThreadId,
} from "@gram/contracts";
import {
  HOST_FILE_PART_BYTES,
  type HostFetchedFile,
  type HostFilePart,
} from "@gram/contracts/host";
import { Proc, type ProcShape, realPath } from "@gram/git";
import type { FileHandle } from "node:fs/promises";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { sanitizeAttachmentName } from "../attachments/attachments.ts";
import { expandHome } from "../fs/folders.ts";
import {
  openOutside,
  previewTarget,
  readFilePreview,
  readPreview,
  readUpTo,
  resolveFileRefs,
  resolveScopedIn,
} from "../fs/files.ts";
import { readImage } from "../fs/images.ts";
import { refuseSecretNow } from "../fs/secret-paths.ts";
import { makeVocabularySourcesCache } from "../fs/vocabulary.ts";
import { DAY_MS } from "../zone-time.ts";

/** What lets a preview outside a thread's folders through, as the control plane decided it. */
export interface OutsideAllowed {
  readonly allowed: boolean;
  readonly refusal: string;
}

/** What dictation reads from a checkout, its thread titles aside. */
export interface HostVocabularySources {
  readonly symbols: ReadonlyArray<string>;
  readonly files: ReadonlyArray<string>;
  readonly branches: ReadonlyArray<string>;
}

/**
 * A machine's files read for a thread placed on it: scoping a path to the thread's folders and
 * reading what it names, on the machine itself, with the same link, containment and credential
 * rules this machine's own previews keep. Which paths outside the folders the thread's transcript
 * vouches for is the control plane's to say (`OutsideAllowed`), since the transcript is kept there.
 */
export interface HostFileReads {
  readonly scope: (
    path: string,
    roots: ReadonlyArray<string>,
  ) => Effect.Effect<string, NotFound | InvalidState>;
  readonly file: (
    path: string,
    roots: ReadonlyArray<string>,
    outside: OutsideAllowed,
    maxBytes: number,
  ) => Effect.Effect<FsFile, NotFound | InvalidState>;
  readonly image: (
    path: string,
    roots: ReadonlyArray<string>,
    outside: OutsideAllowed,
    maxBytes: number,
  ) => Effect.Effect<FileImage, NotFound | InvalidState>;
  /** `unchecked` holds the absolute paths in no root that weren't in `outside`. */
  readonly resolve: (
    paths: ReadonlyArray<string>,
    roots: ReadonlyArray<string>,
    outside: ReadonlyArray<string>,
  ) => Effect.Effect<
    { readonly files: FsResolveResult["files"]; readonly unchecked: ReadonlyArray<string> },
    InvalidState
  >;
  readonly vocabulary: (root: string) => Effect.Effect<HostVocabularySources, InvalidState>;
  readonly fetch: (
    path: string,
    cwd: string,
    maxBytes: number,
  ) => Effect.Effect<HostFetchedFile, NotFound | InvalidState>;
  /**
   * Up to `length` bytes of a file from `offset`, with its size and modification time, for a
   * control plane copying a thread's output off the machine. Absent from a host whose build
   * doesn't read one (`file-parts`).
   */
  readonly part?: (
    path: string,
    roots: ReadonlyArray<string>,
    outside: OutsideAllowed,
    offset: number,
    length: number,
    visibleOnly?: boolean,
  ) => Effect.Effect<HostFilePart, NotFound | InvalidState>;
  /**
   * Whether `part` opens a path inside `roots` only where its real path, as opened, is still
   * inside them (`file-parts-contained`), so no link swapped in after the check reaches out.
   */
  readonly partsContained?: true;
  /**
   * Whether `part` and `fetch` also refuse the host's own configured secret places
   * (`file-parts-secrets`): what Gram requires before it keeps a copy of a file from the machine.
   */
  readonly partsSecretsHeld?: true;
}

const gateOf = (outside: OutsideAllowed) => ({
  allows: Effect.succeed(outside.allowed),
  refusal: outside.refusal,
});

const megabytes = (bytes: number) => Math.max(1, Math.round(bytes / 2 ** 20));

const fetchFile = (
  path: string,
  cwd: string,
  maxBytes: number,
  secrets: ReadonlyArray<string> = [],
): Effect.Effect<HostFetchedFile, NotFound | InvalidState> =>
  Effect.gen(function* () {
    const target = resolve(cwd, expandHome(path.trim()));
    if (isCredentialPath(path) || isCredentialPath(target)) {
      return yield* new InvalidState({
        message: `Gram doesn't send files that may hold credentials: ${path}`,
      });
    }
    const handle = yield* openOutside(target, {}, () => true, { regularFile: true });
    yield* refuseSecretNow(handle, target, secrets);
    const tooLarge = new InvalidState({
      message: `${path} is over the ${megabytes(maxBytes)} MB a sent file may be`,
    });
    const info = yield* Effect.tryPromise({
      try: () => handle.stat(),
      catch: () => new InvalidState({ message: `Can't open ${path}` }),
    });
    if (info.size > maxBytes) return yield* tooLarge;
    const bytes = yield* Effect.tryPromise({
      try: () => readUpTo(handle, maxBytes + 1),
      catch: () => new InvalidState({ message: `Can't read ${path}` }),
    });
    if (bytes.length > maxBytes) return yield* tooLarge;
    return { path: target, size: bytes.length, data: bytes.toString("base64") };
  }).pipe(Effect.scoped);

const filePart = (
  path: string,
  roots: ReadonlyArray<string>,
  outside: OutsideAllowed,
  offset: number,
  length: number,
  secrets: ReadonlyArray<string> = [],
  visibleOnly = false,
): Effect.Effect<HostFilePart, NotFound | InvalidState> =>
  Effect.gen(function* () {
    const scoped = yield* previewTarget(path, roots, gateOf(outside));
    const realRoots = scoped.outside
      ? undefined
      : (yield* Effect.promise(() =>
          Promise.all(roots.map((root) => realPath(root).catch(() => undefined))),
        )).filter((root): root is string => root !== undefined);
    const handle = yield* openOutside(
      scoped.target,
      {},
      realRoots === undefined
        ? () => !visibleOnly
        : (real) =>
            realRoots.some((root) => {
              if (!real.startsWith(root.endsWith(sep) ? root : root + sep)) return false;
              return (
                !visibleOnly ||
                !real
                  .slice(root.length)
                  .split(sep)
                  .some((part) => part.startsWith("."))
              );
            }),
      { regularFile: true },
    );
    yield* refuseSecretNow(handle, scoped.target, secrets);
    const cant = new InvalidState({ message: `Can't read ${path}` });
    const info = yield* Effect.tryPromise({ try: () => handle.stat(), catch: () => cant });
    if (visibleOnly && info.nlink > 1) {
      return yield* new InvalidState({
        message: `${path} has another name too (a hard link), so Gram keeps no copy of it`,
      });
    }
    const wanted = Math.max(0, Math.min(length, HOST_FILE_PART_BYTES, info.size - offset));
    const bytes = Buffer.alloc(wanted);
    let filled = 0;
    while (filled < wanted) {
      const { bytesRead } = yield* Effect.tryPromise({
        try: () => handle.read(bytes, filled, wanted - filled, offset + filled),
        catch: () => cant,
      });
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return {
      path: scoped.target,
      size: info.size,
      mtime: Math.trunc(info.mtimeMs),
      data: bytes.subarray(0, filled).toString("base64"),
    };
  }).pipe(Effect.scoped);

/** This machine's own reads for a thread held to its folder: `part`, with no path outside its roots. */
export const ownFolderReads: Required<Pick<HostFileReads, "part" | "partsContained">> = {
  part: (path, roots, outside, offset, length, visibleOnly) =>
    filePart(path, roots, outside, offset, length, [], visibleOnly === true),
  partsContained: true,
};

const unlessSecret = <A>(
  target: string,
  opened: FileHandle | undefined,
  secrets: ReadonlyArray<string>,
  read: Effect.Effect<A, NotFound | InvalidState>,
) =>
  opened === undefined
    ? read
    : Effect.flatMap(refuseSecretNow(opened, target, secrets), () => read);

/**
 * The file reads of the machine this runs on, its git run through `proc`; nothing it reads for
 * another machine (`file`, `image`, `fetch`, `part`) comes from one of `secrets`, its own secret
 * places as configured, resolved at each read. Such a host names `file-parts-secrets` in its hello.
 */
export const fileReadsOn = (
  proc: ProcShape,
  secrets: ReadonlyArray<string> = [],
): HostFileReads => {
  const on = Effect.provideService(Proc, proc);
  const sources = makeVocabularySourcesCache();
  return {
    scope: (path, roots) => resolveScopedIn(path, roots),
    file: (path, roots, outside, maxBytes) =>
      readPreview(path, roots, gateOf(outside), (target, opened) =>
        unlessSecret(target, opened, secrets, readFilePreview(target, maxBytes, opened)),
      ),
    image: (path, roots, outside, maxBytes) =>
      readPreview(path, roots, gateOf(outside), (target, opened) =>
        unlessSecret(target, opened, secrets, readImage(target, maxBytes, opened)),
      ),
    resolve: (paths, roots, outside) =>
      Effect.gen(function* () {
        const allowed = new Set(outside);
        const unchecked = new Set<string>();
        const files = yield* on(
          resolveFileRefs(paths, roots, (path) =>
            Effect.sync(() => {
              if (allowed.has(path)) return true;
              unchecked.add(path);
              return false;
            }),
          ),
        );
        return { files, unchecked: [...unchecked] };
      }),
    vocabulary: (root) => on(sources(root)),
    fetch: (path, cwd, maxBytes) => fetchFile(path, cwd, maxBytes, secrets),
    part: (path, roots, outside, offset, length, visibleOnly) =>
      filePart(path, roots, outside, offset, length, secrets, visibleOnly === true),
    partsContained: true,
    partsSecretsHeld: true,
  };
};

/** How long the host keeps a thread's attachments after the last one arrived, unless told sooner. */
export const HOST_ATTACHMENTS_MAX_AGE_MS = 7 * DAY_MS;

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The files users attach to the sessions on this machine, a folder per thread under `dir`. The
 * agent reads each where it is stored, so the bytes are here before its prompt names them. A
 * thread's folder goes when the control plane says the thread is gone, or once nothing has been
 * added to it for `maxAgeMs`, for a thread removed while this machine was offline.
 */
export interface HostAttachments {
  readonly put: (
    threadId: ThreadId,
    name: string,
    data: string,
  ) => Effect.Effect<{ readonly path: string }, InvalidState>;
  readonly remove: (threadId: ThreadId) => Effect.Effect<void>;
}

export const attachmentsOnHost = (
  dir: string,
  options: {
    readonly maxBytes?: number;
    readonly maxAgeMs?: number;
    readonly pruneEvery?: Parameters<typeof Effect.sleep>[0];
    readonly now?: () => number;
  } = {},
): Effect.Effect<HostAttachments, never, Scope.Scope> =>
  Effect.gen(function* () {
    const root = resolve(dir);
    const maxBytes = options.maxBytes ?? MAX_ATTACHMENT_BYTES;
    const maxAgeMs = options.maxAgeMs ?? HOST_ATTACHMENTS_MAX_AGE_MS;
    const now = options.now ?? Date.now;
    const folderOf = (threadId: ThreadId): Effect.Effect<string, InvalidState> =>
      SAFE_ID.test(threadId)
        ? Effect.succeed(join(root, threadId))
        : Effect.fail(new InvalidState({ message: `Not a thread id: ${threadId}` }));

    const put = (threadId: ThreadId, name: string, data: string) =>
      Effect.gen(function* () {
        const folder = yield* folderOf(threadId);
        const tooLarge = new InvalidState({
          message: `${name} is over the ${megabytes(maxBytes)} MB attachment limit`,
        });
        if (Math.floor((data.length * 3) / 4) > maxBytes + 2) return yield* tooLarge;
        const bytes = Buffer.from(data, "base64");
        if (bytes.length === 0) return yield* new InvalidState({ message: `${name} is empty` });
        if (bytes.length > maxBytes) return yield* tooLarge;
        const path = join(folder, `${randomUUID().slice(0, 8)}-${sanitizeAttachmentName(name)}`);
        const partial = `${path}.partial`;
        yield* Effect.tryPromise({
          try: async () => {
            await mkdir(folder, { recursive: true, mode: 0o700 });
            await writeFile(partial, bytes, { mode: 0o600 });
            await rename(partial, path);
          },
          catch: (error) =>
            new InvalidState({
              message: `Couldn't store ${name}: ${error instanceof Error ? error.message : String(error)}`,
            }),
        }).pipe(
          Effect.onExit((exit) =>
            exit._tag === "Success"
              ? Effect.void
              : Effect.promise(() => rm(partial, { force: true }).catch(() => undefined)),
          ),
        );
        return { path };
      });

    const remove = (threadId: ThreadId) =>
      folderOf(threadId).pipe(
        Effect.flatMap((folder) =>
          Effect.tryPromise(() =>
            rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
          ),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("couldn't delete a thread's attachments on this machine").pipe(
            Effect.annotateLogs({ threadId, cause: Cause.pretty(cause) }),
          ),
        ),
      );

    const prune = Effect.tryPromise(async () => {
      const entries: Array<Dirent> = await readdir(root, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory() || !SAFE_ID.test(entry.name)) continue;
        const folder = join(root, entry.name);
        const info = await stat(folder).catch(() => undefined);
        if (info === undefined || now() - info.mtimeMs <= maxAgeMs) continue;
        await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("couldn't prune old attachments on this machine").pipe(
          Effect.annotateLogs({ cause: Cause.pretty(cause) }),
        ),
      ),
    );
    yield* prune;
    yield* Effect.sleep(options.pruneEvery ?? "1 hour").pipe(
      Effect.andThen(prune),
      Effect.forever,
      Effect.forkScoped,
    );
    return { put, remove };
  });
