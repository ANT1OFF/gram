import { SHARED_RESERVED_PREFIX } from "@gram/contracts/server";
import { realPath, relativeInside } from "@gram/git";
import * as Effect from "effect/Effect";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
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

const plainFolder = (folder: string) =>
  lstat(folder).then(
    (info) => info.isDirectory() && !info.isSymbolicLink(),
    () => false,
  );

const BATCH_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Removes the stages in `folder` older than `olderThanMs`: a request's that never finished. */
export const reclaimStages = async (folder: string, olderThanMs: number = STAGE_ORPHAN_MS) => {
  if (!(await plainFolder(folder))) return;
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

/** The marker a batch carries until a saved question claims it (`claimBatch`); reserved, hidden. */
export const UNCLAIMED = `${SHARED_RESERVED_PREFIX}unclaimed`;

/**
 * Makes `batch`'s stage the first time, holding the root's folder lock as `copyFromMachine` does,
 * with the `UNCLAIMED` marker in it; afterwards checks that the folder it is in is still the one
 * checked then. Call it before each write into the stage.
 */
export const readyStage = async (batch: CopyBatch): Promise<void> => {
  if (batch.started === undefined) {
    const folder = await plainFoldersDown(batch.root, [batch.folder]);
    await reclaimStages(folder.path);
    await mkdir(batch.stage, { mode: 0o700 });
    await writeFile(join(batch.stage, UNCLAIMED), "", { flag: "wx", mode: 0o600 });
    batch.started = { real: folder.real, identity: folder.identity };
  }
  await unchanged(batch);
};

/** Whether `parts` is already staged in `batch`, by this request naming the same source twice. */
export const stagedAlready = (batch: CopyBatch, parts: ReadonlyArray<string>): Promise<boolean> =>
  lstat(join(batch.stage, ...parts)).then(
    () => true,
    () => false,
  );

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

/** Takes the `UNCLAIMED` marker off `batch` once a saved question names it. Never fails. */
export const claimBatch = (batch: CopyBatch): Effect.Effect<void> =>
  Effect.suspend(() =>
    batch.started === undefined
      ? Effect.void
      : Effect.promise(() =>
          rm(join(batch.final, UNCLAIMED), { force: true }).catch(() => undefined),
        ),
  );

/**
 * Settles every published batch in `folder` that still carries the `UNCLAIMED` marker, made before
 * `markedBefore` (when the server started, so no request of its own is touched): one a saved question names (`named`) is claimed, and one none does, a request
 * that stopped between publishing and saving, is removed. A batch without the marker is a saved
 * question's and is never touched.
 */
export const settleUnclaimed = (
  folder: string,
  named: (published: string) => Effect.Effect<boolean>,
  markedBefore: number = Number.POSITIVE_INFINITY,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (!(yield* Effect.promise(() => plainFolder(folder)))) return;
    const entries = yield* Effect.promise(() =>
      readdir(folder, { withFileTypes: true }).catch(() => []),
    );
    for (const entry of entries) {
      if (!entry.isDirectory() || !BATCH_NAME.test(entry.name)) continue;
      const published = join(folder, entry.name);
      const marked = yield* Effect.promise(() =>
        lstat(join(published, UNCLAIMED)).then(
          (info) => info.mtimeMs < markedBefore,
          () => false,
        ),
      );
      if (!marked) continue;
      const claimed = yield* named(published);
      yield* Effect.promise(() =>
        (claimed
          ? rm(join(published, UNCLAIMED), { force: true })
          : rm(published, { recursive: true, force: true })
        ).catch(() => undefined),
      );
    }
  });
