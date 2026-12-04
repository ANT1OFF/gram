import * as Schema from "effect/Schema";
import { isCredentialPath } from "./credential-paths.ts";

/**
 * A workspace's shared folder: plain files every thread in the workspace reads and writes, kept with
 * Gram's own data and mirrored to each other machine a thread of the workspace runs on. Unlike
 * workspace memory it has no curator: the last write wins.
 */

/** The largest file the shared folder carries between machines. A larger one stays where it is. */
export const SHARED_FILE_MAX_BYTES = 64 * 2 ** 20;
/** The most files one workspace's shared folder carries between machines. */
export const SHARED_FILES_MAX = 5_000;
/**
 * The most bytes a machine's copy of one workspace's shared folder takes in from a sync, files on
 * their way in included: a mirror that is over it is sent nothing more until it has room.
 */
export const SHARED_FOLDER_MAX_BYTES = 2 * 2 ** 30;
/**
 * The most bytes of earlier versions the control plane's store keeps for one workspace, beside the
 * folder and apart from its `SHARED_FOLDER_MAX_BYTES`. At it the store drops the earlier versions
 * replaced longest ago, never a file's current one; only when nothing is left to drop is a change
 * logged without its body, which then can't be restored. It never holds back a file's sync.
 */
export const SHARED_STORE_MAX_BYTES = 4 * 2 ** 30;
/**
 * The share of `SHARED_FILES_MAX` or `SHARED_FOLDER_MAX_BYTES` at which the workspace's
 * orchestrator and the app are told the folder is nearing its limit.
 */
export const SHARED_NEAR_SHARE = 0.8;
/**
 * The share of a limit a copy told it was near or at must fall below before it is told again: a
 * folder at the edge is told once, not each time it crosses.
 */
export const SHARED_CLEAR_SHARE = 0.75;
/** The most bytes one `host.shared.read` or `host.shared.write` carries. */
export const SHARED_PART_BYTES = 4 * 2 ** 20;
/** What names Gram's own files in a shared folder: never listed, carried or shown. */
export const SHARED_RESERVED_PREFIX = ".gram-";

/** One file in a shared folder, by its path inside it with `/` between parts. */
export const SharedEntry = Schema.Struct({
  path: Schema.String,
  size: Schema.Int,
  mtimeMs: Schema.Number,
  sha256: Schema.String,
  /**
   * The machine doesn't hold the file: a stand-in beside its path names this version, which a
   * sync may bring down but never copies up. Sent only by a host that keeps stand-ins; a control
   * plane built before it ignores it.
   */
  remote: Schema.optionalKey(Schema.Literal(true)),
});
export type SharedEntry = typeof SharedEntry.Type;

/**
 * A shared folder's files. `held` names files that are there but not carried (too large, or a name
 * `isSharedHeldName` holds back), which a sync leaves alone on both sides. `complete` is false
 * when the listing stopped early (too many files), or the folder was swapped while it was read: a
 * file it doesn't name may still be there, so nothing is taken as deleted from it. `mirror` names
 * this copy of the folder: made with it, so a folder made again (a new disk under an old machine
 * id, a wiped one) has another, and what a sync agreed with the old one says nothing about it. A
 * host of 1.45 or earlier sends none.
 */
export const SharedListing = Schema.Struct({
  entries: Schema.Array(SharedEntry),
  held: Schema.Array(Schema.String),
  complete: Schema.Boolean,
  mirror: Schema.optionalKey(Schema.String),
});
export type SharedListing = typeof SharedListing.Type;

/** A part of a shared file, as base64, and the file's whole size and hash when it was read. */
export const SharedPart = Schema.Struct({
  data: Schema.String,
  size: Schema.Int,
  sha256: Schema.String,
});
export type SharedPart = typeof SharedPart.Type;

/** The most stand-ins one `host.shared.standIns` places. */
export const SHARED_STAND_INS_AT_ONCE = 200;

/**
 * A stand-in a lazy round asks a machine to place beside `path`, in place of no stand-in when
 * `ifMatch` is `SHARED_ABSENT`, else of the one for that version; never over a file.
 */
export const SharedStandInPlace = Schema.Struct({
  path: Schema.String,
  sha256: Schema.String,
  size: Schema.Int,
  mtimeMs: Schema.Number,
  version: Schema.optionalKey(Schema.Int),
  writer: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  ifMatch: Schema.String,
  /**
   * In place of the machine's file at `ifMatch`'s version, which goes once the stand-in is there:
   * a lazy copy past its cap. A file of any other version stays.
   */
  evict: Schema.optionalKey(Schema.Literal(true)),
});
export type SharedStandInPlace = typeof SharedStandInPlace.Type;

/** A `sha256` that says the file must not be there. */
export const SHARED_ABSENT = "absent";

// oxlint-disable-next-line no-control-regex -- control characters are what it refuses
const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f<>:"|?*\\]/;

/**
 * Whether `path` may name a file in a shared folder: relative, `/` between parts, no empty, `.` or
 * `..` part, no part Gram keeps for itself, nothing a file system on another machine can't hold.
 * And nothing that makes a folder a git repository on the machine it lands on: no `.git` part, and
 * no `HEAD` file, which a bare repository is found by. Another machine's files are data there,
 * never a repository whose config and hooks that machine's git would read.
 */
export const isSharedPath = (path: string): boolean => {
  if (path.length === 0 || path.length > 1024 || path.startsWith("/")) return false;
  if (UNSAFE_CHARACTERS.test(path)) return false;
  const parts = path.split("/");
  if (parts.some((part) => part.toLowerCase() === ".git")) return false;
  if (parts.at(-1)!.toUpperCase() === "HEAD") return false;
  return parts.every(
    (part) =>
      part.length > 0 &&
      part.length <= 255 &&
      part !== "." &&
      part !== ".." &&
      !part.startsWith(SHARED_RESERVED_PREFIX) &&
      !part.endsWith(" ") &&
      !part.endsWith("."),
  );
};

/**
 * Whether a sync holds `path` back as a name that may hold a secret: a credential-shaped path
 * (`isCredentialPath`) or one with a part that starts with a dot. Such a file stays where it was
 * written, on either side: never carried, never deleted, as the copy that brings a mock from
 * another machine already refuses them.
 */
export const isSharedHeldName = (path: string): boolean =>
  path.split("/").some((part) => part.startsWith(".")) || isCredentialPath(path);

/** The workspace ids a shared folder is kept for: what a folder name can hold everywhere. */
export const isSharedWorkspaceId = (id: string): boolean => /^[A-Za-z0-9_-]{1,128}$/.test(id);
