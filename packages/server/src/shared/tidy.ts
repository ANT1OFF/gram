import type { WorkspaceId } from "@gram/contracts";
import { SHARED_FILES_MAX, SHARED_FOLDER_MAX_BYTES } from "@gram/contracts/server";
import { DAY_MS } from "../zone-time.ts";
import type { SharedNotice } from "./limit-notices.ts";
import type { SharedVersion } from "./shared-log.ts";

/** The share of a copy's limits past which the orchestrator's digest gets the tidy line. */
export const SHARED_TIDY_SHARE = 0.5;
const TIDY_EVERY_MS = 7 * DAY_MS;
const IDLE_FOR_MS = 7 * DAY_MS;
const TIDY_PREFIXES = 5;

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const mib = (bytes: number) => {
  const value = bytes / 2 ** 20;
  return `${value < 10 ? value.toFixed(1) : Math.round(value).toLocaleString("en-US")} MiB`;
};

/**
 * The orchestrator's tidy line, while the folder is past `SHARED_TIDY_SHARE` of what a copy takes
 * in (bytes or files): its five largest top-level folders, by when each was last written and read,
 * and the largest that has gone a week unwritten and unread as the one to archive. `undefined`
 * under that share. Its key's state changes once a week, so the line comes at most weekly.
 */
export const tidyNotice = (
  workspaceId: WorkspaceId,
  latest: ReadonlyMap<string, SharedVersion>,
  reads: ReadonlyMap<string, number>,
  now: number,
):
  | {
      readonly state: string;
      readonly notice: SharedNotice;
      /** The top-level folder suggested for archiving, if one has gone a week idle. */
      readonly suggest?: string;
    }
  | undefined => {
  let files = 0;
  let bytes = 0;
  const prefixes = new Map<
    string,
    { bytes: number; files: number; written: number; read: number | undefined }
  >();
  for (const entry of latest.values()) {
    if (entry.sha256 === undefined) continue;
    files += 1;
    bytes += entry.size;
    const slash = entry.path.indexOf("/");
    const top = slash === -1 ? "" : entry.path.slice(0, slash);
    const into = prefixes.get(top) ?? { bytes: 0, files: 0, written: 0, read: undefined };
    into.bytes += entry.size;
    into.files += 1;
    into.written = Math.max(into.written, entry.at);
    const read = reads.get(entry.path);
    if (read !== undefined) into.read = Math.max(into.read ?? 0, read);
    prefixes.set(top, into);
  }
  if (
    bytes < SHARED_FOLDER_MAX_BYTES * SHARED_TIDY_SHARE &&
    files < SHARED_FILES_MAX * SHARED_TIDY_SHARE
  )
    return undefined;
  const largest = [...prefixes.entries()].toSorted((a, b) => b[1].bytes - a[1].bytes);
  const lines = largest
    .slice(0, TIDY_PREFIXES)
    .map(
      ([top, p]) =>
        `${top === "" ? "files at the top" : `<shared>/${top}/`}: ${mib(p.bytes)} in ${p.files.toLocaleString("en-US")} files, last written ${dayOf(p.written)}, ${p.read === undefined ? "never read by a tool" : `last read ${dayOf(p.read)}`}`,
    );
  const idle = largest.find(
    ([top, p]) =>
      top !== "" &&
      now - p.written >= IDLE_FOR_MS &&
      (p.read === undefined || now - p.read >= IDLE_FOR_MS),
  );
  const suggestion =
    idle === undefined
      ? 'None of them has gone a week unwritten and unread yet; `shared_ls {sort: "size"}` lists the largest files.'
      : `<shared>/${idle[0]}/ hasn't been written or read for a week: if nothing needs it, it is the one to take out first.`;
  return {
    ...(idle === undefined ? {} : { suggest: idle[0] }),
    state: `week ${Math.floor(now / TIDY_EVERY_MS)}`,
    notice: {
      workspaceId,
      kind: "tidy",
      level: "news",
      title: "Shared folder: worth tidying",
      text: `The shared folder holds ${mib(bytes)} in ${files.toLocaleString("en-US")} files, past half of what a copy takes in (${mib(SHARED_FOLDER_MAX_BYTES)}, ${SHARED_FILES_MAX.toLocaleString("en-US")} files). Largest: ${lines.join("; ")}. ${suggestion}`,
    },
  };
};
