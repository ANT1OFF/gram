import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { createHash, randomUUID } from "node:crypto";
import { openAsBlob, renameSync, rmSync, writeFileSync } from "node:fs";
import { link, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { errnoCode, fieldsOf, type ThreadId } from "@gram/contracts";
import { isStrictlyInside, relativeInside, tryRealPath } from "@gram/git";
import { attachmentsDir } from "../attachments/attachments.ts";
import { ServerConfig } from "../config.ts";
import { EventHub, isThreadRemoved } from "../events/event-hub.ts";
import type { OutsideService } from "./config.ts";
import { Embedding } from "./embedding.ts";
import { bytesOf } from "../shared/bytes.ts";
import { isGone, PART, pathOf, type Root, rootsOf, walk } from "./object-folders.ts";
import { callOutside, OutsideCallFailed } from "./outside.ts";
import * as Predicate from "effect/Predicate";

/** Where the deployment keeps a thread's agent sessions, by thread: deleted with the thread. */
export const SESSIONS_PREFIX = "sessions/";
/** The largest file sent or brought back; a larger one stays where it is. */
export const OBJECT_MAX_BYTES = 64 * 2 ** 20;
const SWEEP_EVERY = "10 seconds";
const LAST_SWEEP_WITHIN = "20 seconds";
const LIST_MAX = 200_000;
const LIST_MAX_BYTES = 64 * 2 ** 20;
const MANIFEST = "object-store.json";
const STAGING = "object-store-staging";
/** What is still to be deleted from the store, kept with the server's state. */
export const DELETES_FILE = "object-store-deletes.json";
const RESTORED_TOGETHER = 4;
const RESTORE_AGAIN_MOST_SECONDS = 300;
const NAME = "object store";

export interface ObjectStoreShape {
  /**
   * Copies the file at `real` (its real path, as it was checked) to `key`, soon and at most once
   * per change of the file. Nothing is sent if the file is no longer exactly there.
   */
  readonly put: (key: string, real: string) => Effect.Effect<void>;
  /**
   * Sends the file at `path`, one the walk would send, before this returns, so that whoever is told
   * of it next can count on it. One that can't be sent now goes with a later walk.
   */
  readonly keep: (path: string) => Effect.Effect<void>;
  /** Whether anything is sent now: a store is configured and the hosted features are on. */
  readonly on: Effect.Effect<boolean>;
  /**
   * Copies a file this server can't read where it is to `key`, soon and at most once per `stamp`
   * (`<size>:<mtime>` of the file where it is). `stage` is asked to write the file's bytes at a
   * path of this server's own and to say whether it did; that copy is sent, then removed. Nothing
   * is asked of `stage` for a stamp already sent, with the store off, or for a closed thread.
   */
  readonly putStaged: (
    key: string,
    stamp: string,
    stage: (path: string) => Effect.Effect<boolean>,
  ) => Effect.Effect<void>;
  /**
   * Brings `key` back to `path` when the file isn't there. Whether it is there now. Never
   * overwrites, and never fails: a store that can't be reached reads as a file still missing.
   */
  readonly fetch: (key: string, path: string) => Effect.Effect<boolean>;
  /** Keeps `text` under `key`, replacing what it held, before this returns. */
  readonly write: (key: string, text: string) => Effect.Effect<void, OutsideCallFailed>;
  /** The text under `key`; undefined when there is none, or it is over `OBJECT_MAX_BYTES`. */
  readonly read: (key: string) => Effect.Effect<string | undefined, OutsideCallFailed>;
  /** Deletes everything under `prefix`, asked again at each walk until the store confirms it. */
  readonly removeUnder: (prefix: string) => Effect.Effect<void>;
  /** One walk of the mirrored folders, now; the tests' way to wait for it. */
  readonly sweep: Effect.Effect<void>;
}

/** With no object store, or the hosted features off: nothing is sent and nothing is brought back. */
export const ObjectStore = Context.Reference<ObjectStoreShape>("@gram/server/ObjectStore", {
  defaultValue: () => ({
    put: () => Effect.void,
    keep: () => Effect.void,
    on: Effect.succeed(false),
    putStaged: () => Effect.void,
    fetch: () => Effect.succeed(false),
    write: () => Effect.void,
    read: () => Effect.succeed(undefined),
    removeUnder: () => Effect.void,
    sweep: Effect.void,
  }),
});

const STAGED_RETRY_AFTER_MS = 5 * 60_000;
const STAGED_TRIES_AT_ONCE = 2;

const objectPath = (key: string) => `/objects/${key.split("/").map(encodeURIComponent).join("/")}`;
const prefixPath = (prefix: string) => `/objects?prefix=${encodeURIComponent(prefix)}`;

const KEY_MAX = 1024;
const safeKey = (key: string): boolean =>
  key.length <= KEY_MAX &&
  key.isWellFormed() &&
  !/[\p{Cc}\\]/u.test(key) &&
  key.includes("/") &&
  key.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");

/** `attachments/<threadId>/<file>` for a file inside that thread's attachments folder. */
export const attachmentKey = (
  dataDir: string,
  threadId: ThreadId,
  path: string,
): string | undefined => {
  const root = join(attachmentsDir(dataDir), threadId) + sep;
  const at = resolve(path);
  if (!at.startsWith(root)) return undefined;
  const key = `attachments/${threadId}/${at.slice(root.length).split(sep).join("/")}`;
  return safeKey(key) ? key : undefined;
};

/** Brings back those of `paths` that are `threadId`'s attachments and aren't here. */
export const bringAttachments = (
  objects: Pick<ObjectStoreShape, "fetch">,
  dataDir: string,
  threadId: ThreadId,
  paths: Iterable<string>,
): Effect.Effect<void> =>
  Effect.forEach(
    paths,
    (path) => {
      const key = attachmentKey(dataDir, threadId, path);
      return key === undefined ? Effect.void : objects.fetch(key, resolve(path));
    },
    { concurrency: RESTORED_TOGETHER, discard: true },
  );

/** Where a thread's output outside its attachments is kept. */
export const outputKey = (threadId: ThreadId, path: string): string =>
  `outputs/${threadId}/${createHash("sha256").update(path).digest("hex").slice(0, 16)}/${
    basename(path).replaceAll(/[^A-Za-z0-9_.@ -]/g, "_") || "file"
  }`;

/** Where the record of a thread's changes on other machines is kept (`ThreadChanges`). */
export const changesKey = (threadId: ThreadId): string => `${changesPrefix(threadId)}changes.json`;
/** Where the commands a thread's agent takes are kept (`ThreadCommands`). */
export const commandsKey = (threadId: ThreadId): string =>
  `${changesPrefix(threadId)}commands.json`;
/** Where the names of the files in a thread's folders are kept (`ThreadFiles`). */
export const filesKey = (threadId: ThreadId): string => `${changesPrefix(threadId)}files.json`;
/** Everything the store holds of a thread's folders and its agent's commands. */
export const changesPrefix = (threadId: ThreadId): string => `changes/${threadId}/`;

const stampOf = ({ size, mtimeMs }: { size: number; mtimeMs: number }) =>
  `${size}:${Math.trunc(mtimeMs)}`;

interface Manifest {
  restored: boolean;
  objects: Record<string, string>;
  deletes: Array<string>;
}

const objectsOf = (objects: object): Record<string, string> =>
  Object.fromEntries(
    Object.entries(objects).filter(
      (entry: [string, unknown]): entry is [string, string] => typeof entry[1] === "string",
    ),
  );

const textsIn = (value: unknown): Array<string> =>
  Array.isArray(value) ? value.filter((each: unknown) => typeof each === "string") : [];

const readManifest = async (file: string): Promise<Manifest | undefined> => {
  try {
    const parsed = fieldsOf(JSON.parse(await readFile(file, "utf8")));
    const objects = parsed.get("objects");
    if (!Predicate.isObject(objects)) return undefined;
    return {
      restored: parsed.get("restored") === true,
      objects: objectsOf(objects),
      deletes: textsIn(parsed.get("deletes")),
    };
  } catch {
    return undefined;
  }
};

const readCapped = async (response: Response, max: number): Promise<Buffer | undefined> => {
  if (Number(response.headers.get("content-length") ?? "0") > max || response.body === null) {
    await response.body?.cancel().catch(() => undefined);
    return response.body === null ? Buffer.alloc(0) : undefined;
  }
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  for await (const value of bytesOf(response.body)) {
    size += value.byteLength;
    if (size > max) return undefined;
    chunks.push(value);
  }
  return Buffer.concat(chunks);
};

const make = (service: OutsideService, dataDir: string, on: Effect.Effect<boolean>) =>
  Effect.gen(function* () {
    const manifestFile = resolve(dataDir, MANIFEST);
    const loaded = yield* Effect.promise(() => readManifest(manifestFile));
    const manifest: Manifest = loaded ?? { restored: false, objects: {}, deletes: [] };
    const deletesFile = resolve(dataDir, DELETES_FILE);
    const owed = yield* Effect.promise(() =>
      readFile(deletesFile, "utf8").then(
        (text) => textsIn(JSON.parse(text)),
        () => [],
      ),
    );
    manifest.deletes = [...new Set([...manifest.deletes, ...owed])];
    let savedDeletes: string | undefined;
    const saveDeletes = Effect.sync(() => {
      const text = JSON.stringify(manifest.deletes);
      if (text === savedDeletes) return;
      try {
        if (manifest.deletes.length === 0) rmSync(deletesFile, { force: true });
        else {
          writeFileSync(`${deletesFile}.tmp`, text);
          renameSync(`${deletesFile}.tmp`, deletesFile);
        }
        savedDeletes = text;
      } catch (_theManifestStillHasThem) {}
    });
    let unsaved = false;
    const saveLock = yield* Semaphore.make(1);
    const saveManifest = saveLock.withPermits(1)(
      Effect.promise(async () => {
        if (!unsaved) return;
        unsaved = false;
        try {
          await mkdir(dirname(manifestFile), { recursive: true });
          await writeFile(`${manifestFile}.tmp`, JSON.stringify(manifest));
          await rename(`${manifestFile}.tmp`, manifestFile);
        } catch {
          unsaved = true;
        }
      }),
    );

    const skipped = new Set<string>();
    const skip = (key: string, why: string) =>
      Effect.gen(function* () {
        if (skipped.has(key)) return;
        skipped.add(key);
        yield* Effect.logWarning("a file is left out of the object store").pipe(
          Effect.annotateLogs({ key, why }),
        );
      });

    const roots = rootsOf(dataDir);
    let deleting: string | undefined;
    const backAt = (key: string) =>
      Effect.sync(() => {
        const over = manifest.deletes.filter((prefix) => key.startsWith(prefix));
        if (over.length === 0) return true;
        const mirrored = roots.some(
          (root) => root.deletedWithAnyOf !== undefined && key.split("/")[0] === root.prefix,
        );
        if (!mirrored || (deleting !== undefined && over.includes(deleting))) return false;
        manifest.deletes = manifest.deletes.filter((prefix) => !over.includes(prefix));
        unsaved = true;
        return true;
      });

    const send = (key: string, path: string, real: string, asked = false) =>
      Effect.gen(function* () {
        if (asked && !(yield* on)) return;
        if (!safeKey(key)) return yield* skip(key, "its name can't be a key");
        const info = yield* Effect.promise(() => lstat(path).catch(() => undefined));
        if (info === undefined || !info.isFile()) return;
        const owedBefore = manifest.deletes.length;
        if (!(yield* backAt(key))) return;
        if (manifest.deletes.length !== owedBefore) yield* saveDeletes;
        const stamp = stampOf(info);
        if (manifest.objects[key] === stamp) return;
        if (info.size > OBJECT_MAX_BYTES) return yield* skip(key, "over the size limit");
        if ((yield* Effect.promise(() => tryRealPath(path))) !== real) {
          return yield* skip(key, "it moved behind a link");
        }
        const body = yield* Effect.promise(() => openAsBlob(real));
        if (body.size !== info.size) return;
        yield* callOutside(NAME, service, {
          method: "PUT",
          path: objectPath(key),
          body,
          timeoutMs: 120_000,
        });
        manifest.objects[key] = stamp;
        unsaved = true;
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("couldn't send a file to the object store").pipe(
            Effect.annotateLogs({ key, cause: Cause.pretty(cause) }),
          ),
        ),
      );

    const keep: ObjectStoreShape["keep"] = (path) =>
      Effect.gen(function* () {
        const root = roots.find(({ dir }) => isStrictlyInside(dir, path));
        const real = yield* Effect.promise(() => tryRealPath(path));
        if (root === undefined || real === undefined) return;
        const below = relativeInside(root.dir, path)!.split(sep).join("/");
        yield* send(`${root.prefix}/${below}`, path, real, true);
      });

    const goneFrom = async (root: Root): Promise<ReadonlyArray<string>> => {
      const { deletedWithAnyOf } = root;
      if (deletedWithAnyOf === undefined) return [];
      if (await isGone(root.dir)) return [];
      const under = `${root.prefix}/`;
      const parts = new Set(
        Object.keys(manifest.objects)
          .filter((key) => key.startsWith(under))
          .flatMap((key) => deletedWithAnyOf(key.slice(under.length))),
      );
      const gone: Array<string> = [];
      for (const part of parts) {
        if (gone.some((larger) => `${under}${part}`.startsWith(larger))) continue;
        if (await isGone(pathOf(root, `${under}${part}`))) gone.push(`${under}${part}`);
      }
      return gone;
    };

    const leave = (prefix: string) => {
      for (const key of Object.keys(manifest.objects))
        if (key.startsWith(prefix)) delete manifest.objects[key];
      if (!manifest.deletes.includes(prefix)) manifest.deletes.push(prefix);
      unsaved = true;
    };

    const flushLock = yield* Semaphore.make(1);
    const flushDeletes = Effect.gen(function* () {
      const listed = manifest.deletes;
      for (const prefix of listed) {
        if (!manifest.deletes.includes(prefix)) continue;
        deleting = prefix;
        const done = yield* callOutside(NAME, service, {
          method: "DELETE",
          path: prefixPath(prefix),
          accept: [404],
        }).pipe(
          Effect.as(true),
          Effect.catch((error) =>
            Effect.logWarning("couldn't delete a thread's files from the object store").pipe(
              Effect.annotateLogs({ prefix, error: error.message }),
              Effect.as(false),
            ),
          ),
        );
        deleting = undefined;
        if (!done) continue;
        manifest.deletes = manifest.deletes.filter((each) => each !== prefix);
        unsaved = true;
      }
      if (listed.length > 0) yield* saveDeletes;
    }).pipe(flushLock.withPermits(1));

    const sweepNow = Effect.gen(function* () {
      if (!(yield* on)) return;
      const now = Date.now();
      for (const root of roots) {
        const gone = yield* Effect.promise(() => goneFrom(root));
        const realRoot = yield* Effect.promise(() => tryRealPath(root.dir));
        if (realRoot === undefined) continue;
        const files = yield* Effect.promise(() => walk(root.dir, root.keep));
        const unsentLike = async (prefix: string) => {
          for (const relative of files) {
            if (basename(relative) !== basename(prefix)) continue;
            const info = await lstat(join(root.dir, ...relative.split("/"))).catch(() => undefined);
            if (info === undefined || info.size > OBJECT_MAX_BYTES) continue;
            if (manifest.objects[`${root.prefix}/${relative}`] !== stampOf(info)) return true;
          }
          return false;
        };
        const perhapsMoved: Array<string> = [];
        for (const prefix of gone)
          if (yield* Effect.promise(() => unsentLike(prefix))) perhapsMoved.push(prefix);
        for (const prefix of gone) if (!perhapsMoved.includes(prefix)) leave(prefix);
        if (manifest.deletes.length > 0) yield* saveDeletes;
        for (const relative of files) {
          const below = relative.split("/");
          const { stillForMs } = root;
          if (stillForMs !== undefined) {
            const info = yield* Effect.promise(() =>
              lstat(join(root.dir, ...below)).catch(() => undefined),
            );
            if (info === undefined || now - info.mtimeMs < stillForMs) continue;
          }
          yield* send(
            `${root.prefix}/${relative}`,
            join(root.dir, ...below),
            join(realRoot, ...below),
          );
        }
        for (const prefix of perhapsMoved) {
          if (yield* Effect.promise(() => unsentLike(prefix))) continue;
          if (yield* Effect.promise(() => isGone(pathOf(root, prefix)))) leave(prefix);
        }
      }
      yield* saveManifest;
      if (manifest.deletes.length > 0) yield* saveDeletes;
      yield* flushDeletes;
      yield* saveManifest;
    });
    const sweepLock = yield* Semaphore.make(1);
    const sweep = sweepLock.withPermits(1)(sweepNow);

    const download = (key: string, path: string) =>
      Effect.gen(function* () {
        const response = yield* callOutside(NAME, service, {
          method: "GET",
          path: objectPath(key),
          accept: [404],
          timeoutMs: 120_000,
        });
        if (response.status === 404) return false;
        const bytes = yield* Effect.promise(() => readCapped(response, OBJECT_MAX_BYTES));
        if (bytes === undefined) return false;
        const part = `${path}.${randomUUID().slice(0, 8)}${PART}`;
        const placed = yield* Effect.promise(async () => {
          await mkdir(dirname(path), { recursive: true });
          try {
            await writeFile(part, bytes, { flag: "wx" });
            return await link(part, path).then(
              () => true,
              (error: unknown) => errnoCode(error) !== "EEXIST",
            );
          } finally {
            await rm(part, { force: true }).catch(() => undefined);
          }
        });
        const info = yield* Effect.promise(() => lstat(path).catch(() => undefined));
        if (info === undefined) return yield* Effect.fail("it couldn't be written here");
        if (!placed) return true;
        manifest.objects[key] = stampOf(info);
        unsaved = true;
        return true;
      });

    const fetch: ObjectStoreShape["fetch"] = (key, path) =>
      Effect.gen(function* () {
        const there = yield* Effect.promise(() => lstat(path).catch(() => undefined));
        if (there !== undefined) return true;
        if (!safeKey(key) || !(yield* on)) return false;
        return yield* download(key, path);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("couldn't bring a file back from the object store").pipe(
            Effect.annotateLogs({ key, cause: Cause.pretty(cause) }),
            Effect.as(false),
          ),
        ),
      );

    const restoreRoot = (root: Root) =>
      Effect.gen(function* () {
        const response = yield* callOutside(NAME, service, {
          method: "GET",
          path: prefixPath(`${root.prefix}/`),
        });
        const text = yield* Effect.promise(() => readCapped(response, LIST_MAX_BYTES));
        let keys: unknown;
        try {
          keys = fieldsOf(JSON.parse(text?.toString("utf8") ?? "")).get("keys");
        } catch {
          keys = undefined;
        }
        if (!Array.isArray(keys) || keys.length > LIST_MAX) {
          return yield* Effect.fail("the listing isn't a list of keys");
        }
        let restored = 0;
        let missed = 0;
        yield* Effect.forEach(
          textsIn(keys),
          (key) =>
            Effect.gen(function* () {
              const [prefix, ...below] = key.split("/");
              if (!safeKey(key) || prefix !== root.prefix) return;
              if (manifest.deletes.some((gone) => key.startsWith(gone))) return;
              if (manifest.objects[key] !== undefined) return;
              const path = join(root.dir, ...below);
              if (!(yield* Effect.promise(() => isGone(path)))) return;
              if (yield* download(key, path)) restored += 1;
            }).pipe(Effect.catchCause(() => Effect.sync(() => void (missed += 1)))),
          { concurrency: RESTORED_TOGETHER, discard: true },
        );
        return { restored, missed };
      });

    const restoreOnce = Effect.gen(function* () {
      if (manifest.restored || !(yield* on)) return true;
      let restored = 0;
      let missed = 0;
      for (const root of roots) {
        if (!root.restoredAtStart) continue;
        const done = yield* restoreRoot(root).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("couldn't restore a folder from the object store").pipe(
              Effect.annotateLogs({ folder: root.prefix, cause: Cause.pretty(cause) }),
              Effect.as({ restored: 0, missed: 1 }),
            ),
          ),
        );
        restored += done.restored;
        missed += done.missed;
      }
      if (missed === 0) {
        manifest.restored = true;
        unsaved = true;
      }
      yield* saveManifest;
      if (restored > 0 || missed > 0) {
        yield* Effect.logInfo("files restored from the object store", { restored, missed });
      }
      return missed === 0;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("couldn't restore files from the object store").pipe(
          Effect.annotateLogs({ cause: Cause.pretty(cause) }),
          Effect.as(false),
        ),
      ),
    );
    const triedOnce = yield* Deferred.make<void>();
    const restoreFolders = Effect.gen(function* () {
      yield* Effect.gen(function* () {
        for (let wait = 1; ; wait = Math.min(wait * 2, RESTORE_AGAIN_MOST_SECONDS)) {
          const whole = yield* restoreOnce;
          yield* Deferred.succeed(triedOnce, undefined);
          if (whole) return;
          yield* Effect.sleep(`${wait * 1000} millis`);
        }
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(triedOnce).pipe(Effect.timeoutOption("30 seconds"));
    });

    const write: ObjectStoreShape["write"] = (key, text) =>
      Effect.gen(function* () {
        if (!safeKey(key)) return yield* skip(key, "its name can't be a key");
        if (!(yield* on)) return;
        yield* callOutside(NAME, service, {
          method: "PUT",
          path: objectPath(key),
          bytes: Buffer.from(text, "utf8"),
          timeoutMs: 60_000,
        });
      });
    const read: ObjectStoreShape["read"] = (key) =>
      Effect.gen(function* () {
        if (!safeKey(key) || !(yield* on)) return undefined;
        const response = yield* callOutside(NAME, service, {
          method: "GET",
          path: objectPath(key),
          accept: [404],
          timeoutMs: 60_000,
        });
        if (response.status === 404) {
          yield* Effect.promise(async () => response.body?.cancel().catch(() => undefined));
          return undefined;
        }
        const bytes = yield* Effect.tryPromise({
          try: () => readCapped(response, OBJECT_MAX_BYTES),
          catch: () =>
            new OutsideCallFailed({
              service: NAME,
              status: undefined,
              message: `The ${NAME}'s answer was cut off`,
            }),
        });
        return bytes?.toString("utf8");
      });

    const removeUnder = (prefix: string) =>
      Effect.gen(function* () {
        if (!(yield* on)) return;
        leave(prefix);
        yield* saveManifest;
        yield* saveDeletes;
        yield* flushDeletes;
        yield* saveManifest;
      });

    const stagingDir = resolve(dataDir, STAGING);
    const failedStaged = new Map<
      string,
      { readonly stamp: string; readonly at: number; readonly tries: number }
    >();
    const sendStaged = (
      key: string,
      stamp: string,
      stage: (path: string) => Effect.Effect<boolean>,
    ) =>
      Effect.gen(function* () {
        if (!safeKey(key)) return yield* skip(key, "its name can't be a key");
        if (manifest.objects[key] === stamp) return;
        const before = failedStaged.get(key);
        const tries = before?.stamp === stamp ? before.tries : 0;
        if (
          before !== undefined &&
          tries >= STAGED_TRIES_AT_ONCE &&
          Date.now() - before.at < STAGED_RETRY_AFTER_MS
        )
          return;
        failedStaged.set(key, { stamp, at: Date.now(), tries: tries + 1 });
        const path = join(stagingDir, `${randomUUID()}${PART}`);
        yield* Effect.gen(function* () {
          yield* Effect.promise(() => mkdir(stagingDir, { recursive: true }));
          if (!(yield* stage(path))) return;
          const info = yield* Effect.promise(() => lstat(path).catch(() => undefined));
          if (info === undefined || !info.isFile()) return;
          if (info.size > OBJECT_MAX_BYTES) return yield* skip(key, "over the size limit");
          const body = yield* Effect.promise(() => openAsBlob(path));
          yield* callOutside(NAME, service, {
            method: "PUT",
            path: objectPath(key),
            body,
            timeoutMs: 120_000,
          });
          manifest.objects[key] = stamp;
          unsaved = true;
          failedStaged.delete(key);
        }).pipe(
          Effect.ensuring(Effect.promise(() => rm(path, { force: true }).catch(() => undefined))),
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("couldn't send another machine's file to the object store").pipe(
            Effect.annotateLogs({ key, cause: Cause.pretty(cause) }),
          ),
        ),
      );
    yield* Effect.promise(() =>
      rm(stagingDir, { recursive: true, force: true }).catch(() => undefined),
    );

    type Output =
      | { readonly key: string; readonly real: string }
      | {
          readonly key: string;
          readonly stamp: string;
          readonly stage: (path: string) => Effect.Effect<boolean>;
        };
    const pending = yield* Queue.unbounded<Output>();
    yield* Queue.take(pending).pipe(
      Effect.flatMap((output) =>
        Effect.gen(function* () {
          if (!(yield* on)) return;
          if (manifest.deletes.some((prefix) => output.key.startsWith(prefix))) return;
          if ("stage" in output) yield* sendStaged(output.key, output.stamp, output.stage);
          else yield* send(output.key, output.real, output.real);
          yield* saveManifest;
        }),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("sending an output to the object store failed").pipe(
          Effect.annotateLogs({ cause: Cause.pretty(cause) }),
        ),
      ),
      Effect.forever,
      Effect.forkScoped,
    );

    return {
      sweep,
      keep,
      fetch,
      write,
      read,
      restoreFolders,
      removeUnder,
      on,
      put: (key: string, real: string) => Queue.offer(pending, { key, real }).pipe(Effect.asVoid),
      putStaged: (key: string, stamp: string, stage: (path: string) => Effect.Effect<boolean>) =>
        Queue.offer(pending, { key, stamp, stage }).pipe(Effect.asVoid),
    };
  });

/** The store an embedding deployment configured; without one, `ObjectStore`'s default stands. */
export const ObjectStoreLive = Layer.unwrap(
  Effect.gen(function* () {
    const embedding = yield* Embedding;
    const service = embedding.config.objectStore;
    if (service === undefined) return Layer.empty;
    const config = yield* ServerConfig;
    const hub = yield* EventHub;
    return Layer.effect(
      ObjectStore,
      Effect.gen(function* () {
        const store = yield* make(service, config.dataDir, embedding.on);
        yield* store.restoreFolders;
        yield* Effect.addFinalizer(() =>
          store.sweep.pipe(
            Effect.timeoutOption(LAST_SWEEP_WITHIN),
            Effect.ignoreCause,
            Effect.interruptible,
          ),
        );
        yield* Effect.sleep(SWEEP_EVERY).pipe(
          Effect.andThen(store.sweep),
          Effect.catchCause((cause) =>
            Effect.logWarning("object store walk failed").pipe(
              Effect.annotateLogs({ cause: Cause.pretty(cause) }),
            ),
          ),
          Effect.forever,
          Effect.forkScoped,
        );
        yield* hub.internalEvents(isThreadRemoved, "object store cleanup").pipe(
          Stream.runForEach((event) =>
            Effect.andThen(
              store.removeUnder(`attachments/${event.threadId}/`),
              Effect.andThen(
                store.removeUnder(`outputs/${event.threadId}/`),
                Effect.andThen(
                  store.removeUnder(changesPrefix(event.threadId)),
                  store.removeUnder(`${SESSIONS_PREFIX}${event.threadId}/`),
                ),
              ),
            ),
          ),
          Effect.forkScoped,
        );
        return {
          put: store.put,
          keep: store.keep,
          on: store.on,
          putStaged: store.putStaged,
          fetch: store.fetch,
          write: store.write,
          read: store.read,
          removeUnder: store.removeUnder,
          sweep: store.sweep,
        };
      }),
    );
  }),
);
