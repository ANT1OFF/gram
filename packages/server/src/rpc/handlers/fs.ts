import type { FileHandle } from "node:fs/promises";
import {
  checkoutRoots,
  effectiveCheckout,
  hostOf,
  isCredentialPath,
  isLocalHost,
  LOCAL_HOST_ID,
  previewFileKind,
  sessionHostOf,
  FileRpcs,
  FsError,
  InvalidState,
  NotFound,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import { Proc, realPath } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import {
  FILE_MAX_BYTES,
  FILE_MAX_BYTES_CEILING,
  LIST_LIMIT,
  mayBeOutside,
  mentionForms,
  openForRead,
  type OutsideGate,
  previewTarget,
  readFilePreview,
  readPreview,
  resolveFileRefs,
  resolveScoped,
  resolveScopedIn,
} from "../../fs/files.ts";
import { browseFolders, expandHome } from "../../fs/folders.ts";
import { isSecretPath, refuseSecretNow, refuseSecretPath } from "../../fs/secret-paths.ts";
import { ServerConfig } from "../../config.ts";
import { openerFenced } from "../../platform/opener.ts";
import { IMAGE_MAX_BYTES, readImage } from "../../fs/images.ts";
import { makeVocabularyCache, projectTerms } from "../../fs/vocabulary.ts";
import { makeWrittenPaths } from "../../fs/written-paths.ts";
import type { HostFileReads, OutsideAllowed } from "../../host/file-reads.ts";
import { machineNames } from "../../host/machine-name.ts";
import { SEARCH_MAX_PAGE, SEARCH_PAGE } from "../../fs/search.ts";
import { readableOnly } from "../../embedding/readable-by.ts";
import { WorkerHosts } from "../../host/worker-host.ts";
import { ThreadStore } from "../../persistence/thread-store.ts";
import { ThreadRuntimes } from "../../runtime/thread-runtimes.ts";
import { filesWrittenBy, pageFolderCheck, PreviewFiles } from "../../preview/files.ts";
import { copyFromMachine, keepNewest, sharedHere } from "../../preview/places.ts";
import { openInRoots } from "../../fs/open-in-roots.ts";
import { REMOTE_PART_DEADLINE } from "../../embedding/reply-files.ts";
import { SharedFolders } from "../../shared/shared-folders.ts";
import { logDefects, type Handlers } from "./common.ts";
import { editorHandlers } from "./editor.ts";
import { docHandlers } from "./docs.ts";
import { outputHandlers } from "./outputs.ts";

const namedPathKey = (path: string) => {
  const resolved = resolve(expandHome(path.trim()));
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
};

const sameNamedPath = (written: string, target: string): boolean =>
  namedPathKey(written) === namedPathKey(target);

const VOCABULARY_TITLES = 200;

const attemptRealPath = (path: string) =>
  Effect.tryPromise({
    try: () => realPath(path),
    catch: () => new InvalidState({ message: `${path} changed while it was checked` }),
  });

const checkoutNamed = (thread: Thread, root: string | undefined) => {
  if (root === undefined) return Effect.succeed(effectiveCheckout(thread).path);
  return checkoutRoots(thread).includes(root)
    ? Effect.succeed(root)
    : Effect.fail(new InvalidState({ message: `${root} isn't one of this thread's folders` }));
};

const noThread = () => new InvalidState({ message: "Open a file from a thread to preview it" });

/**
 * `fs.browse` for the project picker, `fs.tree` over it, `fs.list` / `fs.file` / `fs.search` for the
 * Files panel, `fs.resolve` for the transcript's file links, and `fs.image` for image previews.
 */
export const fsHandlers = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const runtimes = yield* ThreadRuntimes;
  const proc = yield* Proc;
  const hosts = yield* WorkerHosts;
  const hostFiles = hosts.placed.files;
  const nameOf = yield* machineNames;
  const config = yield* ServerConfig;
  const secrets = config.secretPaths ?? [];
  const transcriptVouches = (thread: Thread) =>
    !openerFenced(config) && sessionHostOf(thread) === LOCAL_HOST_ID;

  const threadOf = (threadId: ThreadId) =>
    store
      .getThread(threadId)
      .pipe(
        Effect.catchTag("ThreadNotFound", () =>
          Effect.fail(new InvalidState({ message: "This thread no longer exists", threadId })),
        ),
      );
  const vocabulary = makeVocabularyCache();
  const previewFiles = Option.getOrUndefined(yield* Effect.serviceOption(PreviewFiles));
  const sharedFolders = Option.getOrUndefined(yield* Effect.serviceOption(SharedFolders));
  const remotePreviews = join(config.dataDir, "remote-previews");

  const readShared = <A>(
    shared: { readonly path: string; readonly root: string },
    read: (target: string, opened: FileHandle) => Effect.Effect<A, NotFound | InvalidState>,
  ) =>
    Effect.scoped(
      Effect.flatMap(
        openInRoots(shared.path, [shared.root], secrets, { noDotFolders: true }),
        ({ target, handle }) => read(target, handle),
      ),
    );
  const asSharedHere = (thread: Thread, path: string) =>
    Effect.gen(function* () {
      if (sharedFolders === undefined || !isAbsolute(expandHome(path.trim()))) return undefined;
      const workspaceId = thread.workspaceId;
      if (workspaceId === undefined) return undefined;
      const here = yield* sharedFolders.folderOf(workspaceId);
      if (here === undefined) return undefined;
      const placed = (local: string) =>
        isCredentialPath(local)
          ? Effect.fail(new InvalidState({ message: `${path} may hold credentials` }))
          : Effect.succeed({ path: local, root: here });
      const local = sharedHere(path, { here, there: undefined, inStep: Effect.void });
      if (local !== undefined) return yield* placed(local);
      if (isLocalHost(effectiveCheckout(thread))) return undefined;
      const places = yield* sharedFolders.placesOf(thread);
      const there = sharedHere(path, places);
      if (places === undefined || there === undefined) return undefined;
      yield* places.inStep;
      return yield* placed(there);
    });

  const mentioned = makeWrittenPaths(store, runtimes.liveMessages);
  const wrote = (threadId: ThreadId, path: string) =>
    Effect.gen(function* () {
      const forms = mentionForms(path);
      const target = resolve(expandHome(path.trim()));
      const stored = yield* store.messagesWith(threadId, forms);
      const messages = [...stored, ...(yield* runtimes.liveMessages(threadId))];
      return messages.some(
        (message) =>
          message.role === "assistant" &&
          filesWrittenBy(message).some((written) => sameNamedPath(written, target)),
      );
    });
  type Gate = { readonly allows: typeof mentioned; readonly refusal: string };
  const inMessages: Gate = {
    allows: (threadId, path) =>
      mentioned(threadId, path).pipe(
        Effect.flatMap((said) => (said ? Effect.succeed(true) : wrote(threadId, path))),
      ),
    refusal: "is outside this thread's folder and not in its messages",
  };
  const writtenByThread: Gate = {
    allows: wrote,
    refusal: "is outside this thread's folders, and the thread didn't write it",
  };
  const confined: Gate = {
    allows: () => Effect.succeed(false),
    refusal: "is outside this thread's folders",
  };
  const gateOf = (thread: Thread, gate: Gate): Gate =>
    transcriptVouches(thread) ? gate : confined;
  const gateFor = (threadId: ThreadId, path: string, gate: Gate): OutsideGate => ({
    allows: gate.allows(threadId, path),
    refusal: gate.refusal,
  });
  const preview = <A>(
    path: string,
    thread: Thread,
    roots: ReadonlyArray<string>,
    read: (target: string, opened?: FileHandle) => Effect.Effect<A, NotFound | InvalidState>,
    gate: Gate = inMessages,
  ) =>
    readPreview(path, roots, gateFor(thread.id, path, gateOf(thread, gate)), (target, opened) =>
      Effect.scoped(
        Effect.gen(function* () {
          const handle = opened ?? (yield* openForRead(target));
          yield* refuseSecretNow(handle, target, secrets);
          return yield* read(target, handle);
        }),
      ),
    );

  const machineOf = (thread: Thread) =>
    Effect.gen(function* () {
      const checkout = effectiveCheckout(thread);
      if (isLocalHost(checkout)) return undefined;
      const name = nameOf(hostOf(checkout));
      const host = yield* hosts.get(hostOf(checkout)).pipe(
        Effect.mapError(
          (error) =>
            new InvalidState({
              message: `This thread's files are on ${name}, which can't be reached now: ${error.message}`,
            }),
        ),
      );
      const reads: Effect.Effect<HostFileReads, InvalidState> =
        host.reads === undefined
          ? Effect.fail(
              new InvalidState({
                message: `gram-host on ${name} is older than this Gram, so its files can't be read from here. Update it (Settings → Machines, or rerun its install command there).`,
              }),
            )
          : Effect.succeed(host.reads);
      return { id: hostOf(checkout), name, files: host.files, reads };
    });
  const outsideOn = (
    threadId: ThreadId,
    path: string,
    roots: ReadonlyArray<string>,
    gate: Gate = inMessages,
  ): Effect.Effect<OutsideAllowed> =>
    mayBeOutside(path, roots)
      ? Effect.map(gate.allows(threadId, path), (allowed) => ({ allowed, refusal: gate.refusal }))
      : Effect.succeed({ allowed: false, refusal: gate.refusal });
  const scopedOn = (
    machine: NonNullable<Effect.Success<ReturnType<typeof machineOf>>>,
    path: string,
    thread: Thread,
    roots: ReadonlyArray<string> = [effectiveCheckout(thread).path],
  ) => Effect.flatMap(machine.reads, (reads) => reads.scope(path, roots));

  return {
    "fs.browse": ({ path, limit }) => browseFolders(path, limit === undefined ? {} : { limit }),

    /** `path`, when given, is the typed text to complete; otherwise `root` is listed. */
    "fs.tree": ({ root, path }) => {
      const input = path ?? (root.endsWith("/") ? root : `${root}/`);
      return browseFolders(input).pipe(
        Effect.map((listing) => ({
          root: listing.path,
          path: input,
          entries: listing.entries.map((entry) => ({
            name: entry.name,
            path: entry.path,
            kind: "dir" as const,
          })),
        })),
        Effect.mapError(
          (error) =>
            new FsError({
              path: error instanceof NotFound ? error.id : input,
              message: error.message,
            }),
        ),
      );
    },

    "fs.list": ({ path, threadId, showHidden, limit }) =>
      Effect.gen(function* () {
        const options = { showHidden: showHidden ?? false, limit: limit ?? LIST_LIMIT };
        const thread = threadId === undefined ? undefined : yield* threadOf(threadId);
        const machine = thread === undefined ? undefined : yield* machineOf(thread);
        if (machine !== undefined && thread !== undefined) {
          const scoped = yield* scopedOn(machine, path, thread, checkoutRoots(thread));
          return yield* machine.files.list(scoped, options);
        }
        const target =
          thread === undefined
            ? yield* resolveScoped(path, undefined)
            : yield* resolveScopedIn(path, checkoutRoots(thread));
        return yield* hostFiles.list(target, options);
      }),

    "fs.file": ({ path, threadId, maxBytes }) =>
      Effect.gen(function* () {
        if (threadId === undefined) return yield* noThread();
        const limit = Math.min(maxBytes ?? FILE_MAX_BYTES, FILE_MAX_BYTES_CEILING);
        const thread = yield* threadOf(threadId);
        const shared = yield* asSharedHere(thread, path);
        if (shared !== undefined) {
          return yield* readShared(shared, (target, opened) =>
            readFilePreview(target, limit, opened),
          );
        }
        const roots = checkoutRoots(thread);
        const machine = yield* machineOf(thread);
        if (machine !== undefined) {
          const reads = yield* machine.reads;
          return yield* reads.file(path, roots, yield* outsideOn(threadId, path, roots), limit);
        }
        return yield* preview(path, thread, roots, (target, opened) =>
          readFilePreview(target, limit, opened),
        );
      }),

    "fs.search": ({ threadId, root, query, regex, caseSensitive, offset, limit }) =>
      Effect.gen(function* () {
        const options = {
          regex: regex ?? false,
          caseSensitive: caseSensitive ?? false,
          offset: offset ?? 0,
          limit: Math.min(limit ?? SEARCH_PAGE, SEARCH_MAX_PAGE),
        };
        const thread = yield* threadOf(threadId);
        const checkout = yield* checkoutNamed(thread, root);
        const machine = yield* machineOf(thread);
        if (machine !== undefined) {
          const there = yield* scopedOn(machine, ".", thread, [checkout]);
          return yield* machine.files.search(there, query, options);
        }
        return yield* hostFiles.search(yield* resolveScoped(".", checkout), query, options);
      }),

    "fs.files": ({ threadId, path }) =>
      Effect.gen(function* () {
        const thread = threadId === undefined ? undefined : yield* threadOf(threadId);
        const machine = thread === undefined ? undefined : yield* machineOf(thread);
        if (machine !== undefined && thread !== undefined) {
          const there = yield* scopedOn(machine, path ?? ".", thread, checkoutRoots(thread));
          return yield* machine.files.names(there);
        }
        const root =
          thread === undefined
            ? yield* resolveScoped(path ?? ".", undefined)
            : yield* resolveScopedIn(path ?? ".", checkoutRoots(thread));
        return yield* hostFiles.names(root);
      }),

    "fs.vocabulary": ({ threadId }) =>
      Effect.gen(function* () {
        const thread = yield* threadOf(threadId);
        const checkout = effectiveCheckout(thread);
        const titles = (yield* readableOnly(yield* store.listThreads, (other) => other))
          .filter((other) => other.projectId === thread.projectId)
          .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt)
          .slice(0, VOCABULARY_TITLES)
          .map((other) => other.title);
        const machine = yield* machineOf(thread).pipe(Effect.orElseSucceed(() => null));
        if (machine !== undefined) {
          const sources =
            machine === null
              ? undefined
              : yield* machine.reads.pipe(
                  Effect.flatMap((reads) => reads.vocabulary(checkout.path)),
                  Effect.orElseSucceed(() => undefined),
                );
          return projectTerms({ symbols: [], files: [], branches: [], ...sources, titles });
        }
        return yield* vocabulary(checkout.path, titles).pipe(Effect.provideService(Proc, proc));
      }),

    "fs.resolve": ({ threadId, paths }) =>
      Effect.gen(function* () {
        const thread = yield* threadOf(threadId);
        const roots = checkoutRoots(thread);
        const machine = yield* machineOf(thread);
        if (machine !== undefined) {
          const reads = yield* machine.reads;
          const first = yield* reads.resolve(paths, roots, []);
          const vouched = yield* Effect.filter(
            first.unchecked,
            (path) => mentioned(threadId, path),
            {
              concurrency: 8,
            },
          );
          if (vouched.length === 0) return { files: [...first.files] };
          const outside = yield* reads.resolve(vouched, roots, vouched);
          return { files: [...first.files, ...outside.files] };
        }
        const vouches = transcriptVouches(thread);
        const files = yield* resolveFileRefs(paths, roots, (path) =>
          vouches ? mentioned(threadId, path) : Effect.succeed(false),
        ).pipe(Effect.provideService(Proc, proc));
        const readable = yield* Effect.filter(files, (file) =>
          Effect.map(isSecretPath(file.resolved, secrets), (secret) => !secret),
        );
        return { files: readable };
      }),

    "fs.preview": ({ threadId, path }) =>
      Effect.gen(function* () {
        const kind = previewFileKind(path);
        if (kind === undefined) {
          return yield* new InvalidState({ message: `${path} isn't Markdown or HTML` });
        }
        const thread = yield* threadOf(threadId);
        const shared = yield* asSharedHere(thread, path);
        if (shared !== undefined && kind === "html") {
          if (previewFiles === undefined) {
            return yield* new InvalidState({ message: "HTML previews aren't available here" });
          }
          const page = yield* Effect.scoped(
            Effect.flatMap(
              openInRoots(shared.path, [shared.root], secrets, { noDotFolders: true }),
              ({ target }) =>
                attemptRealPath(target).pipe(Effect.map((real) => ({ target, real }))),
            ),
          );
          return { kind, path: page.target, url: yield* previewFiles.urlFor(page.real) } as const;
        }
        if (shared !== undefined) {
          const file = yield* readShared(shared, (target, opened) =>
            readFilePreview(target, FILE_MAX_BYTES, opened),
          );
          if (file.content === undefined) {
            return yield* new InvalidState({
              message: file.binary ? `${path} isn't text` : `${path} is too large to preview`,
            });
          }
          return { kind: "markdown", path: file.path, content: file.content } as const;
        }
        const roots = [...checkoutRoots(thread), ...(thread.additionalDirectories ?? [])];
        const machine = yield* machineOf(thread);
        if (machine !== undefined && kind === "html") {
          if (previewFiles === undefined) {
            return yield* new InvalidState({ message: "HTML previews aren't available here" });
          }
          const reads = yield* machine.reads;
          const remote = yield* reads.scope(path, roots).pipe(
            Effect.timeoutOrElse({
              duration: REMOTE_PART_DEADLINE,
              orElse: () =>
                Effect.fail(
                  new InvalidState({
                    message: `${machine.name} didn't answer about ${path} in time; try again`,
                  }),
                ),
            }),
          );
          yield* Effect.promise(() =>
            mkdir(remotePreviews, { recursive: true, mode: 0o700 }).catch(() => undefined),
          );
          const local = yield* copyFromMachine(
            { id: machine.id, name: machine.name, reads, files: machine.files },
            remote,
            roots,
            "file",
            { root: remotePreviews, folder: "" },
          ).pipe(Effect.mapError((refused) => new InvalidState({ message: refused.message })));
          yield* keepNewest(remotePreviews);
          const real = yield* pageFolderCheck(local, false, [remotePreviews]);
          yield* refuseSecretPath(real, secrets);
          return { kind, path: remote, url: yield* previewFiles.urlFor(real) } as const;
        }
        if (machine !== undefined) {
          const reads = yield* machine.reads;
          const file = yield* reads.file(
            path,
            roots,
            yield* outsideOn(threadId, path, roots, writtenByThread),
            FILE_MAX_BYTES,
          );
          if (file.content === undefined) {
            return yield* new InvalidState({
              message: file.binary ? `${path} isn't text` : `${path} is too large to preview`,
            });
          }
          return { kind: "markdown", path: file.path, content: file.content } as const;
        }
        if (kind === "html") {
          if (previewFiles === undefined) {
            return yield* new InvalidState({ message: "HTML previews aren't available here" });
          }
          const { target, outside } = yield* previewTarget(
            path,
            roots,
            gateFor(threadId, path, gateOf(thread, writtenByThread)),
          );
          const real = yield* pageFolderCheck(target, outside, roots);
          yield* refuseSecretPath(real, secrets);
          return { kind, path: target, url: yield* previewFiles.urlFor(real) } as const;
        }
        const file = yield* preview(
          path,
          thread,
          roots,
          (target, opened) => readFilePreview(target, FILE_MAX_BYTES, opened),
          writtenByThread,
        );
        if (file.content === undefined) {
          return yield* new InvalidState({
            message: file.binary ? `${path} isn't text` : `${path} is too large to preview`,
          });
        }
        return { kind, path: file.path, content: file.content } as const;
      }),

    "fs.image": ({ path, threadId, maxBytes }) =>
      Effect.gen(function* () {
        if (threadId === undefined) return yield* noThread();
        const thread = yield* threadOf(threadId);
        const limit = Math.min(maxBytes ?? IMAGE_MAX_BYTES, IMAGE_MAX_BYTES);
        const shared = yield* asSharedHere(thread, path);
        if (shared !== undefined) {
          return yield* readShared(shared, (target, opened) => readImage(target, limit, opened));
        }
        const roots = [...new Set([thread.checkout.path, ...checkoutRoots(thread)])];
        const machine = yield* machineOf(thread);
        if (machine !== undefined) {
          const reads = yield* machine.reads;
          return yield* reads.image(path, roots, yield* outsideOn(threadId, path, roots), limit);
        }
        return yield* preview(path, thread, roots, (target, opened) =>
          readImage(target, limit, opened),
        );
      }),
  } satisfies Partial<Handlers>;
});

/**
 * The files group's handler layer: these, `editor.open` / `fs.reveal`, `workspace.outputs` and the
 * workspace docs (`docs.*`).
 */
export const FileHandlersLive = FileRpcs.toLayer(
  Effect.gen(function* () {
    const handlers = {
      ...(yield* fsHandlers),
      ...(yield* editorHandlers),
      ...(yield* outputHandlers),
      ...(yield* docHandlers),
    };
    return FileRpcs.of(logDefects(FileRpcs, handlers));
  }),
);
