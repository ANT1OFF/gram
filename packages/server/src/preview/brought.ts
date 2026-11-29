import { isCredentialPath, mockRefKind, pathName } from "@gram/contracts";
import {
  isSharedPath,
  SHARED_FILES_MAX,
  SHARED_FOLDER_MAX_BYTES,
  SHARED_RESERVED_PREFIX,
} from "@gram/contracts/server";
import { isInside, realPath, relativeInside } from "@gram/git";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import {
  type FileHandle,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { sanitizeAttachmentName } from "../attachments/attachments.ts";
import { REMOTE_PART_DEADLINE, streamFromMachine } from "../embedding/reply-files.ts";
import type { HostFileReads } from "../host/file-reads.ts";
import type { HostFiles } from "../host/files.ts";
import { lockedFolder } from "../shared/folder-lock.ts";
import { sharedFolderGrew } from "../shared/room.ts";
import {
  type CopyBatch,
  plainFoldersDown,
  publishedIn,
  Refusal,
  readyStage,
  stagedAlready,
} from "./copy-batch.ts";
import { MockRefused } from "./mocks.ts";

/** The most files a folder brought from another machine may hold: a mock is a few dozen. */
export const BROUGHT_FILES_MAX = 200;
/** The most bytes a folder or a file brought from another machine may come to. */
export const BROUGHT_BYTES_MAX = 25 * 2 ** 20;

/** A thread's machine when it isn't this one: its files, read there for the thread. */
export interface PlacedMachine {
  /** Its host's id, which names its copies' folders apart from another machine's of the same name. */
  readonly id?: string | undefined;
  readonly name: string;
  readonly reads: HostFileReads;
  readonly files: HostFiles;
}

/** How much the folder copies go in may hold, copies and all, before one more is refused. */
export interface BroughtQuota {
  readonly maxBytes: number;
  readonly maxFiles: number;
}

/** The shared folder's own limits, which a sync holds every machine's copy of it to. */
export const SHARED_QUOTA: BroughtQuota = {
  maxBytes: SHARED_FOLDER_MAX_BYTES,
  maxFiles: SHARED_FILES_MAX,
};

/**
 * Where on this machine copies from another one go: `folder` (one segment, or `""`) in `root`, a
 * folder this machine owns, every name below it one the shared folder could hold, and all of `root`
 * held to `quota` when given.
 */
export interface BroughtPlace {
  readonly root: string;
  readonly folder: string;
  readonly quota?: BroughtQuota | undefined;
}

type Want = "file" | "dir";

const refuse = (message: string) => new MockRefused({ message });

const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 24);

const sharedFolderName = (raw: string) => {
  const safe = sanitizeAttachmentName(raw);
  return safe.startsWith(SHARED_RESERVED_PREFIX) ? `x${safe}` : safe;
};

const hidden = (path: string) => path.split("/").some((part) => part.startsWith("."));

const usageExcept = async (root: string, except: string | undefined) => {
  let bytes = 0;
  let files = 0;
  const pending = [root];
  while (pending.length > 0) {
    const dir = pending.pop()!;
    const entries: Dirent[] = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (except !== undefined && isInside(except, path)) continue;
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile()) {
        files += 1;
        bytes += (await lstat(path).catch(() => undefined))?.size ?? 0;
      }
    }
  }
  return { bytes, files };
};

/**
 * `remote`, a path on `machine` already scoped to `roots` there, copied into a folder of its own in
 * `place` (the same folder each time for the same path): a folder whole, a page or a mock's
 * `mock.json` with its folder, so the page's own files come with it, or else the file alone. What
 * arrives is held to `BROUGHT_BYTES_MAX` by the bytes received, never by the size the host says;
 * every name to `isSharedPath`, with no dotfile or credential; and the place to its quota. It is
 * written into a staging folder made for this copy alone, in a folder whose every part was made a
 * plain folder here, and moved into place only while that folder is still the one checked; with a
 * `batch`, into the batch's stage instead, which `commitBatch` publishes with the rest of the
 * request's copies. Answers the copy of `remote` itself, where it is once published. Only a host
 * that also refuses its own secret places (`file-parts-secrets`) is copied from, each file read
 * there with `visibleOnly`. The quota is counted and the copy written holding the place's lock, so
 * two copies at once can't both pass one count.
 */
export const copyFromMachine = (
  machine: PlacedMachine,
  remote: string,
  roots: ReadonlyArray<string>,
  want: Want,
  place: BroughtPlace,
  batch?: CopyBatch,
): Effect.Effect<string, MockRefused> =>
  Effect.gen(function* () {
    if (machine.reads.partsSecretsHeld !== true) {
      return yield* refuse(
        `gram-host on ${machine.name} is older than this Gram, so Gram keeps no copy of its files. Update it (Settings → Machines, or rerun its install command there).`,
      );
    }
    const withFolder = want === "dir" || mockRefKind(remote) !== undefined;
    const source = want === "dir" || !withFolder ? remote : dirname(remote);
    const name = pathName(source);
    for (const path of [remote, source]) {
      const inRoot = roots
        .map((root) => relativeInside(root, path))
        .find((rel) => rel !== undefined);
      if (inRoot === undefined)
        return yield* refuse(`${pathName(path)} is outside this thread's folders`);
      if (inRoot.split(sep).some((part) => part.startsWith(".")) || isCredentialPath(path)) {
        return yield* refuse(
          `${pathName(path)} is hidden or may hold credentials, so Gram keeps no copy of it`,
        );
      }
    }
    return yield* admittedCopy(
      machine,
      Effect.gen(function* () {
        const machineFolder = `${sharedFolderName(machine.name)}-${digest(`${machine.id ?? machine.name}\u0000${source}`)}`;
        const parents = [...(place.folder === "" ? [] : [place.folder]), machineFolder];
        const leaf = sharedFolderName(name);
        const tooLarge = `${name} is over the ${BROUGHT_BYTES_MAX / 2 ** 20} MB Gram brings from ${machine.name}`;
        const names = !withFolder
          ? [""]
          : yield* machine.files.names(source).pipe(
              Effect.timeoutOrElse({
                duration: REMOTE_PART_DEADLINE,
                orElse: () =>
                  Effect.fail(refuse(`${machine.name} didn't list ${name} in time; try again`)),
              }),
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
        const prefix = [...parents, leaf].join("/");
        for (const path of names) {
          const kept = path === "" ? prefix : `${prefix}/${path}`;
          if (!isSharedPath(kept) || isCredentialPath(kept)) {
            return yield* refuse(`${pathName(kept)} isn't a name Gram keeps a copy under`);
          }
        }
        const dest = join(place.root, ...parents, leaf);
        const answered = (at: string) =>
          withFolder && want !== "dir" ? join(at, pathName(remote)) : at;
        const attempt = <A>(run: () => Promise<A>) =>
          Effect.tryPromise({
            try: run,
            catch: (error) =>
              refuse(
                error instanceof Refusal
                  ? error.message
                  : `Couldn't keep a copy of ${name} from ${machine.name}`,
              ),
          });
        const noRoom = refuse(
          `The shared folder has no room for ${name} from ${machine.name}: clear old attachments/ there first`,
        );
        const usage = () =>
          attempt(() => usageExcept(place.root, batch === undefined ? dest : undefined));
        const overQuota = (
          used: { readonly bytes: number; readonly files: number },
          adding: number,
        ) =>
          place.quota !== undefined &&
          (used.bytes + adding > place.quota.maxBytes || used.files > place.quota.maxFiles);
        const parts = [machineFolder, leaf];
        const ready = yield* lockedFolder(
          place.root,
          Effect.gen(function* () {
            if (batch !== undefined) {
              yield* attempt(() => readyStage(batch));
              return (yield* attempt(() => stagedAlready(batch, parts)))
                ? ("staged" as const)
                : { parent: undefined, staging: undefined };
            }
            const parent = yield* attempt(() => plainFoldersDown(place.root, parents));
            const staging = yield* attempt(() =>
              mkdtemp(join(parent.path, `${SHARED_RESERVED_PREFIX}copy-`)),
            );
            return { parent, staging };
          }),
        );
        if (ready === "staged") return publishedIn(batch!, answered(join(batch!.stage, ...parts)));
        const { parent, staging } = ready;
        const target = batch !== undefined ? join(batch.stage, ...parts) : join(staging!, leaf);
        const removeStaging = Effect.promise(() =>
          staging === undefined
            ? Promise.resolve()
            : rm(staging, { recursive: true, force: true }).catch(() => undefined),
        );
        return yield* Effect.gen(function* () {
          const before = yield* usage();
          if (overQuota({ ...before, files: before.files + names.length }, 0)) return yield* noRoom;
          let total = 0;
          for (const path of names) {
            const at = path === "" ? target : join(target, ...path.split("/"));
            yield* attempt(async () => {
              await mkdir(dirname(at), { recursive: true, mode: 0o700 });
              if (batch !== undefined) await readyStage(batch);
            });
            yield* Effect.acquireUseRelease(
              attempt(() => open(at, "wx", 0o600)),
              (handle) =>
                streamFromMachine(
                  machine.reads,
                  machine.name,
                  path === "" ? source : `${source}/${path}`,
                  roots,
                  BROUGHT_BYTES_MAX - total,
                  (bytes) =>
                    Effect.gen(function* () {
                      total += bytes.length;
                      if (total > BROUGHT_BYTES_MAX) return yield* refuse(tooLarge);
                      if (overQuota(before, total)) return yield* noRoom;
                      yield* attempt(() => writeAll(handle, bytes));
                      if (place.quota !== undefined) sharedFolderGrew(place.root, bytes.length);
                    }),
                  { overLimit: tooLarge, visibleOnly: true },
                ).pipe(
                  Effect.mapError((error) => (typeof error === "string" ? refuse(error) : error)),
                ),
              (handle) => Effect.promise(() => handle.close().catch(() => undefined)),
            );
          }
          if (names.length === 0)
            yield* attempt(() => mkdir(target, { recursive: true, mode: 0o700 }));
          return yield* lockedFolder(
            place.root,
            Effect.gen(function* () {
              if (overQuota(yield* usage(), 0)) return yield* noRoom;
              if (batch !== undefined) return publishedIn(batch, answered(target));
              yield* attempt(async () => {
                const now = await stat(parent!.path, { bigint: true });
                if (
                  now.dev !== parent!.identity.dev ||
                  now.ino !== parent!.identity.ino ||
                  (await realPath(parent!.path)) !== parent!.real
                ) {
                  throw new Refusal(
                    "The folder copies go in changed while it was written, so nothing was kept",
                  );
                }
                await rm(dest, { recursive: true, force: true });
                await rename(target, dest);
              });
              return answered(dest);
            }),
          );
        }).pipe(Effect.ensuring(removeStaging));
      }),
    );
  });

const writeAll = async (handle: FileHandle, bytes: Buffer) => {
  let written = 0;
  while (written < bytes.length) {
    const { bytesWritten } = await handle.write(bytes, written, bytes.length - written);
    if (bytesWritten <= 0)
      throw new Refusal("The copy couldn't be written whole, so nothing was kept");
    written += bytesWritten;
  }
};

/** The most copies from other machines under way at once, all machines together. */
export const COPIES_MAX = 4;
/** The most copies from one machine under way at once. */
export const COPIES_PER_HOST_MAX = 2;

const copying = { all: 0, byHost: new Map<string, number>() };

const admittedCopy = <A, E>(
  machine: PlacedMachine,
  effect: Effect.Effect<A, E>,
): Effect.Effect<A, E | MockRefused> => {
  const key = machine.id ?? machine.name;
  return Effect.acquireUseRelease(
    Effect.suspend(() => {
      const mine = copying.byHost.get(key) ?? 0;
      if (copying.all >= COPIES_MAX || mine >= COPIES_PER_HOST_MAX) {
        return Effect.fail(
          refuse(
            `Gram is already copying ${mine >= COPIES_PER_HOST_MAX ? `${mine} files from ${machine.name}` : `${copying.all} files`}: ask again once those are done`,
          ),
        );
      }
      copying.all += 1;
      copying.byHost.set(key, mine + 1);
      return Effect.void;
    }),
    () => effect,
    () =>
      Effect.sync(() => {
        copying.all -= 1;
        const left = (copying.byHost.get(key) ?? 1) - 1;
        if (left <= 0) copying.byHost.delete(key);
        else copying.byHost.set(key, left);
      }),
  );
};
