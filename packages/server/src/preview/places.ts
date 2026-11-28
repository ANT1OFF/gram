import {
  AppToolError,
  checkoutRoots,
  effectiveCheckout,
  hostOf,
  isCredentialPath,
  isLocalHost,
  isSharedPath,
  mockRefKind,
  pathName,
  SHARED_RESERVED_PREFIX,
  splitPreviewTarget,
  type QuestionChoice,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import { isStrictlyInside } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { sanitizeAttachmentName } from "../attachments/attachments.ts";
import { readInCheckoutThere } from "../embedding/reply-files.ts";
import { expandHome } from "../fs/folders.ts";
import type { HostFileReads } from "../host/file-reads.ts";
import type { HostFiles } from "../host/files.ts";
import { machineNames } from "../host/machine-name.ts";
import { WorkerHosts } from "../host/worker-host.ts";
import { SharedFolders, type SharedPlaces } from "../shared/shared-folders.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { confinedPath, confineQuestionVisuals, MockRefused } from "./mocks.ts";

/** The most files a folder brought from another machine may hold: a mock is a few dozen. */
export const BROUGHT_FILES_MAX = 200;
/** The most bytes a folder or a file brought from another machine may come to. */
export const BROUGHT_BYTES_MAX = 25 * 2 ** 20;
/** Where in a workspace's shared folder what is brought from a machine goes. */
export const BROUGHT_FOLDER = "attachments";

const refuse = (message: string) => new MockRefused({ message });

/** A thread's machine when it isn't this one: its files, read there for the thread. */
export interface PlacedMachine {
  readonly name: string;
  readonly reads: HostFileReads;
  readonly files: HostFiles;
}

/**
 * Where a thread's files are, as this machine reads them, for a question's references and
 * `show_mock`: its own folders on its machine, the workspace's shared folder, and the machine
 * itself when it isn't this one.
 */
export interface ThreadPlaces {
  /** The thread's own folders, as its machine has them. */
  readonly roots: ReadonlyArray<string>;
  readonly shared: SharedPlaces | undefined;
  /** Absent for a thread on this machine; a refusal for one whose machine can't be read now. */
  readonly machine: PlacedMachine | string | undefined;
}

type Want = "file" | "dir";

/** `path`, when it names the thread's shared folder on its own machine, as this machine has it. */
export const sharedHere = (path: string, shared: SharedPlaces | undefined): string | undefined => {
  if (shared === undefined) return undefined;
  const expanded = expandHome(path.trim());
  if (!isAbsolute(expanded)) return undefined;
  if (expanded === shared.here || isStrictlyInside(shared.here, expanded)) return expanded;
  if (shared.there === undefined) return undefined;
  if (expanded === shared.there) return shared.here;
  return isStrictlyInside(shared.there, expanded)
    ? join(shared.here, relative(shared.there, expanded))
    : undefined;
};

/** The folders this machine reads a thread's files from: on another machine, only the shared one. */
export const localRoots = (places: ThreadPlaces): ReadonlyArray<string> => [
  ...(places.machine === undefined ? places.roots : []),
  ...(places.shared === undefined ? [] : [places.shared.here]),
];

const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 10);

const sharedFolderName = (raw: string) => {
  const safe = sanitizeAttachmentName(raw);
  return safe.startsWith(SHARED_RESERVED_PREFIX) ? `x${safe}` : safe;
};

const hidden = (path: string) => path.split("/").some((part) => part.startsWith("."));

const copyIn = (
  machine: PlacedMachine,
  remote: string,
  roots: ReadonlyArray<string>,
  want: Want,
  dest: string,
): Effect.Effect<void, MockRefused> =>
  Effect.gen(function* () {
    const name = pathName(remote);
    const tooLarge = `${name} is over the ${BROUGHT_BYTES_MAX / 2 ** 20} MB Gram brings from ${machine.name}`;
    const names =
      want === "file"
        ? [""]
        : yield* machine.files.names(remote).pipe(
            Effect.mapError(() => refuse(`Couldn't list ${name} on ${machine.name}`)),
            Effect.flatMap((listing) => {
              const files = listing.entries
                .filter((entry) => entry.kind === "file")
                .map((entry) => entry.path)
                .filter((path) => isSharedPath(path) && !hidden(path) && !isCredentialPath(path));
              return listing.truncated || files.length > BROUGHT_FILES_MAX
                ? Effect.fail(
                    refuse(
                      `${name} on ${machine.name} holds more than ${BROUGHT_FILES_MAX} files: keep what you show in a folder of its own`,
                    ),
                  )
                : Effect.succeed(files);
            }),
          );
    let total = 0;
    const read: Array<{ readonly path: string; readonly bytes: Buffer }> = [];
    for (const path of names) {
      const there = path === "" ? remote : `${remote}/${path}`;
      const file = yield* readInCheckoutThere(
        machine.reads,
        machine.name,
        there,
        roots,
        BROUGHT_BYTES_MAX - total,
        tooLarge,
      ).pipe(Effect.mapError(refuse));
      total += file.bytes.length;
      read.push({ path, bytes: file.bytes });
    }
    const staging = join(
      dirname(dest),
      `${SHARED_RESERVED_PREFIX}copy-${randomUUID().slice(0, 8)}`,
    );
    yield* Effect.tryPromise({
      try: async () => {
        for (const file of read) {
          const target = file.path === "" ? staging : join(staging, ...file.path.split("/"));
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, file.bytes);
        }
        if (read.length === 0) await mkdir(staging, { recursive: true });
        await rm(dest, { recursive: true, force: true });
        await rename(staging, dest);
      },
      catch: () => refuse(`Couldn't keep a copy of ${name} from ${machine.name}`),
    }).pipe(
      Effect.tapError(() =>
        Effect.promise(() => rm(staging, { recursive: true, force: true }).catch(() => undefined)),
      ),
    );
  });

/**
 * `input` as a path this machine can read, for a question's reference or a mock: inside the
 * thread's folders here, or its shared folder, or, for a thread on another machine, copied from
 * there into the workspace's shared folder (`attachments/`), so it opens from any device and after
 * the worktree is gone. A page or a mock's `mock.json` brings its whole folder, so the page's own
 * files come with it. Refused, in words the agent can act on, for a path outside the thread's
 * folders, or one that may hold credentials.
 */
export const placedPath = (
  places: ThreadPlaces,
  input: string,
  want: Want = "file",
): Effect.Effect<string, MockRefused> =>
  Effect.gen(function* () {
    const shared = places.shared;
    const here = sharedHere(input, shared);
    if (here !== undefined && shared !== undefined) {
      if (shared.there !== undefined) yield* shared.inStep;
      return yield* confinedPath(here, [shared.here], want);
    }
    const machine = places.machine;
    if (machine === undefined) return yield* confinedPath(input, localRoots(places), want);
    if (typeof machine === "string") return yield* refuse(machine);
    const name = pathName(input) || input.trim();
    const remote = yield* machine.reads
      .scope(input, places.roots)
      .pipe(
        Effect.mapError((error) =>
          error._tag === "NotFound"
            ? refuse(`${name} doesn't exist on ${machine.name}`)
            : refuse(
                `${name} is outside this thread's folders: show pictures and mocks from its own worktree or repo, or the shared folder`,
              ),
        ),
      );
    if (isCredentialPath(remote)) return yield* refuse(`${name} may hold credentials`);
    if (places.shared === undefined) {
      return yield* refuse(
        `${name} is on ${machine.name}, and this thread has no shared folder to bring it here through`,
      );
    }
    const local = yield* copyFromMachine(
      machine,
      remote,
      places.roots,
      want,
      join(places.shared.here, BROUGHT_FOLDER),
    );
    return yield* confinedPath(local, [places.shared.here], want);
  });

/**
 * `remote`, a path on `machine` already scoped to `roots` there, copied into a folder of its own
 * under `base` on this machine (the same folder each time for the same path): a folder whole, a
 * page or a mock's `mock.json` with its folder, so the page's own files come with it, or else the
 * file alone. Answers the copy of `remote` itself.
 */
export const copyFromMachine = (
  machine: PlacedMachine,
  remote: string,
  roots: ReadonlyArray<string>,
  want: Want,
  base: string,
): Effect.Effect<string, MockRefused> =>
  Effect.gen(function* () {
    const withFolder = want === "dir" || mockRefKind(remote) !== undefined;
    const source = want === "dir" || !withFolder ? remote : dirname(remote);
    const dest = join(
      base,
      `${sharedFolderName(machine.name)}-${digest(source)}`,
      sharedFolderName(pathName(source)),
    );
    yield* Effect.promise(() => mkdir(dirname(dest), { recursive: true }).catch(() => undefined));
    yield* copyIn(machine, source, roots, withFolder ? "dir" : "file", dest);
    return want === "dir" || !withFolder ? dest : join(dest, pathName(remote));
  });

/** `placedPath` for a page with an optional `#board`, which is kept. */
export const placedTarget = (places: ThreadPlaces, target: string) => {
  const { path, board } = splitPreviewTarget(target);
  return placedPath(places, path).pipe(
    Effect.map((page) => (board === undefined ? page : `${page}#${board}`)),
  );
};

/**
 * How this server places a thread's files, from the services it runs with: the worker hosts for a
 * thread on another machine, and the shared folders. Without them a thread elsewhere is refused.
 */
export const threadPlacesHere: Effect.Effect<(thread: Thread) => Effect.Effect<ThreadPlaces>> =
  Effect.gen(function* () {
    const hosts = Option.getOrUndefined(yield* Effect.serviceOption(WorkerHosts));
    const sharedFolders = Option.getOrUndefined(yield* Effect.serviceOption(SharedFolders));
    const nameOf = yield* machineNames;
    return (thread) =>
      Effect.gen(function* () {
        const roots = checkoutRoots(thread);
        const shared =
          sharedFolders === undefined ? undefined : yield* sharedFolders.placesOf(thread);
        const checkout = effectiveCheckout(thread);
        if (isLocalHost(checkout)) return { roots, shared, machine: undefined };
        const name = nameOf(hostOf(checkout));
        if (hosts === undefined) {
          return {
            roots,
            shared,
            machine: `This thread's files are on ${name}, which can't be read from here`,
          };
        }
        const machine = yield* hosts.get(hostOf(checkout)).pipe(
          Effect.map((host): PlacedMachine | string =>
            host.reads === undefined
              ? `gram-host on ${name} is older than this Gram, so its files can't be read from here. Update it (Settings → Machines, or rerun its install command there).`
              : { name, reads: host.reads, files: host.files },
          ),
          Effect.orElseSucceed(
            () => `This thread's files are on ${name}, which can't be reached now`,
          ),
        );
        return { roots, shared, machine };
      });
  });

/** How many copies of other machines' pages `keepNewest` keeps for previews. */
export const REMOTE_PREVIEWS_KEPT = 32;

/** Removes all but the `kept` most recently made folders in `base`; never fails. */
export const keepNewest = (
  base: string,
  kept: number = REMOTE_PREVIEWS_KEPT,
): Effect.Effect<void> =>
  Effect.promise(async () => {
    const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
    const folders = await Promise.all(
      entries
        .filter((entry) => entry.isDirectory())
        .map(async (entry) => {
          const path = join(base, entry.name);
          const info = await stat(path).catch(() => undefined);
          return { path, at: info?.mtimeMs ?? 0 };
        }),
    );
    const old = folders.toSorted((a, b) => b.at - a.at).slice(kept);
    await Promise.all(
      old.map(({ path }) => rm(path, { recursive: true, force: true }).catch(() => undefined)),
    );
  });

const hasVisuals = (option: QuestionChoice): boolean =>
  option.image !== undefined || option.preview !== undefined;

/**
 * `ask_user`'s and `ask_question`'s visuals and references placed for the thread that asks
 * (`confineQuestionVisuals` over `placedPath`): what has none passes as it is.
 */
export const questionVisualsFor =
  (
    store: Pick<ThreadStoreShape, "getThread">,
    placesOf: (thread: Thread) => Effect.Effect<ThreadPlaces>,
  ) =>
  <
    I extends {
      readonly options?: ReadonlyArray<QuestionChoice> | undefined;
      readonly mock?: string | undefined;
      readonly refs?: ReadonlyArray<string> | undefined;
    },
  >(
    tool: string,
    caller: ThreadId,
    input: I,
  ): Effect.Effect<I, AppToolError> =>
    Effect.gen(function* () {
      if (
        input.mock === undefined &&
        input.refs === undefined &&
        !(input.options ?? []).some(hasVisuals)
      )
        return input;
      const thread = yield* store
        .getThread(caller)
        .pipe(Effect.mapError(() => new AppToolError({ tool, message: "unknown thread" })));
      const places = yield* placesOf(thread);
      return yield* confineQuestionVisuals(input, (path, want) =>
        placedPath(places, path, want),
      ).pipe(Effect.mapError((refused) => new AppToolError({ tool, message: refused.message })));
    });
