import type { HostId, ThreadId, WorkspaceId } from "@gram/contracts";
import {
  isSharedHeldName,
  isSharedPath,
  SHARED_CLEAR_SHARE,
  SHARED_FILE_MAX_BYTES,
  SHARED_FILES_MAX,
  SHARED_FOLDER_MAX_BYTES,
  SHARED_NEAR_SHARE,
  SHARED_STORE_MAX_BYTES,
  type SharedListing,
} from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { standingFor } from "./stand-in.ts";
import type { SharedStoreTrouble } from "./shared-store.ts";
import type { SharedRefusal, SharedSide } from "./sync.ts";
import { SHARED_FOLDER_FULL } from "./tree.ts";

/** Something about a workspace's shared folder its orchestrator and the person are told once. */
export interface SharedNotice {
  readonly workspaceId: WorkspaceId;
  /** The machine whose copy it is about; absent for the control plane's own copy. */
  readonly hostId?: HostId;
  readonly kind: "files" | "bytes" | "held" | "refused" | "store" | "tidy" | "replaced";
  /**
   * `near` past `SHARED_NEAR_SHARE` of a limit, `limit` at it; `held`, `refused`, `store` and
   * `tidy` are news. `tidy` is for the orchestrator alone, which tidies without the person.
   */
  readonly level: "near" | "limit" | "news";
  readonly title: string;
  readonly text: string;
  /** The thread the notice is also for, in its own words (`toThread`): one whose write it names. */
  readonly threadId?: ThreadId;
  readonly toThread?: string;
}

const LEVELS = ["ok", "near", "limit"] as const;
type Level = (typeof LEVELS)[number];
const rank = (level: string | undefined) =>
  Math.max(
    0,
    LEVELS.findIndex((known) => known === level),
  );
const NAMED_MOST = 10;

const highestLevelSinceClear = (
  used: number,
  max: number,
  hit: boolean,
  told: string | undefined,
) => {
  const now: Level = hit || used >= max ? "limit" : used >= max * SHARED_NEAR_SHARE ? "near" : "ok";
  if (now === "ok" && used < max * SHARED_CLEAR_SHARE) return now;
  return LEVELS[Math.max(rank(now), rank(told))]!;
};

const heldToTell = (listing: SharedListing) => {
  const secret = new Set<string>();
  const large = new Set<string>();
  const standIns = new Set<string>();
  for (const path of listing.held) {
    if (isSharedHeldName(path)) secret.add(path);
    else if (standingFor(path) !== undefined) standIns.add(path);
    else if (isSharedPath(path)) large.add(path);
  }
  for (const entry of listing.entries)
    if (isSharedHeldName(entry.path)) secret.add(entry.path);
    else if (standingFor(entry.path) !== undefined) standIns.add(entry.path);
  return { secret, large, standIns };
};

const namedFew = (paths: ReadonlyArray<string>) =>
  paths.length <= NAMED_MOST
    ? paths.join(", ")
    : `${paths.slice(0, NAMED_MOST).join(", ")} and ${paths.length - NAMED_MOST} more`;

export const sideThatNotes = (side: SharedSide) => {
  const seen: { listing?: SharedListing; full: boolean; placed: boolean } = {
    full: false,
    placed: false,
  };
  return {
    seen,
    side: {
      ...side,
      list: side.list.pipe(
        Effect.tap((listing) =>
          Effect.sync(() => {
            seen.listing = listing;
          }),
        ),
      ),
      write: (write) =>
        side.write(write).pipe(
          Effect.tap(({ placed }) =>
            Effect.sync(() => {
              if (placed) seen.placed = true;
            }),
          ),
          Effect.tapError((error) =>
            Effect.sync(() => {
              const message =
                typeof error === "object" && error !== null && "message" in error
                  ? String(error.message)
                  : "";
              if (message.startsWith(SHARED_FOLDER_FULL)) seen.full = true;
            }),
          ),
        ),
    } satisfies SharedSide,
  };
};

export interface SeenSide {
  readonly listing?: SharedListing;
  readonly full: boolean;
  readonly placed: boolean;
}

const mib = (bytes: number) => Math.round(bytes / 2 ** 20).toLocaleString("en-US");

/** What the workspace is told when its store of earlier versions can't keep them. */
export const storeNotice = (
  workspaceId: WorkspaceId,
  trouble: SharedStoreTrouble,
): SharedNotice => ({
  workspaceId,
  kind: "store",
  level: "news",
  title:
    trouble === "full"
      ? "Shared folder: earlier versions no longer kept"
      : "Shared folder: earlier versions not being kept",
  text:
    trouble === "full"
      ? `The control plane's store of earlier versions of the shared folder holds ${mib(SHARED_STORE_MAX_BYTES)} MiB, its limit, and dropping the earlier versions it may drop didn't free enough room. Changes are still logged, but what they replace isn't kept and can't be restored. The folder itself syncs as before.`
      : "The control plane couldn't keep an earlier version of a file in the shared folder (see the log for why): what was replaced may not be restorable. The folder itself syncs as before.",
});

/** Tells `key`'s new `state` once, with `notice` when there is one to give. */
export type SharedTell = (
  key: string,
  state: string,
  notice: SharedNotice | undefined,
) => Effect.Effect<void>;

/**
 * What a round says of its two copies: a limit near or hit, files held back, deletes refused, each
 * through `tell` once per change of state, as `told` last had it.
 */
export const speakOf =
  (tell: SharedTell, told: ReadonlyMap<string, string>) =>
  (
    hostId: HostId,
    workspaceId: WorkspaceId,
    server: SeenSide,
    host: SeenSide,
    refused: ReadonlyArray<SharedRefusal>,
  ) =>
    Effect.gen(function* () {
      const machineHex = Buffer.from(hostId).toString("hex");
      const copies = [
        { key: "server", seen: server, where: "the control plane's copy", hostId: undefined },
        { key: machineHex, seen: host, where: `the copy on ${hostId}`, hostId },
      ] as const;
      for (const copy of copies) {
        const listing = copy.seen.listing;
        if (listing === undefined) continue;
        const about = (kind: SharedNotice["kind"]) => `${kind} ${copy.key} ${workspaceId}`;
        const on = copy.hostId === undefined ? {} : { hostId: copy.hostId };

        const filesKey = about("files");
        const files = listing.entries.length;
        const filesLevel = highestLevelSinceClear(
          files,
          SHARED_FILES_MAX,
          false,
          told.get(filesKey),
        );
        if (rank(filesLevel) > rank(told.get(filesKey)) || filesLevel === "ok")
          yield* tell(
            filesKey,
            filesLevel,
            filesLevel === "ok"
              ? undefined
              : {
                  workspaceId,
                  ...on,
                  kind: "files",
                  level: filesLevel,
                  title:
                    filesLevel === "limit"
                      ? "Shared folder: at its file limit"
                      : "Shared folder: nearing its file limit",
                  text:
                    filesLevel === "limit"
                      ? `The shared folder is at its limit of ${SHARED_FILES_MAX.toLocaleString("en-US")} files in ${copy.where}: files later in name order aren't carried between machines. Remove what is no longer needed, a few at a time.`
                      : `The shared folder holds ${files.toLocaleString("en-US")} files in ${copy.where}, past ${SHARED_NEAR_SHARE * 100}% of the ${SHARED_FILES_MAX.toLocaleString("en-US")} it carries. Past the limit, files later in name order stop syncing. Remove what is no longer needed, a few at a time.`,
                },
          );

        const bytesKey = about("bytes");
        const bytes = listing.entries.reduce((sum, entry) => sum + entry.size, 0);
        const stillFull = told.get(bytesKey) === "limit" && !copy.seen.placed;
        const bytesLevel = highestLevelSinceClear(
          bytes,
          SHARED_FOLDER_MAX_BYTES,
          copy.seen.full || stillFull,
          told.get(bytesKey),
        );
        if (rank(bytesLevel) > rank(told.get(bytesKey)) || bytesLevel === "ok")
          yield* tell(
            bytesKey,
            bytesLevel,
            bytesLevel === "ok"
              ? undefined
              : {
                  workspaceId,
                  ...on,
                  kind: "bytes",
                  level: bytesLevel,
                  title:
                    bytesLevel === "limit" ? "Shared folder: full" : "Shared folder: nearly full",
                  text:
                    bytesLevel === "limit"
                      ? `The shared folder is full in ${copy.where} (${mib(SHARED_FOLDER_MAX_BYTES)} MiB): it takes in nothing more until a delete makes room.`
                      : `The shared folder holds ${mib(bytes)} MiB in ${copy.where}, past ${SHARED_NEAR_SHARE * 100}% of the ${mib(SHARED_FOLDER_MAX_BYTES)} MiB a copy takes in. Remove what is no longer needed.`,
                },
          );

        const heldKey = about("held");
        const { secret, large, standIns } = heldToTell(listing);
        const state = [
          ...[...secret].map((p) => `s:${p}`),
          ...[...large].map((p) => `l:${p}`),
          ...[...standIns].map((p) => `r:${p}`),
        ]
          .toSorted()
          .join("\n");
        const before = new Set((told.get(heldKey) ?? "").split("\n"));
        const newSecret = [...secret].filter((p) => !before.has(`s:${p}`)).toSorted();
        const newLarge = [...large].filter((p) => !before.has(`l:${p}`)).toSorted();
        const newStandIns = [...standIns].filter((p) => !before.has(`r:${p}`)).toSorted();
        yield* tell(
          heldKey,
          state,
          newSecret.length + newLarge.length + newStandIns.length === 0
            ? undefined
            : {
                workspaceId,
                ...on,
                kind: "held",
                level: "news",
                title: "Shared folder: files held back",
                text: [
                  ...(newSecret.length === 0
                    ? []
                    : [
                        `In ${copy.where}, these names may hold a secret or start with a dot, so they aren't carried between machines and the sync never deletes them: ${namedFew(newSecret)}. Rename one to share it.`,
                      ]),
                  ...(newLarge.length === 0
                    ? []
                    : [
                        `In ${copy.where}, these are over ${mib(SHARED_FILE_MAX_BYTES)} MiB, so they stay where they were written: ${namedFew(newLarge)}.`,
                      ]),
                  ...(newStandIns.length === 0
                    ? []
                    : [
                        `In ${copy.where}, these end in \`.gram-remote\`, the name of a stand-in for a file a machine doesn't hold, and aren't stand-ins Gram wrote, so they aren't carried between machines and the file each names is left as it is there: ${namedFew(newStandIns)}. A file of your own: rename it to share it. A stand-in that was edited: put back its text, or write the file at the path it names; deleting or renaming it deletes that file on every machine.`,
                      ]),
                ].join(" "),
              },
        );
      }

      const refusedKey = `refused ${machineHex} ${workspaceId}`;
      const refusedState = refused.map((r) => `${r.on}: ${r.why}`).join("; ");
      yield* tell(
        refusedKey,
        refusedState,
        refused.length === 0
          ? undefined
          : {
              workspaceId,
              hostId,
              kind: "refused",
              level: "news",
              title: "Shared folder: deletes refused",
              text: refused
                .map(
                  (r) =>
                    `A sync with ${hostId} would have deleted ${r.why} in ${r.on === "server" ? "the control plane's copy" : `the copy on ${hostId}`}, so it copied them back instead (${namedFew(r.paths.slice(0, NAMED_MOST))}). To remove that many, delete a few at a time.`,
                )
                .join(" "),
            },
      );
    });
