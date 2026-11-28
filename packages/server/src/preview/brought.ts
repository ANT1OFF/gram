import {
  isCredentialPath,
  isSharedPath,
  mockRefKind,
  pathName,
  SHARED_FILES_MAX,
  SHARED_FOLDER_MAX_BYTES,
  SHARED_RESERVED_PREFIX,
} from "@gram/contracts";
import { isInside, realPath, relativeInside } from "@gram/git";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { sanitizeAttachmentName } from "../attachments/attachments.ts";
import { readInCheckoutThere } from "../embedding/reply-files.ts";
import type { HostFileReads } from "../host/file-reads.ts";
import type { HostFiles } from "../host/files.ts";
import { withFolderLock } from "../shared/folder-lock.ts";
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

class Refusal extends Error {}

const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 10);

const sharedFolderName = (raw: string) => {
  const safe = sanitizeAttachmentName(raw);
  return safe.startsWith(SHARED_RESERVED_PREFIX) ? `x${safe}` : safe;
};

const hidden = (path: string) => path.split("/").some((part) => part.startsWith("."));

const sameFolder = (a: { dev: bigint; ino: bigint }, b: { dev: bigint; ino: bigint }) =>
  a.dev === b.dev && a.ino === b.ino;

const plainFoldersDown = async (root: string, parts: ReadonlyArray<string>) => {
  const top = await lstat(root);
  if (!top.isDirectory()) throw new Refusal(`${root} isn't a folder`);
  const realRoot = await realPath(root);
  let at = root;
  let created: string | undefined;
  for (const part of parts) {
    at = join(at, part);
    const made = await mkdir(at, { mode: 0o700 }).then(
      () => true,
      (error: unknown) => {
        const exists =
          typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
        if (!exists) throw error;
        return false;
      },
    );
    if (made) created ??= at;
    const info = await lstat(at);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Refusal(
        `${part} in the folder copies go in isn't a plain folder, so nothing was written`,
      );
    }
  }
  const real = await realPath(at);
  if (real !== join(realRoot, ...parts)) {
    throw new Refusal("The folder copies go in leads somewhere else, so nothing was written");
  }
  const { dev, ino } = await stat(at, { bigint: true });
  return { path: at, real, identity: { dev, ino }, created };
};

const usageExcept = async (root: string, except: string) => {
  let bytes = 0;
  let files = 0;
  const pending = [root];
  while (pending.length > 0) {
    const dir = pending.pop()!;
    const entries: Dirent[] = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (isInside(except, path)) continue;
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
 * plain folder here, and moved into place only while that folder is still the one checked. Answers
 * the copy of `remote` itself. Only a host that also refuses its own secret places
 * (`file-parts-secrets`) is copied from. The quota is counted and the copy published holding the
 * place's lock, so two copies at once can't both pass one count. `made` gets the copy when it is a
 * new one, as `takeBackCopies` takes it back.
 */
export const copyFromMachine = (
  machine: PlacedMachine,
  remote: string,
  roots: ReadonlyArray<string>,
  want: Want,
  place: BroughtPlace,
  made?: Array<MadeCopy>,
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
    const parents = [
      ...(place.folder === "" ? [] : [place.folder]),
      `${sharedFolderName(machine.name)}-${digest(`${machine.id ?? machine.name}\u0000${source}`)}`,
    ];
    const leaf = sharedFolderName(name);
    const tooLarge = `${name} is over the ${BROUGHT_BYTES_MAX / 2 ** 20} MB Gram brings from ${machine.name}`;
    const names = !withFolder
      ? [""]
      : yield* machine.files.names(source).pipe(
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
    let total = 0;
    const read: Array<{ readonly path: string; readonly bytes: Buffer }> = [];
    for (const path of names) {
      const there = path === "" ? source : `${source}/${path}`;
      const file = yield* readInCheckoutThere(
        machine.reads,
        machine.name,
        there,
        roots,
        BROUGHT_BYTES_MAX - total,
        tooLarge,
        true,
      ).pipe(Effect.mapError(refuse));
      total += file.bytes.length;
      if (total > BROUGHT_BYTES_MAX) return yield* refuse(tooLarge);
      read.push({ path, bytes: file.bytes });
    }
    const dest = join(place.root, ...parents, leaf);
    const publish = Effect.tryPromise({
      try: () =>
        withFolderLock(place.root, async () => {
          if (place.quota !== undefined) {
            const used = await usageExcept(place.root, dest);
            if (
              used.bytes + total > place.quota.maxBytes ||
              used.files + read.length > place.quota.maxFiles
            ) {
              throw new Refusal(
                `The shared folder has no room for ${name} from ${machine.name}: clear old attachments/ there first`,
              );
            }
          }
          const parent = await plainFoldersDown(place.root, parents);
          const staging = await mkdtemp(join(parent.path, `${SHARED_RESERVED_PREFIX}copy-`));
          let kept = false;
          try {
            for (const file of read) {
              const target =
                file.path === ""
                  ? join(staging, leaf)
                  : join(staging, leaf, ...file.path.split("/"));
              await mkdir(dirname(target), { recursive: true, mode: 0o700 });
              await writeFile(target, file.bytes, { flag: "wx", mode: 0o600 });
            }
            if (read.length === 0) await mkdir(join(staging, leaf), { mode: 0o700 });
            const now = await stat(parent.path, { bigint: true });
            if (
              !sameFolder(now, parent.identity) ||
              (await realPath(parent.path)) !== parent.real
            ) {
              throw new Refusal(
                "The folder copies go in changed while it was written, so nothing was kept",
              );
            }
            if (made !== undefined) {
              made.push({ root: place.root, parents, dest, staging, staged: join(staging, leaf) });
              kept = true;
            } else {
              await rm(dest, { recursive: true, force: true });
              await rename(join(staging, leaf), dest);
            }
          } finally {
            if (!kept) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
          }
          return withFolder && want !== "dir" ? join(dest, pathName(remote)) : dest;
        }),
      catch: (error) =>
        refuse(
          error instanceof Refusal
            ? error.message
            : `Couldn't keep a copy of ${name} from ${machine.name}`,
        ),
    });
    return yield* publish;
  });

/**
 * A copy `copyFromMachine` made for a request, staged under a reserved name beside where it goes
 * (`.gram-copy-…`, which the sync, the previews and the reads leave alone) until the request is
 * kept (`keepCopies`) or not (`takeBackCopies`).
 */
export interface MadeCopy {
  readonly root: string;
  readonly parents: ReadonlyArray<string>;
  readonly dest: string;
  readonly staging: string;
  readonly staged: string;
}

/** Where `path`, a path in a copy `copyFromMachine` answered, is while `copy` is still staged. */
export const stagedPathOf = (copy: MadeCopy, path: string): string | undefined => {
  const rel = relativeInside(copy.dest, path);
  return rel === undefined ? undefined : rel === "" ? copy.staged : join(copy.staged, rel);
};

/** Drops each of `made`'s staged copy: nothing of a refused request is ever placed. Never fails. */
export const takeBackCopies = (made: ReadonlyArray<MadeCopy>): Effect.Effect<void> =>
  Effect.forEach(
    made,
    (copy) =>
      Effect.promise(() =>
        withFolderLock(copy.root, () => rm(copy.staging, { recursive: true, force: true })).catch(
          () => undefined,
        ),
      ),
    { discard: true },
  );

/**
 * Places each of `made` where it goes, in order, holding its place's lock, once the request it was
 * made for is accepted: only into the folder it was staged in, still a plain folder at its real path.
 */
export const keepCopies = (made: ReadonlyArray<MadeCopy>): Effect.Effect<void, MockRefused> =>
  Effect.forEach(
    made,
    (copy) =>
      Effect.tryPromise({
        try: () =>
          withFolderLock(copy.root, async () => {
            try {
              const parent = await plainFoldersDown(copy.root, copy.parents);
              if (dirname(copy.dest) !== parent.path) {
                throw new Refusal("The folder copies go in changed, so nothing was kept");
              }
              await rm(copy.dest, { recursive: true, force: true });
              await rename(copy.staged, copy.dest);
            } finally {
              await rm(copy.staging, { recursive: true, force: true }).catch(() => undefined);
            }
          }),
        catch: (error) =>
          refuse(error instanceof Refusal ? error.message : "Couldn't place a copy it brought"),
      }),
    { discard: true },
  );
