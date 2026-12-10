import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { DatabaseSync as Database } from "node:sqlite";
import { errnoCode, fieldsOf } from "@gram/contracts";
import * as Effect from "effect/Effect";

import { makeKeyedLock } from "../git/keyed-lock.ts";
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
 * every file (Copilot's runtime is 243 MB: 0.15 s on an Apple M-series disk, up to about 0.9 s
 * measured on linux-x64); later ones only `lstat` each file (a few ms), and hash again once any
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

const sqliteLock = (path: string, mode: "exclusive" | "shared"): Database | undefined => {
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
    try {
      db?.close();
    } catch (_alreadyClosed) {}
    if (busy(error)) return undefined;
    throw error;
  }
};

const closeQuietly = (db: Database) => {
  try {
    db.close();
  } catch (_alreadyClosed) {}
};

const inProcess = makeKeyedLock<string>();

const OTHER_INSTALL_WAIT_MS = 15 * 60_000;
const LOCK_POLL_MS = 250;

/** The lock file that makes installs into store `dir` one at a time. */
export const INSTALL_LOCK = "install.lock";

const takeInstallLock = async (lock: string, signal: AbortSignal): Promise<Database> => {
  const giveUpAt = Date.now() + OTHER_INSTALL_WAIT_MS;
  for (;;) {
    const db = sqliteLock(lock, "exclusive");
    if (db !== undefined) return db;
    if (Date.now() > giveUpAt) throw new Error("another Gram has been installing it for too long");
    await sleep(LOCK_POLL_MS, undefined, { signal });
  }
};

/**
 * Runs `effect` as the only install in store `dir`: one at a time in this process (a keyed lock),
 * and one at a time across Gram processes (`INSTALL_LOCK`, held as SQLite's exclusive lock, which
 * the kernel frees when its holder ends, so a crashed install never blocks the next and no lock is
 * ever taken over).
 */
export const withInstallLock = <A, E, R>(
  dir: string,
  effect: Effect.Effect<A, E, R>,
  onBusy: (message: string) => E,
): Effect.Effect<A, E, R> =>
  inProcess.withLock(
    dir,
    Effect.acquireUseRelease(
      Effect.tryPromise({
        try: async (signal) => {
          await mkdir(dir, { recursive: true });
          return await takeInstallLock(join(dir, INSTALL_LOCK), signal);
        },
        catch: (error) =>
          onBusy(
            `couldn't take the install lock: ${error instanceof Error ? error.message : String(error)}`,
          ),
      }),
      () => effect,
      (db) => Effect.sync(() => closeQuietly(db)),
    ),
  );

/** The lease file beside tree folder `tree`, which every process running from it holds shared. */
export const leaseFileOf = (tree: string): string => `${tree}.lease`;

/**
 * Holds the tree at `tree` for a session running from it, until `release`: a shared lock on its
 * lease file, which any number of sessions in any number of Gram processes hold at once and the
 * kernel frees when a process ends. `pruneTreeUnlessHeld` never removes a tree held this way.
 */
export const holdTree = (tree: string): { readonly release: () => void } => {
  const db = sqliteLock(leaseFileOf(tree), "shared");
  if (db === undefined) throw new Error("the runtime is being removed");
  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      closeQuietly(db);
    },
  };
};

/**
 * Removes the tree at `tree` unless a session holds it (`holdTree`), here or in another Gram
 * process, holding its lease exclusively while it does, so no session can take it meanwhile.
 * Resolves whether it removed it.
 */
export const pruneTreeUnlessHeld = async (tree: string): Promise<boolean> => {
  const lease = leaseFileOf(tree);
  const db = sqliteLock(lease, "exclusive");
  if (db === undefined) return false;
  try {
    await rm(tree, { recursive: true, force: true, maxRetries: 3 });
  } finally {
    closeQuietly(db);
  }
  await rm(lease, { force: true }).catch(() => undefined);
  return true;
};
