import * as Schema from "effect/Schema";
import { DiffFile } from "./git.ts";

/** The most files a saved record names; the rest are counted (`more`). */
export const SAVED_FILES_MAX = 50;

const SAVED_PATH_MAX = 1024;

/** The diff a host sends with each keep, at most: past it the largest files go without bodies. */
export const SAVED_DIFF_BYTES = 512 * 1024;

/** One file a save held: its path and its line counts against the branch's base. */
export const SavedFile = Schema.Struct({
  path: Schema.String.check(Schema.isMaxLength(SAVED_PATH_MAX)),
  additions: Schema.Int,
  deletions: Schema.Int,
});
export type SavedFile = typeof SavedFile.Type;

/**
 * What a host's keep held of one folder (`HostStopKept.saved`): the diff of the kept commit against
 * the branch's base, so it can be shown while the machine is away. Bodies past `SAVED_DIFF_BYTES`
 * are dropped, largest first, and those files listed `tooLarge`.
 */
export const SavedDiff = Schema.Struct({
  /** The ref the files are against (`origin/main`); absent when only the uncommitted are. */
  base: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
  files: Schema.Array(DiffFile).check(Schema.isMaxLength(5000)),
  /** The working tree held edits that weren't committed. */
  uncommitted: Schema.Boolean,
  /** Why files are missing or bodiless, when some are. */
  note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
});
export type SavedDiff = typeof SavedDiff.Type;

/**
 * `Thread.savedWork`: the last save of the thread's work on a joined machine that reached the
 * remote. Kept on the thread, so it outlives a restart of Gram; the diff behind it does not
 * (`thread.savedDiff`).
 */
export const SavedWork = Schema.Struct({
  /** Epoch ms of the save. */
  at: Schema.Number,
  /** The files changed against the branch's base, the first `SAVED_FILES_MAX`. */
  files: Schema.Array(SavedFile).check(Schema.isMaxLength(SAVED_FILES_MAX)),
  /** Files changed past those listed. */
  more: Schema.Int,
  additions: Schema.Int,
  deletions: Schema.Int,
  /** The save held edits that weren't committed. */
  uncommitted: Schema.Boolean,
  base: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
  /**
   * Epoch ms of the last try to save, when that try failed: the work since `at` isn't saved. Absent
   * once a save reaches the remote again.
   */
  lastAttemptAt: Schema.optionalKey(Schema.Number),
  /** Why that try failed, in the machine's words or this Gram's. */
  lastFailure: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
});
export type SavedWork = typeof SavedWork.Type;

/** A thread's saved record from a host's diff, taken `at`. */
export const savedWorkOf = (diff: SavedDiff, at: number): SavedWork => ({
  at,
  files: diff.files.slice(0, SAVED_FILES_MAX).map((file) => ({
    path: file.path.slice(0, SAVED_PATH_MAX),
    additions: file.additions,
    deletions: file.deletions,
  })),
  more: Math.max(0, diff.files.length - SAVED_FILES_MAX),
  additions: diff.files.reduce((sum, file) => sum + file.additions, 0),
  deletions: diff.files.reduce((sum, file) => sum + file.deletions, 0),
  uncommitted: diff.uncommitted,
  ...(diff.base === undefined ? {} : { base: diff.base }),
});

/** How many files a saved record counts. */
export const savedFileCount = (saved: SavedWork): number => saved.files.length + saved.more;

/** The version of the record a deployment's object store keeps of a thread's changes. */
export const THREAD_CHANGES_VERSION = 1;

/** One folder of a thread on another machine, with what it held when its work was last kept. */
export const ThreadChangesFolder = Schema.Struct({
  /** The folder's path on its machine. */
  path: Schema.String,
  /** The repository it is a checkout of, as `host/owner/name`, when that is known. */
  repository: Schema.optionalKey(Schema.String),
  branch: Schema.optionalKey(Schema.String),
  /** The commit the files are read from: a hidden one when edits weren't committed. */
  commit: Schema.String,
  /** Whether the remote has that commit. */
  pushed: Schema.Boolean,
  /** Epoch ms of the save. */
  at: Schema.Number,
  ...SavedDiff.fields,
});
export type ThreadChangesFolder = typeof ThreadChangesFolder.Type;

/**
 * What a thread's folders on other machines changed against their base, kept in the deployment's
 * object store under `changes/<threadId>/changes.json` so it can be read with the machine stopped.
 */
export const ThreadChanges = Schema.Struct({
  version: Schema.Literal(THREAD_CHANGES_VERSION),
  /** The thread's own folder first. */
  folders: Schema.Array(ThreadChangesFolder),
});
export type ThreadChanges = typeof ThreadChanges.Type;
