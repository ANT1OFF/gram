import type { WorkspaceId } from "@gram/contracts";
import { SHARED_FILE_MAX_BYTES, SHARED_PART_BYTES, type SharedPart } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, copyFile, lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SharedSide } from "./sync.ts";
import { syncFolder } from "./held-files.ts";
import { hashFile, type SetAside, type SharedTree } from "./tree.ts";

/** Where the control plane keeps each workspace's bodies, by hash, under its data folder. */
export const SHARED_STORE_DIR = "shared-store";

/**
 * The most bytes of replaced files one workspace's store holds set aside at once, waiting to be
 * hashed and kept, counted as they are on disk each time (a file set aside can still grow) with
 * the machines' versions on their way in: past it a write replaces the file as it did before the
 * store, and its version is logged as not kept.
 */
export const SHARED_STAGING_MAX_BYTES = 512 * 2 ** 20;

/** Whether `value` is a SHA-256 in hex, as a body's name in the store must be. */
export const isSha256 = (value: string) => /^[0-9a-f]{64}$/.test(value);

/** What became of a body the store was given: kept now, kept already, or not kept, and why. */
export type BodyKept = "kept" | "had" | "full" | "changed" | "failed";

const codeOf = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined;

const isPlainFile = (path: string) =>
  lstat(path).then(
    (info) => info.isFile(),
    (error: unknown) => {
      if (codeOf(error) === "ENOENT") return false;
      throw error;
    },
  );

const namesIn = (folder: string) =>
  readdir(folder).catch((error: unknown) => {
    if (codeOf(error) === "ENOENT") return [];
    throw error;
  });

const bytesIn = async (folder: string, counts: (name: string) => boolean = () => true) => {
  let bytes = 0;
  for (const name of (await namesIn(folder)).filter(counts)) {
    const info = await lstat(join(folder, name)).catch((error: unknown) => {
      if (codeOf(error) === "ENOENT") return undefined;
      throw error;
    });
    if (info?.isFile() === true) bytes += info.size;
  }
  return bytes;
};

/** A file in the store's staging, and how to remove it. */
export const stagedAt = (path: string): SetAside => ({
  path,
  drop: () => rm(path, { force: true }).catch(() => undefined),
});

const promised = <A>(run: () => Promise<A>) => Effect.tryPromise(run);

const synced = async (path: string) => {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
};

const unique = () => `${Date.now()}-${randomBytes(8).toString("hex")}`;

const PARTIAL = ".partial-";

interface Room {
  kept: number | undefined;
  coming: number;
}

/**
 * The bodies of one control plane's store: `objects/<sha256>` under each workspace's folder in
 * `<dataDir>/shared-store/`, at most `maxBytes` of them, and `staged/`, the replaced files set
 * aside for them, at most `SHARED_STAGING_MAX_BYTES`. Room that can't be counted is no room. A
 * body is copied privately beside the objects, hashed, flushed to disk and only then named by its
 * hash, and its folder is flushed before it counts as kept: so a writer that still holds a file
 * set aside never changes what the store holds, and a body the store says it has survives a power
 * loss. A body found already there is hashed and flushed once in this process before it is taken
 * as kept (an earlier release named bodies it hadn't flushed), and removed if its bytes aren't
 * its name's.
 */
export const storeBodies = (dataDir: string, maxBytes: number) => {
  const rooms = new Map<WorkspaceId, Room>();
  const sound = new Map<WorkspaceId, Set<string>>();
  const soundOf = (workspaceId: WorkspaceId) => {
    let known = sound.get(workspaceId);
    if (known === undefined) {
      known = new Set();
      sound.set(workspaceId, known);
    }
    return known;
  };
  const foldersFlushed = new Set<WorkspaceId>();
  const roomOf = (workspaceId: WorkspaceId) => {
    let room = rooms.get(workspaceId);
    if (room === undefined) {
      room = { kept: undefined, coming: 0 };
      rooms.set(workspaceId, room);
    }
    return room;
  };
  const folderOf = (workspaceId: WorkspaceId) => join(dataDir, SHARED_STORE_DIR, workspaceId);
  const objectsOf = (workspaceId: WorkspaceId) => join(folderOf(workspaceId), "objects");
  const stagedOf = (workspaceId: WorkspaceId) => join(folderOf(workspaceId), "staged");

  const stagingFits = async (workspaceId: WorkspaceId, size: number) => {
    const staged = await bytesIn(stagedOf(workspaceId)).catch(() => undefined);
    return (
      staged !== undefined && staged + roomOf(workspaceId).coming + size <= SHARED_STAGING_MAX_BYTES
    );
  };

  const counted = async (workspaceId: WorkspaceId) => {
    const room = roomOf(workspaceId);
    room.kept ??= await bytesIn(objectsOf(workspaceId), isSha256);
    return room;
  };

  const claim = async (
    workspaceId: WorkspaceId,
    held: string,
    size: number,
  ): Promise<string | undefined> => {
    if (!(await stagingFits(workspaceId, size))) return undefined;
    try {
      await mkdir(stagedOf(workspaceId), { recursive: true, mode: 0o700 });
      const path = join(stagedOf(workspaceId), unique());
      await rename(held, path);
      return path;
    } catch {
      return undefined;
    }
  };

  const flushFolders = async (workspaceId: WorkspaceId) => {
    const objects = objectsOf(workspaceId);
    await syncFolder(objects);
    if (foldersFlushed.has(workspaceId)) return;
    for (let folder = dirname(objects); folder !== dirname(dataDir); folder = dirname(folder)) {
      await syncFolder(folder);
      if (folder === dirname(folder)) break;
    }
    foldersFlushed.add(workspaceId);
  };

  const drop = async (workspaceId: WorkspaceId, sha256: string) => {
    if (!isSha256(sha256)) return 0;
    const path = join(objectsOf(workspaceId), sha256);
    const info = await lstat(path).catch(() => undefined);
    if (info?.isFile() !== true) return 0;
    soundOf(workspaceId).delete(sha256);
    await rm(path, { force: true });
    const room = roomOf(workspaceId);
    if (room.kept !== undefined) room.kept = Math.max(0, room.kept - info.size);
    return info.size;
  };

  const holdsSound = async (workspaceId: WorkspaceId, sha256: string): Promise<boolean> => {
    if (!isSha256(sha256)) return false;
    const target = join(objectsOf(workspaceId), sha256);
    if (!(await isPlainFile(target))) return false;
    if (soundOf(workspaceId).has(sha256)) return true;
    if ((await hashFile(target)) !== sha256) {
      await drop(workspaceId, sha256);
      return false;
    }
    await synced(target);
    await flushFolders(workspaceId);
    soundOf(workspaceId).add(sha256);
    return true;
  };

  const keep = (
    workspaceId: WorkspaceId,
    sha256: string,
    from: { readonly take: string } | { readonly copy: string; readonly tree: SharedTree },
    makeRoom: (wanted: number) => Effect.Effect<void> = () => Effect.void,
  ): Effect.Effect<BodyKept, unknown> => {
    const objects = objectsOf(workspaceId);
    const target = join(objects, sha256);
    const into = join(objects, `${PARTIAL}${unique()}`);
    return Effect.gen(function* () {
      if (!isSha256(sha256)) return "changed" as const;
      if (yield* promised(() => holdsSound(workspaceId, sha256))) return "had" as const;
      const room = yield* promised(() => counted(workspaceId));
      const fits = (wanted: number) => (room.kept ?? 0) + wanted <= maxBytes;
      yield* promised(() => mkdir(objects, { recursive: true, mode: 0o700 }));
      let size: number;
      if ("take" in from) {
        const taken = yield* promised(() => lstat(from.take));
        if (!taken.isFile()) return "changed" as const;
        if (taken.size > maxBytes) return "full" as const;
        yield* promised(() =>
          copyFile(from.take, into, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE),
        );
        size = (yield* promised(() => lstat(into))).size;
        if (size > maxBytes) return "full" as const;
      } else {
        const copied = yield* from.tree.snapshot(from.copy, into, (wanted) => wanted <= maxBytes);
        if (copied === "refused") return "full" as const;
        if (copied === "gone") return "changed" as const;
        size = copied;
      }
      if ((yield* promised(() => hashFile(into))) !== sha256) return "changed" as const;
      if (!fits(size)) yield* makeRoom(size);
      if (!fits(size)) return "full" as const;
      yield* promised(() => chmod(into, 0o600));
      yield* promised(() => synced(into));
      yield* promised(() => rename(into, target));
      yield* promised(() =>
        flushFolders(workspaceId).catch(async (error: unknown) => {
          await rm(target, { force: true });
          throw error;
        }),
      );
      room.kept = (room.kept ?? 0) + size;
      soundOf(workspaceId).add(sha256);
      return "kept" as const;
    }).pipe(
      Effect.ensuring(
        Effect.promise(async () => {
          if ("take" in from) await rm(from.take, { force: true }).catch(() => undefined);
          await rm(into, { force: true }).catch(() => {
            roomOf(workspaceId).kept = undefined;
          });
        }),
      ),
      Effect.uninterruptible,
    );
  };

  const used = (workspaceId: WorkspaceId) => rooms.get(workspaceId)?.kept;

  const present = async (workspaceId: WorkspaceId) =>
    new Set((await namesIn(objectsOf(workspaceId))).filter(isSha256));

  const clearPartials = async (workspaceId: WorkspaceId) => {
    const left = (await namesIn(objectsOf(workspaceId))).filter((name) => name.startsWith(PARTIAL));
    for (const name of left) await rm(join(objectsOf(workspaceId), name), { force: true });
    return left.length;
  };

  const fetch = (
    workspaceId: WorkspaceId,
    host: SharedSide,
    path: string,
    first: SharedPart,
    sha256: string,
    enough: () => boolean,
  ): Effect.Effect<SetAside | undefined, unknown> =>
    Effect.gen(function* () {
      const size = first.size;
      if (first.sha256 !== sha256 || !isSha256(sha256) || size > SHARED_FILE_MAX_BYTES)
        return undefined;
      if (!(yield* Effect.promise(() => stagingFits(workspaceId, size)))) return undefined;
      const room = roomOf(workspaceId);
      room.coming += size;
      const release = () => {
        room.coming -= size;
      };
      const staged = join(stagedOf(workspaceId), unique());
      const whole = yield* Effect.acquireUseRelease(
        Effect.tryPromise(async () => {
          await mkdir(stagedOf(workspaceId), { recursive: true, mode: 0o700 });
          return open(staged, "wx", 0o600);
        }),
        (handle) =>
          Effect.gen(function* () {
            let offset = 0;
            let part = first;
            for (;;) {
              if (part.sha256 !== sha256 || part.size !== size) return false;
              const bytes = Buffer.from(part.data, "base64");
              if (bytes.length === 0 || offset + bytes.length > size) return offset === size;
              yield* Effect.tryPromise(() => handle.write(bytes, 0, bytes.length, offset));
              offset += bytes.length;
              if (offset === size) return true;
              if (enough()) return false;
              part = yield* host.read(path, offset, SHARED_PART_BYTES);
            }
          }),
        (handle) => Effect.promise(() => handle.close()),
      ).pipe(
        Effect.onExit((exit) =>
          exit._tag === "Success" && exit.value
            ? Effect.void
            : Effect.promise(() => rm(staged, { force: true })),
        ),
        Effect.ensuring(Effect.sync(release)),
      );
      return whole ? stagedAt(staged) : undefined;
    });

  const stagedFor = async (workspaceId: WorkspaceId) => {
    await mkdir(stagedOf(workspaceId), { recursive: true, mode: 0o700 });
    return join(stagedOf(workspaceId), unique());
  };

  const clearStaged = (workspaceId: WorkspaceId) =>
    Effect.promise(() =>
      rm(stagedOf(workspaceId), { recursive: true, force: true }).catch(() => undefined),
    );

  return {
    claim,
    keep,
    /**
     * Whether the store holds `sha256`'s body whole and on disk: hashed and flushed the first
     * time this process meets it, and dropped when its bytes aren't its name's.
     */
    holdsSound,
    used,
    present,
    drop,
    clearPartials,
    fetch,
    /** A new name in staging, for a copy the caller makes and hands to `keep` as `take`. */
    stagedFor,
    clearStaged,
    folderOf,
    maxBytes,
  };
};

export type StoreBodies = ReturnType<typeof storeBodies>;
