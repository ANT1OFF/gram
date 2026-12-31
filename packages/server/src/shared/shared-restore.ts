import { InvalidState, type WorkspaceId } from "@gram/contracts";
import { isSharedHeldName, isSharedPath, isSharedWorkspaceId } from "@gram/contracts/server";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, open, readdir, rename, rm, rmdir, utimes } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ServerConfig } from "../config.ts";
import { Embedding } from "../embedding/embedding.ts";
import { makeKeyedLock } from "../git/keyed-lock.ts";
import { ServerRecords } from "../persistence/server-records.ts";
import { agreementOf, goesOnAfter, insisting, lastInBoth } from "./copy-history.ts";
import { SharedCopyFailed, type SharedCopyStore, sharedCopyStoreAt } from "./copy-store.ts";
import { SHARED_DIR, SHARED_SYNC_DIR } from "./shared-folders.ts";
import type { SharedLog, SharedVersion } from "./shared-log.ts";
import { SharedOrigin, type SharedOriginShape } from "./shared-origin.ts";
import { isSha256, SHARED_STORE_DIR } from "./store-bodies.ts";
import { hashFile, SHARED_MIRROR_MARKER } from "./tree.ts";

const TOGETHER = 16;
const BYTES_A_PLACE = 8 * 2 ** 20;
const STALLED_AFTER = "60 seconds";
const FETCHED_WITHIN = "5 minutes";
const ASKED_EVERY = Schedule.spaced("1 second");
const ASKED_AGAIN = 10;
const FAILS_FOR_MS = 10_000;

const codeOf = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error ? error.code : undefined;

const kindAt = (path: string): Promise<"file" | "folder" | "other" | undefined> =>
  lstat(path).then(
    (info) => (info.isFile() ? "file" : info.isDirectory() ? "folder" : "other"),
    (error: unknown) => {
      if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR") return undefined;
      throw error;
    },
  );

const underRealFolders = async (root: string, path: string): Promise<boolean> => {
  let at = root;
  for (const name of path.split("/").slice(0, -1)) {
    at = join(at, name);
    const kind = await kindAt(at);
    if (kind !== undefined && kind !== "folder") return false;
  }
  return true;
};

const synced = async (path: string) => {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
};

const writeDurably = async (path: string, bytes: Uint8Array | string) => {
  const partial = join(dirname(path), `.partial-${randomUUID()}`);
  const handle = await open(partial, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(partial, path);
};

const madeUnder = async (root: string, path: string): Promise<boolean> => {
  const names = path.split("/").slice(0, -1);
  let at = root;
  for (const name of names) {
    at = join(at, name);
    const kind = await kindAt(at);
    if (kind === undefined) await mkdir(at, { mode: 0o700 });
    else if (kind !== "folder") return false;
  }
  return true;
};

const visibleFiles = async (root: string): Promise<ReadonlyArray<string | undefined>> => {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries.flatMap((entry) => {
    if (entry.isDirectory()) return [];
    if (!entry.isFile()) return [undefined];
    const path = join(entry.parentPath, entry.name)
      .slice(root.length + 1)
      .replaceAll("\\", "/");
    return isSharedPath(path) ? [path] : [];
  });
};

const unready = (workspaceId: WorkspaceId) =>
  new InvalidState({
    message: `The shared folder of ${workspaceId} can't be brought back from the object store yet`,
  });

const stalled = (progress: { readonly bodies: number }) =>
  Effect.gen(function* () {
    for (;;) {
      const before = progress.bodies;
      yield* Effect.sleep(STALLED_AFTER);
      if (progress.bodies === before)
        return yield* new SharedCopyFailed({
          message: `Nothing came from the object store in ${STALLED_AFTER}`,
          why: "failed",
        });
    }
  });

interface Brought {
  readonly files: number;
  readonly missing: number;
}

interface Later {
  readonly both: number;
  readonly versions: ReadonlyArray<SharedVersion>;
  readonly agreements: ReadonlyMap<string, string>;
  readonly reads: ReadonlyArray<{ readonly path: string; readonly at: number }>;
}

/**
 * Brings shared folders under `dataDir` up to the deployment's copy, each before it is first opened:
 * all of one this disk knows nothing of, and the later changes of one from an older disk. A disk
 * that went another way is left alone. A file here that is neither what the log nor what the copy
 * has is an edit no log has yet, and stays. Everything is fetched first, then the files are written
 * and last the log, so one that was cut off is simply done again. It runs in `scope`, so a caller
 * that stops waiting doesn't end it.
 */
export const makeSharedOrigin = (
  dataDir: string,
  log: SharedLog,
  copy: SharedCopyStore,
  scope: Scope.Scope,
  on: Effect.Effect<boolean> = Effect.succeed(true),
): SharedOriginShape => {
  const fetching = Semaphore.makeUnsafe(TOGETHER);
  const progress = { bodies: 0 };
  const folderOf = (workspaceId: WorkspaceId) => join(dataDir, SHARED_DIR, workspaceId);
  const storeOf = (workspaceId: WorkspaceId) => join(dataDir, SHARED_STORE_DIR, workspaceId);
  const objectOf = (workspaceId: WorkspaceId, sha256: string) =>
    join(storeOf(workspaceId), "objects", sha256);

  const placesFor = (size: number) =>
    Math.min(TOGETHER, Math.max(1, Math.ceil(size / BYTES_A_PLACE)));

  const bringBody = (workspaceId: WorkspaceId, sha256: string, size: number) =>
    Effect.gen(function* () {
      const target = objectOf(workspaceId, sha256);
      if ((yield* Effect.tryPromise(() => kindAt(target))) === "file") return;
      yield* Effect.gen(function* () {
        const bytes = yield* copy.getBody(workspaceId, sha256).pipe(
          Effect.retry({
            schedule: ASKED_EVERY,
            times: ASKED_AGAIN,
            while: (error) => error.why === "failed",
          }),
        );
        if (bytes === undefined) return;
        if (createHash("sha256").update(bytes).digest("hex") !== sha256) return;
        yield* Effect.tryPromise(() => writeDurably(target, bytes));
      }).pipe(fetching.withPermits(placesFor(size)));
      progress.bodies += 1;
    });

  const apply = async (
    workspaceId: WorkspaceId,
    known: ReadonlyMap<string, SharedVersion>,
    versions: ReadonlyArray<SharedVersion>,
  ): Promise<Brought> => {
    const folder = folderOf(workspaceId);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const has = async (sha256: string | undefined) =>
      sha256 !== undefined && (await kindAt(objectOf(workspaceId, sha256))) === "file";
    const hashAt = async (path: string) => {
      if (!(await underRealFolders(folder, path))) return "other";
      const kind = await kindAt(join(folder, ...path.split("/")));
      return kind === "file" ? hashFile(join(folder, ...path.split("/"))) : kind;
    };
    const folders = new Set([folder]);
    const place = async (path: string, version: SharedVersion & { readonly sha256: string }) => {
      const target = join(folder, ...path.split("/"));
      const kind = await kindAt(target);
      if ((kind !== undefined && kind !== "file") || !(await madeUnder(folder, path))) return false;
      const aside = join(storeOf(workspaceId), `restoring-${randomUUID()}`);
      await copyFile(
        objectOf(workspaceId, version.sha256),
        aside,
        constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
      );
      await utimes(aside, version.at / 1000, version.at / 1000);
      await synced(aside);
      await rename(aside, target);
      for (let at = dirname(target); at.length >= folder.length; at = dirname(at)) folders.add(at);
      return true;
    };

    for (const left of await readdir(storeOf(workspaceId)))
      if (left.startsWith("restoring-")) await rm(join(storeOf(workspaceId), left));
    const latest = [...new Map(versions.map((each) => [each.path, each])).values()]
      .filter(({ path }) => isSharedPath(path) && !isSharedHeldName(path))
      .toSorted((a, b) => b.seq - a.seq);
    for (const { path, sha256 } of latest) {
      const before = known.get(path)?.sha256;
      if (sha256 !== undefined || before === undefined) continue;
      if ((await hashAt(path)) !== before) continue;
      const file = join(folder, ...path.split("/"));
      if (await has(before)) await rm(file);
      else await rename(file, objectOf(workspaceId, before));
      let at = dirname(file);
      while (at.length > folder.length && (await readdir(at)).length === 0) {
        await rmdir(at);
        folders.delete(at);
        at = dirname(at);
      }
      folders.add(at);
    }
    let files = 0;
    let missing = 0;
    for (const version of latest) {
      const { path, sha256 } = version;
      if (sha256 === undefined) continue;
      const now = await hashAt(path);
      if (now === sha256) {
        files += 1;
        continue;
      }
      if (now === "folder") missing += 1;
      if (now !== known.get(path)?.sha256) continue;
      if ((await has(sha256)) && (await place(path, { ...version, sha256 }))) {
        files += 1;
        continue;
      }
      missing += 1;
      if (now !== undefined) continue;
      for (const older of versions.toReversed()) {
        if (older.path !== path || older.sha256 === undefined || !(await has(older.sha256)))
          continue;
        await place(path, { ...older, sha256: older.sha256 });
        break;
      }
    }
    for (const each of folders) await synced(each);
    for (const each of [
      join(storeOf(workspaceId), "objects"),
      storeOf(workspaceId),
      dirname(storeOf(workspaceId)),
      dirname(folder),
    ])
      await synced(each);
    return { files, missing };
  };

  const agree = async (
    workspaceId: WorkspaceId,
    versions: ReadonlyArray<SharedVersion>,
    agreements: ReadonlyMap<string, string>,
  ) => {
    const folder = folderOf(workspaceId);
    const made = [...agreements].flatMap(([host, text]) => {
      const server = agreementOf(text)?.server;
      return server === undefined ? [] : [{ host, text, server }];
    });
    const [name, ...others] = new Set(made.map(({ server }) => server));
    if (name === undefined || others.length > 0) return;
    const latest = new Map(versions.map((each) => [each.path, each.sha256]));
    for (const path of await visibleFiles(folder))
      if (
        path === undefined ||
        (await hashFile(join(folder, ...path.split("/")))) !== latest.get(path)
      )
        return;
    for (const { host, text } of made) {
      const records = join(dataDir, SHARED_SYNC_DIR, host);
      await mkdir(records, { recursive: true, mode: 0o700 });
      await writeDurably(join(records, `${workspaceId}.json`), text);
      await synced(records);
    }
    await synced(join(dataDir, SHARED_SYNC_DIR));
    await writeDurably(join(folder, SHARED_MIRROR_MARKER), name);
    await synced(folder);
  };

  const finish = (workspaceId: WorkspaceId, { both, versions, agreements, reads }: Later) =>
    Effect.gen(function* () {
      const known = yield* log.latest(workspaceId);
      const { brought, kept } = yield* Effect.tryPromise(async () => {
        const done = await apply(workspaceId, known, versions);
        if (both === 0 && done.missing === 0) await agree(workspaceId, versions, agreements);
        const there = new Set(await readdir(join(storeOf(workspaceId), "objects")));
        return { brought: done, kept: there };
      });
      yield* log.durably(
        Effect.gen(function* () {
          yield* log.bringBack(
            workspaceId,
            both,
            versions.map((version) => ({
              ...version,
              kept: version.sha256 !== undefined && kept.has(version.sha256),
            })),
          );
          yield* Effect.forEach(reads, ({ path, at }) => log.read(workspaceId, path, at), {
            discard: true,
          });
        }),
      );
      yield* Effect.logInfo("shared folder: brought up to its copy in the object store").pipe(
        Effect.annotateLogs({ workspaceId, after: both, versions: versions.length, ...brought }),
      );
    });

  const fetched = (workspaceId: WorkspaceId) =>
    Effect.gen(function* () {
      const state = yield* insisting(copy.state(workspaceId));
      if (state.last === 0) return;
      const both = yield* lastInBoth(log, copy, workspaceId, state.last);
      if (both >= state.last || (yield* goesOnAfter(log, workspaceId, both))) return;
      const versions: Array<SharedVersion> = [];
      for (;;) {
        const page = yield* insisting(copy.versions(workspaceId, versions.at(-1)?.seq ?? both));
        if (page.length === 0) break;
        versions.push(...page);
      }
      yield* Effect.tryPromise(() =>
        mkdir(join(storeOf(workspaceId), "objects"), { recursive: true, mode: 0o700 }),
      );
      const held = new Set(state.bodies.filter(isSha256));
      const wanted = new Map(
        versions.flatMap(({ sha256, size }) => (sha256 === undefined ? [] : [[sha256, size]])),
      );
      const came = yield* Effect.forEach(
        [...wanted].filter(([sha256]) => held.has(sha256)),
        ([sha256, size]) => Effect.exit(bringBody(workspaceId, sha256, size)),
        { concurrency: TOGETHER },
      );
      for (const each of came) if (Exit.isFailure(each)) yield* each;
      const agreements =
        both === 0 ? yield* insisting(copy.agreements(workspaceId)) : new Map<string, string>();
      const reads = yield* insisting(copy.reads(workspaceId));
      return { both, versions, agreements, reads };
    });

  const catchUp = (workspaceId: WorkspaceId) =>
    Effect.gen(function* () {
      const later = yield* Effect.raceFirst(fetched(workspaceId), stalled(progress)).pipe(
        Effect.timeout(FETCHED_WITHIN),
      );
      if (later === undefined) return;
      yield* Effect.uninterruptible(finish(workspaceId, later));
    });

  const settled = new Set<WorkspaceId>();
  const failedAt = new Map<WorkspaceId, number>();
  const lock = makeKeyedLock<WorkspaceId>();
  const makeReady = (workspaceId: WorkspaceId) =>
    Effect.gen(function* () {
      if (settled.has(workspaceId)) return;
      const now = yield* Clock.currentTimeMillis;
      if (now - (failedAt.get(workspaceId) ?? Number.NEGATIVE_INFINITY) < FAILS_FOR_MS)
        return yield* unready(workspaceId);
      if (yield* on) {
        const failed = yield* catchUp(workspaceId).pipe(
          Effect.as(undefined),
          Effect.catchCause((cause) => {
            const absent = cause.reasons.some(
              (reason) =>
                reason._tag === "Fail" &&
                reason.error instanceof SharedCopyFailed &&
                reason.error.why === "absent",
            );
            return Effect.succeed(absent ? undefined : cause);
          }),
        );
        if (failed !== undefined) {
          yield* Effect.logError("shared folder: couldn't bring it up to its copy").pipe(
            Effect.annotateLogs({ workspaceId, cause: Cause.pretty(failed) }),
          );
          failedAt.set(workspaceId, yield* Clock.currentTimeMillis);
          return yield* unready(workspaceId);
        }
      }
      settled.add(workspaceId);
    });
  return {
    ready: (workspaceId) =>
      settled.has(workspaceId) || !isSharedWorkspaceId(workspaceId)
        ? Effect.void
        : lock
            .withLock(workspaceId, makeReady(workspaceId))
            .pipe(Effect.forkIn(scope), Effect.flatMap(Fiber.join)),
  };
};

/** The deployment's copy as the shared folders' origin, where there is an object store. */
export const SharedRestoreLive = Layer.unwrap(
  Effect.gen(function* () {
    const { config, on } = yield* Embedding;
    const service = config.objectStore;
    if (service === undefined) return Layer.empty;
    const { dataDir } = yield* ServerConfig;
    const { sharedLog } = yield* ServerRecords;
    return Layer.succeed(
      SharedOrigin,
      makeSharedOrigin(dataDir, sharedLog, sharedCopyStoreAt(service), yield* Effect.scope, on),
    );
  }),
);
