import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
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
    const info = await lstat(full);
    out.push({
      path: relative(root, full).split(sep).join("/"),
      full,
      kind: info.isFile() ? "file" : "other",
      size: info.size,
      executable: (info.mode & 0o111) !== 0,
      stamp: `${info.size}:${info.mtimeMs}:${info.ino}:${info.mode}`,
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
 * every file (about 240 MB for Copilot's runtime); later ones only `lstat` each file, and hash again
 * once any file's size, time, inode or mode changed, or a file came or went.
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

const inProcess = makeKeyedLock<string>();

const OTHER_INSTALL_WAIT_MS = 15 * 60_000;
const LOCK_POLL_MS = 250;

const holderAlive = async (lock: string): Promise<boolean> => {
  const text = await readFile(lock, "utf8").catch(() => "{}");
  let pid: number;
  try {
    pid = Number(fieldsOf(JSON.parse(text)).get("pid"));
  } catch {
    return false;
  }
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errnoCode(error) === "EPERM";
  }
};

const takeFileLock = async (lock: string, signal: AbortSignal): Promise<void> => {
  const giveUpAt = Date.now() + OTHER_INSTALL_WAIT_MS;
  for (;;) {
    try {
      const file = await open(
        lock,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        0o600,
      );
      await file.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }));
      await file.close();
      return;
    } catch (error) {
      if (errnoCode(error) !== "EEXIST") throw error;
    }
    if (!(await holderAlive(lock))) {
      await rm(lock, { force: true });
      continue;
    }
    if (Date.now() > giveUpAt) throw new Error("another Gram has been installing it for too long");
    await sleep(LOCK_POLL_MS, undefined, { signal });
  }
};

/**
 * Runs `effect` as the only install in store `dir`: one at a time in this process, and one at a
 * time across Gram processes, through `install.lock` in the store, which names its holder's pid
 * and is taken over once that process is gone.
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
          await takeFileLock(join(dir, "install.lock"), signal);
        },
        catch: (error) =>
          onBusy(
            `couldn't take the install lock: ${error instanceof Error ? error.message : String(error)}`,
          ),
      }),
      () => effect,
      () => Effect.promise(() => rm(join(dir, "install.lock"), { force: true })),
    ),
  );
