import { SHARED_RESERVED_PREFIX } from "@gram/contracts";
import { realPath, relativeInside } from "@gram/git";
import * as Effect from "effect/Effect";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { withFolderLock } from "../shared/folder-lock.ts";
import { MockRefused } from "./mocks.ts";

/** A refusal thrown inside a folder lock, whose message is the tool's. */
export class Refusal extends Error {}

const refuse = (message: string) => new MockRefused({ message });

/** The name a batch's stage takes: reserved, so the sync, the previews and the reads skip it. */
export const STAGE_PREFIX = `${SHARED_RESERVED_PREFIX}copy-`;

/** How old a stage must be before another request takes it for an orphan and removes it. */
export const STAGE_ORPHAN_MS = 60 * 60 * 1000;

interface Identity {
  readonly dev: bigint;
  readonly ino: bigint;
}

const sameIdentity = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino;

const isExists = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";

/**
 * Makes each folder of `parts` below `root`, one at a time, refusing one that is a link or isn't a
 * folder, and answers the last one's path, real path and identity: what a write into it is held to.
 */
export const plainFoldersDown = async (root: string, parts: ReadonlyArray<string>) => {
  const top = await lstat(root);
  if (!top.isDirectory()) throw new Refusal(`${root} isn't a folder`);
  const realRoot = await realPath(root);
  let at = root;
  for (const part of parts) {
    at = join(at, part);
    await mkdir(at, { mode: 0o700 }).catch((error: unknown) => {
      if (!isExists(error)) throw error;
    });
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
  return { path: at, real, identity: { dev, ino } };
};

/**
 * One request's copies into `folder` of `root`: staged together in `stage`, a reserved folder made
 * for this request alone, and published with one rename of `stage` to `final`, a name no copy had
 * before. Nothing an earlier card opens is ever replaced, and a request that fails publishes
 * nothing.
 */
export interface CopyBatch {
  readonly root: string;
  readonly folder: string;
  readonly stage: string;
  readonly final: string;
  /** The folder the stage was made in, as checked then; absent until the first copy. */
  started: { readonly real: string; readonly identity: Identity } | undefined;
  /** Each copy's path once published, with what it is, for the check after publishing. */
  readonly placed: Array<{ readonly path: string; readonly want: "file" | "dir" }>;
}

export const newCopyBatch = (root: string, folder: string): CopyBatch => {
  const id = randomUUID();
  return {
    root,
    folder,
    stage: join(root, folder, `${STAGE_PREFIX}${id}`),
    final: join(root, folder, id),
    started: undefined,
    placed: [],
  };
};

/** Where `path`, a published path of `batch`, is while it is staged; any other path as it is. */
export const stagedIn = (batch: CopyBatch | undefined, path: string): string => {
  if (batch === undefined) return path;
  const rel = relativeInside(batch.final, path);
  return rel === undefined ? path : rel === "" ? batch.stage : join(batch.stage, rel);
};

/** `path` with `batch`'s stage swapped for where it is published; any other path as it is. */
export const publishedIn = (batch: CopyBatch, path: string): string => {
  const rel = relativeInside(batch.stage, path);
  return rel === undefined ? path : rel === "" ? batch.final : join(batch.final, rel);
};

/** Removes the stages in `folder` older than `olderThanMs`: a request's that never finished. */
export const reclaimStages = async (folder: string, olderThanMs: number = STAGE_ORPHAN_MS) => {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const now = Date.now();
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(STAGE_PREFIX)) continue;
    const path = join(folder, entry.name);
    const info = await lstat(path).catch(() => undefined);
    if (info !== undefined && now - info.mtimeMs >= olderThanMs) {
      await rm(path, { recursive: true, force: true }).catch(() => undefined);
    }
  }
};

const unchanged = async (batch: CopyBatch) => {
  const started = batch.started!;
  const folder = join(batch.root, batch.folder);
  const same = await Promise.all([
    stat(folder, { bigint: true }),
    realPath(folder),
    realPath(batch.stage),
  ]).then(
    ([now, real, stage]) =>
      sameIdentity(now, started.identity) &&
      real === started.real &&
      stage === join(started.real, basename(batch.stage)),
    () => false,
  );
  if (!same) {
    throw new Refusal(
      "The folder copies go in changed while they were written, so nothing was kept",
    );
  }
};

/**
 * Writes `files` into `batch`'s stage under `parts`, making the stage first: run holding the root's
 * folder lock, as `copyFromMachine` does. The folder it is in is checked again before each write. A
 * copy already staged there by this request is kept as it is.
 */
export const writeIntoBatch = async (
  batch: CopyBatch,
  parts: ReadonlyArray<string>,
  files: ReadonlyArray<{ readonly path: string; readonly bytes: Buffer }>,
): Promise<void> => {
  if (batch.started === undefined) {
    const folder = await plainFoldersDown(batch.root, [batch.folder]);
    await reclaimStages(folder.path);
    await mkdir(batch.stage, { mode: 0o700 });
    batch.started = { real: folder.real, identity: folder.identity };
  }
  await unchanged(batch);
  const target = join(batch.stage, ...parts);
  if (
    await lstat(target).then(
      () => true,
      () => false,
    )
  )
    return;
  for (const file of files) {
    const at = file.path === "" ? target : join(target, ...file.path.split("/"));
    await mkdir(dirname(at), { recursive: true, mode: 0o700 });
    await unchanged(batch);
    await writeFile(at, file.bytes, { flag: "wx", mode: 0o600 });
  }
  if (files.length === 0) await mkdir(target, { recursive: true, mode: 0o700 });
};

/**
 * Publishes `batch` with one rename of its stage, holding the root's lock, while the folder it is
 * in is still the one checked; nothing when it staged nothing. On failure the stage is removed.
 */
export const commitBatch = (batch: CopyBatch): Effect.Effect<void, MockRefused> =>
  Effect.suspend(() =>
    batch.started === undefined
      ? Effect.void
      : Effect.tryPromise({
          try: () =>
            withFolderLock(batch.root, async () => {
              try {
                await unchanged(batch);
                await rename(batch.stage, batch.final);
              } catch (error) {
                await rm(batch.stage, { recursive: true, force: true }).catch(() => undefined);
                throw error;
              }
            }),
          catch: (error) =>
            refuse(
              error instanceof Refusal ? error.message : "Couldn't place the copies it brought",
            ),
        }),
  );

/** Removes what `batch` staged, and, once published, what it published: no card names it. */
export const discardBatch = (batch: CopyBatch): Effect.Effect<void> =>
  Effect.suspend(() =>
    batch.started === undefined
      ? Effect.void
      : Effect.promise(() =>
          withFolderLock(batch.root, async () => {
            await rm(batch.stage, { recursive: true, force: true });
            await rm(batch.final, { recursive: true, force: true });
          }).catch(() => undefined),
        ),
  );
