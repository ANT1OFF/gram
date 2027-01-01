import * as Schema from "effect/Schema";
import type { ThreadId } from "@gram/contracts";
import { DAY_MS } from "../zone-time.ts";

/**
 * How long a remote's word that it holds nothing of a folder is taken (`StopMarks.foundNothing`):
 * work this Gram saves clears it at once, but what somebody pushes there by other means it hears
 * nothing of, so the remote is asked again after this.
 */
export const FOUND_NOTHING_FOR_MS = DAY_MS;

const FOLDERS_MAX = 256;

/** Where a folder's work was looked for: an answer counts only for the same question. */
export interface LookedFor {
  readonly url: string;
  readonly branch?: string | undefined;
  readonly remote?: string | undefined;
}

const FoundNothing = Schema.Struct({
  at: Schema.Number,
  url: Schema.String,
  branch: Schema.optionalKey(Schema.String),
  remote: Schema.optionalKey(Schema.String),
});

/** The folders a remote held nothing of, by thread and folder (`<thread>\0<cwd>`), oldest first. */
export const FoundNothingByFolder = Schema.Record(Schema.String, FoundNothing);
type FoundNothingByFolder = typeof FoundNothingByFolder.Type;

const counts = (found: FoundNothingByFolder[string], at: number) =>
  found.at <= at && at - found.at < FOUND_NOTHING_FOR_MS;

/** `nothing` with the folder `key` found empty at `at`, without those too old to count. */
export const withNothing = (
  nothing: FoundNothingByFolder | undefined,
  key: string,
  { url, branch, remote }: LookedFor,
  at: number,
): FoundNothingByFolder => {
  const others = Object.entries(nothing ?? {}).filter(
    ([each, found]) => each !== key && counts(found, at),
  );
  const found = {
    at,
    url,
    ...(branch === undefined ? {} : { branch }),
    ...(remote === undefined ? {} : { remote }),
  };
  return Object.fromEntries([...others, [key, found] as const].slice(-FOLDERS_MAX));
};

/** Whether `found` still answers `looked` at `at`. */
export const holdsFor = (
  found: FoundNothingByFolder[string] | undefined,
  looked: LookedFor,
  at: number,
): boolean =>
  found !== undefined &&
  counts(found, at) &&
  found.url === looked.url &&
  found.branch === looked.branch &&
  found.remote === looked.remote;

/** `record` without the folders found empty that `dropped` names; itself when it names none. */
export const withoutNothing = <
  Marks extends { readonly nothing?: FoundNothingByFolder | undefined },
>(
  record: Marks,
  dropped: (key: string) => boolean,
): Marks => {
  const entries = Object.entries(record.nothing ?? {});
  const left = entries.filter(([key]) => !dropped(key));
  return left.length === entries.length ? record : { ...record, nothing: Object.fromEntries(left) };
};

/** Names the folder `cwd`, whichever thread's it is. */
export const ofFolder = (cwd: string) => (key: string) => key.endsWith(`\0${cwd}`);

/** Names every folder of the thread. */
export const ofThread = (threadId: ThreadId) => (key: string) => key.startsWith(`${threadId}\0`);
