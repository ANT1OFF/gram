import type { WorkspaceId } from "@gram/contracts";
import { isSharedPath } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { SHARED_COPY_PAGE, type SharedCopyFailed, type SharedCopyStore } from "./copy-store.ts";
import type { SharedLog, SharedVersion } from "./shared-log.ts";
import { isSha256 } from "./store-bodies.ts";

const NAME_MAX = 1024;
const TRIES = Schedule.exponential("500 millis");
const TRIED_AGAIN = 3;

/** Asks the copy again a few times when it didn't answer. */
export const insisting = <A>(asked: Effect.Effect<A, SharedCopyFailed>) =>
  asked.pipe(
    Effect.retry({ schedule: TRIES, times: TRIED_AGAIN, while: (error) => error.why === "failed" }),
  );

/** Whether the copy can hold a version: a machine may have named one with a hash that isn't one. */
export const isCopied = ({ path, sha256, hostId, threadId }: SharedVersion): boolean =>
  isSharedPath(path) &&
  path.isWellFormed() &&
  (sha256 === undefined || isSha256(sha256)) &&
  (hostId ?? "").length <= NAME_MAX &&
  (threadId ?? "").length <= NAME_MAX;

const sameVersion = (one: SharedVersion | undefined, other: SharedVersion) =>
  one !== undefined &&
  one.seq === other.seq &&
  one.path === other.path &&
  one.sha256 === other.sha256 &&
  one.at === other.at;

/** The last version both the log and the copy, which is at `copied`, have; 0 for none. */
export const lastInBoth = (
  log: SharedLog,
  copy: SharedCopyStore,
  workspaceId: WorkspaceId,
  copied: number,
) =>
  Effect.gen(function* () {
    let upTo = Math.min(copied, yield* log.last(workspaceId));
    while (upTo > 0) {
      const from = Math.max(0, upTo - SHARED_COPY_PAGE);
      const mine = new Map(
        (yield* log.after(workspaceId, from, SHARED_COPY_PAGE)).map((each) => [each.seq, each]),
      );
      const both = (yield* insisting(copy.versions(workspaceId, from))).findLast(
        (each) => each.seq <= upTo && sameVersion(mine.get(each.seq), each),
      );
      if (both !== undefined) return both.seq;
      upTo = from;
    }
    return 0;
  });

/** Whether the log has a version after `seq` that the copy could hold. */
export const goesOnAfter = (log: SharedLog, workspaceId: WorkspaceId, seq: number) =>
  Effect.gen(function* () {
    for (let from = seq; ;) {
      const versions = yield* log.after(workspaceId, from, SHARED_COPY_PAGE);
      if (versions.length === 0) return false;
      if (versions.some(isCopied)) return true;
      from = versions.at(-1)!.seq;
    }
  });

/** What `agreement` says of the copy it was made with; undefined for one that can't be read. */
export const agreementOf = (
  agreement: string,
):
  | { readonly server: string; readonly files: ReadonlyArray<readonly [string, string]> }
  | undefined => {
  try {
    const parsed: unknown = JSON.parse(agreement);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    if (!("server" in parsed) || typeof parsed.server !== "string") return undefined;
    if (!("files" in parsed) || typeof parsed.files !== "object" || parsed.files === null)
      return undefined;
    const files = Object.entries(parsed.files).filter(
      (pair): pair is [string, string] => typeof pair[1] === "string",
    );
    return { server: parsed.server, files };
  } catch {
    return undefined;
  }
};
