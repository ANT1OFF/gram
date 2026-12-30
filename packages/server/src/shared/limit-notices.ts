import type { HostId, ThreadId, WorkspaceId } from "@gram/contracts";
import {
  isSharedHeldName,
  isSharedPath,
  SHARED_FILE_MAX_BYTES,
  SHARED_FILES_MAX,
  SHARED_FOLDER_MAX_BYTES,
  SHARED_NEAR_SHARE,
  SHARED_STORE_MAX_BYTES,
  type SharedListing,
} from "@gram/contracts/server";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import {
  COPY_FRESH_MS,
  decodeTold,
  encodeTold,
  folderKey,
  lastInListOrder,
  type LimitLevel,
  nextTold,
} from "./limit-levels.ts";
import { standingFor } from "./stand-in.ts";
import type { SharedStoreTrouble } from "./shared-store.ts";
import type { SharedRefusal, SharedSide } from "./sync.ts";
import { SHARED_FOLDER_FULL } from "./tree.ts";

/** Something about a workspace's shared folder its orchestrator and the person are told once. */
export interface SharedNotice {
  readonly workspaceId: WorkspaceId;
  /**
   * The machine whose copy it is about; absent for the control plane's own copy, and for a limit
   * said of the folder as a whole.
   */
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

const NAMED_MOST = 10;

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

export const sideThatNotes = (side: SharedSide, wrote: () => void) => {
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
              wrote();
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
  paths: readonly string[],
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
      : `The control plane couldn't keep all versions of ${namedFew(paths.map((path) => `“${path}”`))} in the shared folder. Some changes may not be restorable. For details, open the desktop log or, for a standalone server, the server log. The folder itself syncs as before.`,
});

export const storeLosses = (
  publish: (notice: SharedNotice) => Effect.Effect<unknown>,
  remember: (workspaceId: WorkspaceId, paths: readonly string[]) => Effect.Effect<void> = () =>
    Effect.void,
) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const pending = new Map<WorkspaceId, { paths: Set<string>; changes: number }>();
    const outages = new Set<WorkspaceId>();
    const reported = new Map<string, string>();
    const flush = (workspaceId: WorkspaceId) =>
      Effect.suspend(() => {
        const batch = pending.get(workspaceId);
        if (batch === undefined) return Effect.void;
        pending.delete(workspaceId);
        return Effect.asVoid(publish(storeNotice(workspaceId, "failing", [...batch.paths])));
      });

    return (workspaceId: WorkspaceId, path: string, version: string | undefined, outage = false) =>
      Effect.gen(function* () {
        const key = JSON.stringify([workspaceId, path]);
        if (version === undefined) {
          outages.delete(workspaceId);
          reported.delete(key);
          return;
        }
        if (reported.get(key) === version) return;
        reported.set(key, version);
        if (reported.size > SHARED_FILES_MAX) {
          const first = reported.keys().next();
          if (!first.done) reported.delete(first.value);
        }
        const followUp = outage && outages.has(workspaceId);
        if (outage) outages.add(workspaceId);
        const current = pending.get(workspaceId);
        if (current !== undefined) {
          current.paths.add(path);
          current.changes++;
          return yield* remember(workspaceId, [path]);
        }
        const batch = { paths: new Set([path]), changes: 1 };
        pending.set(workspaceId, batch);
        yield* remember(workspaceId, [path]);
        yield* Effect.forkIn(
          Effect.gen(function* () {
            const interval = followUp ? 5000 : 500;
            const maxWait = followUp ? 120000 : 10000;
            for (let elapsed = 0; elapsed < maxWait; elapsed += interval) {
              const before = batch.changes;
              yield* Effect.sleep(interval);
              if (before === batch.changes) break;
            }
            yield* flush(workspaceId);
          }),
          scope,
        );
      });
  });

/** Tells `key`'s new `state` once, with `notice` when there is one to give. */
export type SharedTell = (
  key: string,
  state: string,
  notice: SharedNotice | undefined,
) => Effect.Effect<void>;

interface CopyCount {
  readonly hostId: HostId | undefined;
  readonly machine: string | undefined;
  readonly files: number;
  readonly bytes: number;
  readonly full: boolean;
  readonly lastCarried: string | undefined;
  readonly seenAt: number;
}

const LIMITS = { files: SHARED_FILES_MAX, bytes: SHARED_FOLDER_MAX_BYTES } as const;

const count = (n: number) => n.toLocaleString("en-US");

const limitNotice = (
  workspaceId: WorkspaceId,
  kind: "files" | "bytes",
  level: LimitLevel,
  used: number,
  alone: ReadonlyArray<CopyCount>,
): SharedNotice => {
  const where =
    alone.length === 0
      ? ""
      : ` in the ${alone.length === 1 ? "copy" : "copies"} on ${alone.map((copy) => copy.machine).join(" and ")}`;
  const on =
    alone.length === 1 && alone[0]!.hostId !== undefined ? { hostId: alone[0]!.hostId } : {};
  const last = alone.find((copy) => copy.lastCarried !== undefined)?.lastCarried;
  if (kind === "files")
    return {
      workspaceId,
      ...on,
      kind,
      level,
      title:
        level === "limit"
          ? "Shared folder: at its file limit"
          : "Shared folder: nearing its file limit",
      text:
        level === "limit"
          ? `The shared folder is at its limit of ${count(SHARED_FILES_MAX)} files${where}: ${last === undefined ? "files later in name order" : `files after ${last} in name order`} aren't carried between machines. Remove what is no longer needed, a few at a time.`
          : `The shared folder holds ${count(used)} files, past ${SHARED_NEAR_SHARE * 100}% of the ${count(SHARED_FILES_MAX)} it carries. Past the limit, files later in name order stop syncing. Remove what is no longer needed, a few at a time.`,
    };
  return {
    workspaceId,
    ...on,
    kind,
    level,
    title: level === "limit" ? "Shared folder: full" : "Shared folder: nearly full",
    text:
      level === "limit"
        ? `The shared folder is full${where} (${mib(SHARED_FOLDER_MAX_BYTES)} MiB): it takes in nothing more until a delete makes room.`
        : `The shared folder holds ${mib(used)} MiB, past ${SHARED_NEAR_SHARE * 100}% of the ${mib(SHARED_FOLDER_MAX_BYTES)} MiB a copy takes in. Remove what is no longer needed.`,
  };
};

/**
 * What a round says of its two copies, through `tell`, as `told` last had it. A limit near or hit
 * is said of the workspace's folder, once for all its copies (the highest count among the copies
 * seen in the last `COPY_FRESH_MS`), as `nextTold` decides; a machine is named only when its copy
 * alone is at the limit. Files held back and deletes refused are said once per change of state.
 */
export const speakOf = (tell: SharedTell, told: ReadonlyMap<string, string>) => {
  const counts = new Map<WorkspaceId, Map<string, CopyCount>>();
  const deciding = Semaphore.makeUnsafe(1);

  const sayLimits = (workspaceId: WorkspaceId, now: number) =>
    Effect.gen(function* () {
      const copies = counts.get(workspaceId) ?? new Map<string, CopyCount>();
      for (const [key, copy] of copies) if (now - copy.seenAt > COPY_FRESH_MS) copies.delete(key);
      const fresh = [...copies.values()];
      for (const kind of ["files", "bytes"] as const) {
        const max = LIMITS[kind];
        const full = (copy: CopyCount) => kind === "bytes" && copy.full;
        const atLimit = fresh.filter((copy) => copy[kind] >= max || full(copy));
        const used = Math.max(0, ...fresh.map((copy) => copy[kind]));
        const key = folderKey(kind, workspaceId);
        const before = told.get(key);
        const next = nextTold(decodeTold(before), used, max, fresh.some(full), now);
        const state = encodeTold(next.told);
        if (state === (before ?? "ok")) continue;
        const alone = atLimit.some((copy) => copy.hostId === undefined) ? [] : atLimit;
        yield* tell(
          key,
          state,
          next.tell === undefined
            ? undefined
            : limitNotice(workspaceId, kind, next.tell, used, next.tell === "limit" ? alone : []),
        );
      }
    });

  return (
    hostId: HostId,
    workspaceId: WorkspaceId,
    server: SeenSide,
    host: SeenSide,
    refused: ReadonlyArray<SharedRefusal>,
    machineName?: string,
  ) =>
    Effect.gen(function* () {
      const machine = machineName ?? hostId;
      const machineHex = Buffer.from(hostId).toString("hex");
      const now = yield* Clock.currentTimeMillis;
      const copies = [
        { key: "server", seen: server, where: "the control plane's copy", hostId: undefined },
        { key: machineHex, seen: host, where: `the copy on ${machine}`, hostId },
      ] as const;
      const known = counts.get(workspaceId) ?? new Map<string, CopyCount>();
      counts.set(workspaceId, known);
      for (const copy of copies) {
        const listing = copy.seen.listing;
        if (listing === undefined) continue;
        const files = listing.entries.length;
        known.set(copy.key, {
          hostId: copy.hostId,
          machine: copy.hostId === undefined ? undefined : machine,
          files,
          bytes: listing.entries.reduce((sum, entry) => sum + entry.size, 0),
          full: copy.seen.full || (known.get(copy.key)?.full === true && !copy.seen.placed),
          lastCarried:
            files >= SHARED_FILES_MAX
              ? lastInListOrder(listing.entries.map((entry) => entry.path))
              : undefined,
          seenAt: now,
        });
      }
      yield* deciding.withPermits(1)(sayLimits(workspaceId, now));

      for (const copy of copies) {
        const listing = copy.seen.listing;
        if (listing === undefined) continue;
        const on = copy.hostId === undefined ? {} : { hostId: copy.hostId };
        const heldKey = `held ${copy.key} ${workspaceId}`;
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
                    `A sync with ${machine} would have deleted ${r.why} in ${r.on === "server" ? "the control plane's copy" : `the copy on ${machine}`}, so it copied them back instead (${namedFew(r.paths.slice(0, NAMED_MOST))}). To remove that many, delete a few at a time.`,
                )
                .join(" "),
            },
      );
    });
};
