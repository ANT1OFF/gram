import { isSharedPath, SHARED_FILES_MAX, SHARED_RESERVED_PREFIX } from "@gram/contracts/server";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Where a shared folder's copy keeps the hashes it has read, so a restart needn't read them again. */
export const KNOWN_HASHES = `${SHARED_RESERVED_PREFIX}hashes`;
const KNOWN_HASHES_MAX_BYTES = 16 * 2 ** 20;

/** A file's hash, and the size and time it had when it was read: trusted only while both hold. */
export interface Known {
  readonly size: number;
  readonly mtimeMs: number;
  readonly sha256: string;
}

const isKnown = (value: unknown): value is [string, number, number, string] =>
  Array.isArray(value) &&
  value.length === 4 &&
  typeof value[0] === "string" &&
  isSharedPath(value[0]) &&
  Number.isSafeInteger(value[1]) &&
  value[1] >= 0 &&
  typeof value[2] === "number" &&
  Number.isFinite(value[2]) &&
  typeof value[3] === "string" &&
  /^[0-9a-f]{64}$/.test(value[3]);

/**
 * The hashes kept in the folder at `base`, or none when there are none or they can't be read. The
 * file is in a folder threads write, so it is read as data: a link isn't followed, and an entry of
 * the wrong shape is dropped. A wrong hash it holds can only make a copy of that file fail its
 * check where it lands, never land other bytes.
 */
export const readKnownHashes = async (base: string): Promise<Map<string, Known>> => {
  const known = new Map<string, Known>();
  const handle = await open(
    join(base, KNOWN_HASHES),
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  ).catch(() => undefined);
  if (handle === undefined) return known;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > KNOWN_HASHES_MAX_BYTES) return known;
    const parsed: unknown = JSON.parse(await handle.readFile("utf8"));
    const files =
      typeof parsed === "object" && parsed !== null && "files" in parsed ? parsed.files : [];
    if (!Array.isArray(files)) return known;
    for (const entry of files.slice(0, SHARED_FILES_MAX))
      if (isKnown(entry))
        known.set(entry[0], { size: entry[1], mtimeMs: entry[2], sha256: entry[3] });
  } catch {
    known.clear();
  } finally {
    await handle.close();
  }
  return known;
};

/** Keeps `known` in the folder at `base`, replacing what was kept in one step. */
export const writeKnownHashes = async (
  base: string,
  known: ReadonlyMap<string, Known>,
): Promise<void> => {
  const files = [...known].map(([path, k]) => [path, k.size, k.mtimeMs, k.sha256]);
  const next = join(base, `${KNOWN_HASHES}.${randomBytes(6).toString("hex")}`);
  try {
    await writeFile(next, JSON.stringify({ files }), { flag: "wx", mode: 0o600 });
    await rename(next, join(base, KNOWN_HASHES));
  } catch (error) {
    await rm(next, { force: true });
    throw error;
  }
};
