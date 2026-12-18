import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { lstat, mkdir, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import type { DatabaseSync as Database } from "node:sqlite";
import { errnoCode, fieldsOf } from "@gram/contracts";
import { isInside, tryRealPathSync } from "@gram/git";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import { sha256File } from "./store.ts";

interface TreeEntry {
  readonly path: string;
  readonly full: string;
  readonly kind: "file" | "other";
  readonly size: number;
  readonly executable: boolean;
  readonly stamp: string;
}

const entriesOf = async (root: string): Promise<ReadonlyArray<TreeEntry>> => {
  const out: Array<TreeEntry> = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const full = join(entry.parentPath, entry.name);
    const info = await lstat(full, { bigint: true });
    out.push({
      path: relative(root, full).split(sep).join("/"),
      full,
      kind: info.isFile() ? "file" : "other",
      size: Number(info.size),
      executable: (info.mode & 0o111n) !== 0n,
      stamp: `${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.ino}:${info.mode}:${info.nlink}`,
    });
  }
  return out.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
};

/**
 * One SHA-256 over every file under `root`: its path, size, whether it is executable, and its own
 * SHA-256, in path order. Anything that isn't a plain file (a link, a device) is counted as such,
 * so it never matches a digest taken of the extracted package, which holds none. A file added,
 * removed, changed or made executable changes the digest.
 */
export const treeDigest = async (root: string): Promise<string> => {
  const hash = createHash("sha256");
  for (const entry of await entriesOf(root)) {
    const content = entry.kind === "file" ? await sha256File(entry.full) : "not-a-file";
    hash.update(`${entry.path}\0${entry.size}\0${entry.executable ? "x" : "-"}\0${content}\n`);
  }
  return hash.digest("hex");
};

const verified = new Map<string, { readonly stamps: string; readonly digest: string }>();

/**
 * Whether the tree at `root` still has the digest `expected`. The first check in a process hashes
 * every file (Copilot's runtime is 243 MB: about 0.15 s on an Apple M-series disk, about 0.7 s
 * on linux-x64); later ones only `lstat` each file (a few ms), and hash again once any
 * file's size, mtime, ctime (which no one can set back), inode, mode or link count changed, or a
 * file came or went. It guards against corruption and partial installs, not against someone
 * writing the person's own files on purpose, who could rewrite the receipt as well.
 */
export const treeIntact = async (root: string, expected: string): Promise<boolean> => {
  let entries: ReadonlyArray<TreeEntry>;
  try {
    entries = await entriesOf(root);
  } catch {
    return false;
  }
  const stamps = entries.map((entry) => `${entry.path}=${entry.stamp}`).join("\n");
  const known = verified.get(root);
  if (known !== undefined && known.stamps === stamps) return known.digest === expected;
  const digest = await treeDigest(root).catch(() => "");
  verified.set(root, { stamps, digest });
  return digest === expected;
};

let sqlite: typeof Database | undefined;
const databaseSync = () =>
  (sqlite ??=
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `require` is untyped; node:sqlite is the module its declarations describe
    (createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: typeof Database })
      .DatabaseSync);

const busy = (error: unknown) =>
  /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(
    `${errnoCode(error) ?? ""} ${String(fieldsOf(error).get("errstr") ?? "")} ${String(error)}`,
  );

const closeQuietly = (db: Database) => {
  try {
    db.close();
  } catch (_alreadyClosed) {}
};

const tryLock = (path: string, mode: "exclusive" | "shared"): Database | undefined => {
  let db: Database | undefined;
  try {
    db = new (databaseSync())(path, { timeout: 0 });
    db.exec("PRAGMA journal_mode = MEMORY;");
    if (mode === "exclusive") db.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;");
    else {
      db.exec("BEGIN;");
      db.prepare("SELECT count(*) FROM sqlite_master").get();
    }
    return db;
  } catch (error) {
    if (db !== undefined) closeQuietly(db);
    if (busy(error)) return undefined;
    throw error;
  }
};

/** A lock in a Copilot runtime store couldn't be taken: why, in words for the person. */
export class StoreLockFailed extends Data.TaggedError("StoreLockFailed")<{
  readonly message: string;
  /** The store's filesystem can't be trusted to lock: no wait or retry will change that. */
  readonly unlockable?: true;
}> {}

/** Installs and prunes, one at a time in a store, across every Gram process: held exclusively. */
export const INSTALL_LOCK = "install.lock";
/** Held shared by every session running from the store; prune runs only when none does. */
export const IN_USE_LOCK = "in-use.lock";

const LOCK_POLL_MS = 250;
const INSTALL_WAIT_MS = 15 * 60_000;
const IN_USE_WAIT_MS = 30_000;

/**
 * Linux filesystems Gram installs Copilot's runtime on: those kept on this machine, where the
 * kernel arbitrates file locks between its processes. Encrypted homes (`ecryptfs`, `gocryptfs`) and
 * NTFS mounts (`ntfs3`, `fuseblk`) are local too. A network filesystem isn't, nor is any type not
 * named here: Gram can't tell from inside one process whether another machine shares the folder,
 * and a probe can't either, so an unknown type is refused with what to do instead.
 */
export const LOCAL_LINUX_FILESYSTEMS: ReadonlySet<string> = new Set([
  "ext2",
  "ext3",
  "ext4",
  "xfs",
  "btrfs",
  "f2fs",
  "zfs",
  "bcachefs",
  "jfs",
  "nilfs2",
  "reiserfs",
  "tmpfs",
  "ramfs",
  "overlay",
  "ecryptfs",
  "fuse.gocryptfs",
  "fuse.encfs",
  "ntfs",
  "ntfs3",
  "fuseblk",
  "vfat",
  "exfat",
  "hfsplus",
]);

export interface Mount {
  readonly mount: string;
  readonly type: string;
  readonly local: boolean;
}

/** `/proc/self/mountinfo`'s mounts; a filesystem is local only if it is one Linux keeps on this machine. */
export const linuxMounts = (mountinfo: string): ReadonlyArray<Mount> =>
  mountinfo.split("\n").flatMap((line) => {
    const [left, right] = line.split(" - ");
    const mount = left?.split(" ")[4];
    const type = right?.split(" ")[0];
    if (mount === undefined || type === undefined) return [];
    const path = mount.replace(/\\([0-7]{3})/g, (_, code: string) =>
      String.fromCharCode(Number.parseInt(code, 8)),
    );
    return [{ mount: path, type, local: LOCAL_LINUX_FILESYSTEMS.has(type) }];
  });

/** `mount`'s lines on a Mac: `<device> on <path> (<type>, <flags>…)`; `local` is macOS's own flag. */
export const macMounts = (output: string): ReadonlyArray<Mount> =>
  output.split("\n").flatMap((line) => {
    const match = /^.+? on (.+) \(([^)]*)\)$/.exec(line);
    if (match === null) return [];
    const flags = match[2]!.split(",").map((flag) => flag.trim());
    return [{ mount: match[1]!, type: flags[0] ?? "", local: flags.includes("local") }];
  });

/**
 * Why store folder `dir` can't be trusted to lock files between Gram processes, or `undefined`
 * when it can: on Linux and macOS it must be on a local filesystem (a network home's SMB or NFS can
 * report a lock taken without holding it), on Windows not on a network share. SQLite's locks, which
 * keep installs one at a time and a running runtime from being removed, rely on it.
 */
export const storeFilesystemProblem = (
  dir: string,
  platform: NodeJS.Platform = process.platform,
  mounts: () => ReadonlyArray<Mount> = () => readMounts(platform),
): string | undefined => {
  const refused = (what: string) =>
    `Gram won't install GitHub Copilot's runtime in ${dir}: it is on ${what}, where Gram can't rely on file locks to keep two Gram windows (or two machines sharing the folder) from installing or removing it at once. Start Gram with its data folder on a local disk (GRAM_DATA_DIR=<a folder on a local disk>), or ask for this filesystem to be added if it is local.`;
  if (platform === "win32")
    return dir.startsWith("\\\\") || dir.startsWith("//") ? refused("a network share") : undefined;
  if (platform !== "linux" && platform !== "darwin") return refused("a system Gram doesn't know");
  const real = tryRealPathSync(dir);
  if (real === undefined) return refused("a folder Gram can't resolve");
  const mount = mounts()
    .filter((each) => isInside(each.mount, real))
    .toSorted((a, b) => b.mount.length - a.mount.length)[0];
  if (mount === undefined) return refused("a filesystem Gram can't identify");
  return mount.local ? undefined : refused(`a ${mount.type} filesystem`);
};

const readMounts = (platform: NodeJS.Platform): ReadonlyArray<Mount> => {
  try {
    return platform === "linux"
      ? linuxMounts(readFileSync("/proc/self/mountinfo", "utf8"))
      : macMounts(execFileSync("/sbin/mount", { encoding: "utf8", timeout: 5_000 }));
  } catch {
    return [];
  }
};

const checked = new Map<string, string | undefined>();

const storeLockable = (dir: string, problemOf?: (dir: string) => string | undefined) =>
  Effect.promise(async () => {
    await mkdir(dir, { recursive: true });
    if (problemOf !== undefined) return problemOf(dir);
    if (!checked.has(dir)) checked.set(dir, storeFilesystemProblem(dir));
    return checked.get(dir);
  }).pipe(
    Effect.flatMap((problem) =>
      problem === undefined
        ? Effect.void
        : Effect.fail(new StoreLockFailed({ message: problem, unlockable: true })),
    ),
  );

const holdLockForScope = (
  path: string,
  mode: "exclusive" | "shared",
  waitMs: number,
  waiting?: () => void,
): Effect.Effect<void, StoreLockFailed, Scope.Scope> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const giveUpAt = Date.now() + waitMs;
      for (let tries = 0; ; tries++) {
        const db = yield* Effect.try({
          try: () => tryLock(path, mode),
          catch: (error) =>
            new StoreLockFailed({
              message: `couldn't lock ${path}: ${error instanceof Error ? error.message : String(error)}`,
            }),
        });
        if (db !== undefined) {
          yield* Effect.addFinalizer(() => Effect.sync(() => closeQuietly(db)));
          return;
        }
        if (tries === 0) waiting?.();
        if (Date.now() >= giveUpAt)
          return yield* new StoreLockFailed({
            message: "another Gram has held Copilot's runtime folder for too long",
          });
        yield* restore(Effect.sleep(LOCK_POLL_MS));
      }
    }),
  );

/**
 * Runs `effect` as the only install (or prune) in store `dir` across every Gram process, in this
 * one too: `INSTALL_LOCK`, held as SQLite's exclusive lock, which the kernel frees when its holder
 * ends, so nothing is ever taken over. Refused on a store whose filesystem can't be trusted to lock
 * (`storeFilesystemProblem`). Cancelling while it waits stops at once; `effect` decides for itself
 * which of its steps may be cancelled, and the lock is held until it has settled.
 */
export const withInstallLock = <A, E, R>(
  dir: string,
  effect: Effect.Effect<A, E, R>,
  options: {
    /** Hears of the first time another holder made it wait. */
    readonly waiting?: () => void;
    /** In place of `storeFilesystemProblem`, for tests. */
    readonly problem?: (dir: string) => string | undefined;
  } = {},
): Effect.Effect<A, E | StoreLockFailed, Exclude<R, Scope.Scope>> =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* storeLockable(dir, options.problem);
      yield* holdLockForScope(
        join(dir, INSTALL_LOCK),
        "exclusive",
        INSTALL_WAIT_MS,
        options.waiting,
      );
      return yield* effect;
    }),
  );

/**
 * Marks the store in use for the current scope, as every session running from it does: a shared
 * lock on `IN_USE_LOCK`, which any number of sessions in any number of Gram processes hold at once.
 */
export const holdStoreInUse = (dir: string): Effect.Effect<void, StoreLockFailed, Scope.Scope> =>
  storeLockable(dir).pipe(
    Effect.andThen(holdLockForScope(join(dir, IN_USE_LOCK), "shared", IN_USE_WAIT_MS)),
  );

/**
 * Runs `prune` only if no session in any Gram process is running from the store, keeping it that
 * way while it runs; resolves whether it ran. Call it holding `withInstallLock`.
 */
export const whileStoreUnused = (dir: string, prune: Effect.Effect<void>): Effect.Effect<boolean> =>
  Effect.scoped(
    Effect.gen(function* () {
      const db = yield* Effect.sync(() => {
        try {
          return tryLock(join(dir, IN_USE_LOCK), "exclusive");
        } catch {
          return undefined;
        }
      });
      if (db === undefined) return false;
      yield* Effect.addFinalizer(() => Effect.sync(() => closeQuietly(db)));
      yield* prune;
      return true;
    }),
  ).pipe(Effect.uninterruptible);
