import {
  effectiveCheckout,
  HostId,
  hostOf,
  isLocalHost,
  type Thread,
  type WorkspaceId,
} from "@gram/contracts";
import {
  isSharedHeldName,
  isSharedPath,
  isSharedWorkspaceId,
  SHARED_FILE_MAX_BYTES,
  SHARED_FILES_MAX,
  SHARED_FOLDER_MAX_BYTES,
  SHARED_CLEAR_SHARE,
  SHARED_NEAR_SHARE,
  type SharedListing,
} from "@gram/contracts/server";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ServerConfig } from "../config.ts";
import { makeKeyedLock } from "../git/keyed-lock.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { WorkerHosts, type WorkerHostsShape } from "../host/worker-host.ts";
import {
  copyStatus,
  keyOf,
  rememberRound,
  type SharedArrival,
  type SharedPlaces,
  type SharedRoundsSeen,
  type SharedStatus,
} from "./copy-status.ts";
import { sharedTrees, sideOf } from "./host-shared.ts";
export type { SharedArrival, SharedPlaces, SharedStatus } from "./copy-status.ts";
export { sessionFolder, unarrivedFiles } from "./copy-status.ts";
export { sharedFolderNote } from "./note.ts";
import {
  NO_BASE,
  SHARED_ROUND_BUDGET,
  type SharedBase,
  type SharedBudget,
  type SharedRefusal,
  type SharedSide,
  syncRound,
} from "./sync.ts";
import { SHARED_FOLDER_FULL } from "./tree.ts";

/** How often a connected machine's mirror is brought in step. */
export const SHARED_SYNC_EVERY = Duration.seconds(5);
/**
 * How long a session's open waits for its machine's mirror to be brought in step, when the two
 * have been in step before: what changed since is usually small.
 */
export const SHARED_ROUND_WAIT = Duration.seconds(30);
/**
 * How long a session's open waits on a machine that has never held this workspace's folder, whose
 * first rounds copy all of it. A large folder took the whole 30 seconds on every newly joined
 * machine, before its first session could start; the copy carries on in the background, small
 * and recent files first, so notes are there in moments and large files follow.
 */
export const SHARED_FIRST_COPY_WAIT = Duration.seconds(3);
const AWAY_ROUNDS = 60;
/**
 * How long a stop's flush spends sending the machine's files up, across its workspaces, counted
 * from when it is asked: waiting for a round under way, listing and copying all come out of it.
 */
export const SHARED_FLUSH_SENDS = Duration.seconds(10);
/**
 * When a stop's flush gives up, a file still under way or not: inside the stop's 15 seconds
 * (`SHARED_FLUSH_MS`), so it says what it left before the stop stops waiting for it.
 */
export const SHARED_FLUSH_GIVES_UP = Duration.seconds(13);
const LOG_ROUNDS_SLOWER_THAN = Duration.seconds(5);
/**
 * How long `placesOf` waits for a machine to say where its mirror is before it goes on without
 * it: the folder here is still read, and a path in the mirror there is checked like any other.
 */
export const SHARED_OPEN_WAIT = Duration.seconds(30);

export interface SharedFoldersShape {
  /**
   * The folder a thread's session is given, on the machine it runs on, brought in step first (for
   * at most `SHARED_ROUND_WAIT`, or `SHARED_FIRST_COPY_WAIT` on a machine that has never held it); or
   * `undefined` for a thread with none: no workspace, a memory update, or a machine that can't keep
   * one. Never fails: a folder that can't be had is a session without one.
   */
  readonly forSession: (thread: Thread) => Effect.Effect<string | undefined>;
  /** The control plane's own folder for a workspace, made when it isn't there. */
  readonly folderOf: (workspaceId: WorkspaceId) => Effect.Effect<string | undefined>;
  /**
   * Before `hostId` stops: for each workspace mirrored there, the round under way ends at its next
   * step and one round copies the machine's files up, and only that, for at most
   * `SHARED_FLUSH_SENDS` in all. Answers how many of the machine's files it couldn't send, or
   * `undefined` when it can't tell: the machine was away, or a round failed.
   */
  readonly flush: (hostId: HostId) => Effect.Effect<number | undefined>;
  /**
   * A thread's shared folder as this machine reads it: `here`, the control plane's own, and for a
   * thread on another machine `there`, its mirror on that machine, with `inStep` bringing what was
   * written there here (for at most `SHARED_ROUND_WAIT`). `undefined` for a thread with none.
   */
  readonly placesOf: (thread: Thread) => Effect.Effect<SharedPlaces | undefined>;
  /**
   * What the workspace's orchestrator and the person are told about a folder: a limit near or hit,
   * files held back, deletes refused. Once per change of state, kept across restarts.
   */
  readonly notices: Stream.Stream<SharedNotice>;
  /**
   * Drops the agreement records of machines no longer paired (`WorkerHostsShape.paired`), so a
   * machine removed for good leaves none behind; answers how many it dropped. Without a record,
   * a machine that comes back is a first copy, which deletes nothing.
   */
  readonly dropGoneMachines: Effect.Effect<number>;
  /**
   * The state of a thread's copy of its shared folder, as the last round with its machine found
   * it, or as the folder here lists now for a thread on this machine; `undefined` for a thread
   * with none.
   */
  readonly statusOf: (thread: Thread) => Effect.Effect<SharedStatus | undefined>;
  /**
   * Where `path` (relative to the folder) stands for a thread: its hash in the control plane's
   * copy, and for a thread on another machine whether the last round agreed that machine holds it
   * at that hash. `undefined` for a thread with no folder.
   */
  readonly arrival: (thread: Thread, path: string) => Effect.Effect<SharedArrival | undefined>;
}

/** Something about a workspace's shared folder its orchestrator and the person are told once. */
export interface SharedNotice {
  readonly workspaceId: WorkspaceId;
  /** The machine whose copy it is about; absent for the control plane's own copy. */
  readonly hostId?: HostId;
  readonly kind: "files" | "bytes" | "held" | "refused";
  /** `near` past `SHARED_NEAR_SHARE` of a limit, `limit` at it; `held` and `refused` are news. */
  readonly level: "near" | "limit" | "news";
  readonly title: string;
  readonly text: string;
}

const LEVELS = ["ok", "near", "limit"] as const;
type Level = (typeof LEVELS)[number];
const rank = (level: string | undefined) =>
  Math.max(
    0,
    LEVELS.findIndex((known) => known === level),
  );
const NAMED_MOST = 10;
const TOLD_FILE = "told.json";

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
  for (const path of listing.held) {
    if (isSharedHeldName(path)) secret.add(path);
    else if (isSharedPath(path)) large.add(path);
  }
  for (const entry of listing.entries) if (isSharedHeldName(entry.path)) secret.add(entry.path);
  return { secret, large };
};

const namedFew = (paths: ReadonlyArray<string>) =>
  paths.length <= NAMED_MOST
    ? paths.join(", ")
    : `${paths.slice(0, NAMED_MOST).join(", ")} and ${paths.length - NAMED_MOST} more`;

const sideThatNotes = (side: SharedSide) => {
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

interface SeenSide {
  readonly listing?: SharedListing;
  readonly full: boolean;
  readonly placed: boolean;
}

const mib = (bytes: number) => Math.round(bytes / 2 ** 20).toLocaleString("en-US");

export class SharedFolders extends Context.Service<SharedFolders, SharedFoldersShape>()(
  "@gram/server/SharedFolders",
) {
  static readonly layer: Layer.Layer<SharedFolders, never, ServerConfig | WorkerHosts> =
    Layer.effect(
      SharedFolders,
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const hosts = yield* WorkerHosts;
        const folders = yield* makeSharedFolders(config.dataDir, hosts);
        const remote = yield* Effect.serviceOption(RemoteHosts);
        const sweeps = yield* Queue.sliding<void>(1);
        if (Option.isSome(remote)) {
          const unwatch = remote.value.watch(() => Queue.offerUnsafe(sweeps, undefined));
          yield* Effect.addFinalizer(() => Effect.sync(unwatch));
        }
        Queue.offerUnsafe(sweeps, undefined);
        yield* Queue.take(sweeps).pipe(
          Effect.andThen(folders.dropGoneMachines),
          Effect.forever,
          Effect.forkScoped,
        );
        return folders;
      }),
    );
}

/** The shared folders under `dataDir`, mirrored to `hosts`' machines. */
export const makeSharedFolders = (
  dataDir: string,
  hosts: Pick<WorkerHostsShape, "get"> & Partial<Pick<WorkerHostsShape, "paired">>,
  every: Duration.Input = SHARED_SYNC_EVERY,
  waits: {
    readonly round: Duration.Input;
    readonly firstCopy: Duration.Input;
    readonly flushSends?: Duration.Input;
    readonly flushGivesUp?: Duration.Input;
  } = {
    round: SHARED_ROUND_WAIT,
    firstCopy: SHARED_FIRST_COPY_WAIT,
  },
  budget: Pick<SharedBudget, "steps" | "within"> = SHARED_ROUND_BUDGET,
) =>
  Effect.gen(function* () {
    const treeOf = sharedTrees(join(dataDir, "shared"));
    const basesDir = join(dataDir, "shared-sync");
    const rounds = makeKeyedLock<string>();
    const mirrors = yield* FiberMap.make<string>();
    const mirrored = new Map<HostId, Set<WorkspaceId>>();
    const refusalLastSaid = new Map<string, string>();
    const lastRound: SharedRoundsSeen = new Map();
    const noticeHub = yield* PubSub.unbounded<SharedNotice>();
    const toldFile = join(basesDir, TOLD_FILE);
    const told = new Map<string, string>(
      yield* Effect.promise(async () => {
        const text = await readFile(toldFile, "utf8").catch(() => undefined);
        try {
          const parsed: unknown = text === undefined ? {} : JSON.parse(text);
          if (typeof parsed !== "object" || parsed === null) return [];
          return Object.entries(parsed).filter(
            (pair): pair is [string, string] => typeof pair[1] === "string",
          );
        } catch {
          return [];
        }
      }),
    );
    const toldWrites = Semaphore.makeUnsafe(1);
    const saveTold = toldWrites.withPermits(1)(
      Effect.tryPromise(async () => {
        await mkdir(basesDir, { recursive: true, mode: 0o700 });
        await writeFile(`${toldFile}.partial`, JSON.stringify(Object.fromEntries(told)), {
          mode: 0o600,
        });
        await rename(`${toldFile}.partial`, toldFile);
      }).pipe(Effect.ignore),
    );
    const flushing = new Map<string, number>();
    const isFlushing = (key: string) => (flushing.get(key) ?? 0) > 0;

    const baseFile = (hostId: HostId, workspaceId: WorkspaceId) =>
      join(basesDir, Buffer.from(hostId).toString("hex"), `${workspaceId}.json`);

    const readBaseNoneIfUnnamed = (hostId: HostId, workspaceId: WorkspaceId) =>
      Effect.promise(async (): Promise<SharedBase> => {
        const text = await readFile(baseFile(hostId, workspaceId), "utf8").catch(() => undefined);
        if (text === undefined) return NO_BASE;
        try {
          const parsed: unknown = JSON.parse(text);
          if (typeof parsed !== "object" || parsed === null || !("files" in parsed)) return NO_BASE;
          const { files } = parsed;
          if (typeof files !== "object" || files === null) return NO_BASE;
          const named = (key: string) => {
            const value: unknown = (parsed as Record<string, unknown>)[key];
            return typeof value === "string" ? value : undefined;
          };
          return {
            files: Object.fromEntries(
              Object.entries(files).filter(
                (pair): pair is [string, string] => typeof pair[1] === "string",
              ),
            ),
            server: named("server"),
            host: named("host"),
          };
        } catch {
          return NO_BASE;
        }
      });

    const writeBase = (hostId: HostId, workspaceId: WorkspaceId, base: SharedBase) =>
      Effect.tryPromise(async () => {
        const file = baseFile(hostId, workspaceId);
        await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
        await writeFile(`${file}.partial`, JSON.stringify(base), { mode: 0o600 });
        await rename(`${file}.partial`, file);
      });

    const ownSide = (workspaceId: WorkspaceId) =>
      treeOf(workspaceId).pipe(
        Effect.map((tree): SharedSide => ({
          list: tree.list,
          read: tree.read,
          write: tree.write,
          remove: tree.remove,
        })),
      );

    const tell = (key: string, state: string, notice: SharedNotice | undefined) =>
      Effect.gen(function* () {
        const next = state === "ok" ? "" : state;
        if ((told.get(key) ?? "") === next) return;
        if (next === "") told.delete(key);
        else told.set(key, next);
        yield* saveTold;
        if (notice !== undefined) yield* PubSub.publish(noticeHub, notice);
      });

    const speak = (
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
          const { secret, large } = heldToTell(listing);
          const state = [...[...secret].map((p) => `s:${p}`), ...[...large].map((p) => `l:${p}`)]
            .toSorted()
            .join("\n");
          const before = new Set((told.get(heldKey) ?? "").split("\n"));
          const newSecret = [...secret].filter((p) => !before.has(`s:${p}`)).toSorted();
          const newLarge = [...large].filter((p) => !before.has(`l:${p}`)).toSorted();
          yield* tell(
            heldKey,
            state,
            newSecret.length + newLarge.length === 0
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

    const dropGoneMachines: SharedFoldersShape["dropGoneMachines"] = Effect.gen(function* () {
      const paired = hosts.paired;
      if (paired === undefined) return 0;
      const names = yield* Effect.promise(() =>
        readdir(basesDir, { withFileTypes: true }).catch(() => []),
      );
      let dropped = 0;
      for (const entry of names) {
        if (!entry.isDirectory() || !/^(?:[0-9a-f]{2})+$/.test(entry.name)) continue;
        const hostId = HostId.make(Buffer.from(entry.name, "hex").toString());
        if (paired(hostId)) continue;
        const workspaces = [...(mirrored.get(hostId) ?? [])];
        const gone = Effect.promise(async () => {
          if (paired(hostId)) return false;
          return rm(join(basesDir, entry.name), { recursive: true, force: true }).then(
            () => true,
            () => false,
          );
        });
        const removed = yield* rounds.withLocks(
          workspaces.map((workspaceId) => keyOf(hostId, workspaceId)),
          gone,
        );
        if (!removed) continue;
        dropped += 1;
        mirrored.delete(hostId);
        for (const key of told.keys()) if (key.split(" ")[1] === entry.name) told.delete(key);
        for (const key of refusalLastSaid.keys())
          if (key.startsWith(`${hostId}\u0000`)) refusalLastSaid.delete(key);
      }
      if (dropped > 0) {
        yield* saveTold;
        yield* Effect.logInfo(
          "shared folder: dropped the records of machines no longer paired",
        ).pipe(Effect.annotateLogs({ machines: dropped }));
      }
      return dropped;
    });

    const round = (
      hostId: HostId,
      workspaceId: WorkspaceId,
      kind: { readonly flushUntil: number } | undefined = undefined,
    ) =>
      rounds.withLock(
        keyOf(hostId, workspaceId),
        Effect.gen(function* () {
          const key = keyOf(hostId, workspaceId);
          if (kind === undefined && isFlushing(key)) return { cut: false, unsent: undefined };
          const host = yield* hosts.get(hostId).pipe(Effect.option);
          if (host._tag === "None" || host.value.shared === undefined) return undefined;
          const started = yield* Clock.currentTimeMillis;
          const own = sideThatNotes(yield* ownSide(workspaceId));
          const there = sideThatNotes(sideOf(host.value.shared, workspaceId));
          const base = yield* readBaseNoneIfUnnamed(hostId, workspaceId);
          const done = yield* kind === undefined
            ? syncRound(own.side, there.side, base, {
                ...budget,
                enough: () => isFlushing(key),
              })
            : syncRound(
                own.side,
                there.side,
                base,
                {
                  steps: Number.POSITIVE_INFINITY,
                  within: Duration.infinity,
                  until: kind.flushUntil,
                },
                { upOnly: true },
              );
          if (JSON.stringify(done.base) !== JSON.stringify(base))
            yield* writeBase(hostId, workspaceId, done.base);
          yield* speak(hostId, workspaceId, own.seen, there.seen, done.refused);
          const said = done.refused.map((r) => `${r.on}: ${r.why}`).join("; ");
          if (said === "") refusalLastSaid.delete(key);
          else if (refusalLastSaid.get(key) !== said) {
            refusalLastSaid.set(key, said);
            for (const refusal of done.refused)
              yield* Effect.logWarning(
                "shared folder: a round would have deleted too much, so it copied the files back",
              ).pipe(
                Effect.annotateLogs({
                  hostId,
                  workspaceId,
                  on: refusal.on === "server" ? "this machine" : hostId,
                  why: refusal.why,
                  files: refusal.paths.length,
                  first: refusal.paths.slice(0, 5).join(", "),
                }),
              );
          }
          const tookMs = (yield* Clock.currentTimeMillis) - started;
          if (
            done.copied + done.deleted > 0 ||
            tookMs > Duration.toMillis(LOG_ROUNDS_SLOWER_THAN)
          ) {
            const up = done.copiedUp;
            yield* Effect.logInfo(
              kind === undefined ? "shared folder: a round" : "shared folder: a stop's flush",
            ).pipe(
              Effect.annotateLogs({
                hostId,
                workspaceId,
                tookMs,
                copiedUp: up,
                copiedDown: done.copied - up,
                deleted: done.deleted,
                deferred: done.deferred,
                left: done.left,
                cut: done.cut,
              }),
            );
          }
          rememberRound(lastRound, key, done, own.seen, there.seen, yield* Clock.currentTimeMillis);
          return { cut: done.cut, unsent: done.unsent };
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("shared folder: a round failed").pipe(
              Effect.annotateLogs({ hostId, workspaceId, cause: String(cause) }),
              Effect.as({ cut: false, unsent: undefined }),
            ),
          ),
        ),
      );

    const mirror = (hostId: HostId, workspaceId: WorkspaceId) =>
      Effect.gen(function* () {
        let away = 0;
        let cut = false;
        while (away < AWAY_ROUNDS) {
          if (!cut) yield* Effect.sleep(every);
          const done = yield* round(hostId, workspaceId);
          away = done === undefined ? away + 1 : 0;
          cut = done?.cut === true;
        }
        mirrored.get(hostId)?.delete(workspaceId);
      });

    const keep = (hostId: HostId, workspaceId: WorkspaceId) =>
      Effect.gen(function* () {
        let set = mirrored.get(hostId);
        if (set === undefined) {
          set = new Set();
          mirrored.set(hostId, set);
        }
        set.add(workspaceId);
        yield* FiberMap.run(mirrors, keyOf(hostId, workspaceId), mirror(hostId, workspaceId), {
          onlyIfMissing: true,
        });
      });

    const folderOf: SharedFoldersShape["folderOf"] = (workspaceId) =>
      treeOf(workspaceId).pipe(
        Effect.flatMap((tree) => tree.open),
        Effect.catchCause((cause) =>
          Effect.logWarning("shared folder: couldn't make one").pipe(
            Effect.annotateLogs({ workspaceId, cause: String(cause) }),
            Effect.as(undefined),
          ),
        ),
      );

    const forSession: SharedFoldersShape["forSession"] = (thread) =>
      Effect.gen(function* () {
        const workspaceId = thread.workspaceId;
        if (workspaceId === undefined || thread.role === "dream") return undefined;
        if (!isSharedWorkspaceId(workspaceId)) return undefined;
        const checkout = effectiveCheckout(thread);
        if (isLocalHost(checkout)) return yield* folderOf(workspaceId);
        const hostId = hostOf(checkout);
        const host = yield* hosts.get(hostId).pipe(Effect.option);
        if (host._tag === "None" || host.value.shared === undefined) return undefined;
        const own = yield* folderOf(workspaceId);
        if (own === undefined) return undefined;
        const { path } = yield* host.value.shared.open(workspaceId);
        const metBefore =
          Object.keys((yield* readBaseNoneIfUnnamed(hostId, workspaceId)).files).length > 0;
        yield* round(hostId, workspaceId).pipe(
          Effect.timeoutOption(metBefore ? waits.round : waits.firstCopy),
          Effect.asVoid,
        );
        yield* keep(hostId, workspaceId);
        return path;
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("shared folder: a session opens without one").pipe(
            Effect.annotateLogs({ threadId: thread.id, cause: String(cause) }),
            Effect.as(undefined),
          ),
        ),
      );

    const flush: SharedFoldersShape["flush"] = (hostId) =>
      Effect.suspend(() => {
        const workspaces = [...(mirrored.get(hostId) ?? [])];
        const keys = workspaces.map((workspaceId) => keyOf(hostId, workspaceId));
        for (const key of keys) flushing.set(key, (flushing.get(key) ?? 0) + 1);
        return Effect.gen(function* () {
          const until =
            (yield* Clock.currentTimeMillis) +
            Duration.toMillis(waits.flushSends ?? SHARED_FLUSH_SENDS);
          const sent = yield* Effect.gen(function* () {
            let unsent: number | undefined = 0;
            for (const workspaceId of workspaces) {
              const done = yield* round(hostId, workspaceId, { flushUntil: until });
              unsent =
                unsent === undefined || done?.unsent === undefined
                  ? undefined
                  : unsent + done.unsent;
            }
            return unsent;
          }).pipe(Effect.timeoutOption(waits.flushGivesUp ?? SHARED_FLUSH_GIVES_UP));
          const unsent = sent._tag === "Some" ? sent.value : undefined;
          if (unsent !== 0)
            yield* Effect.logWarning(
              "shared folder: a stop's flush left files on the machine",
            ).pipe(
              Effect.annotateLogs({
                hostId,
                unsent:
                  unsent ??
                  (sent._tag === "None"
                    ? "unknown: out of time"
                    : "unknown: a round failed, or its listing was cut off"),
              }),
            );
          return unsent;
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              for (const key of keys) {
                const left = (flushing.get(key) ?? 1) - 1;
                if (left > 0) flushing.set(key, left);
                else flushing.delete(key);
              }
            }),
          ),
        );
      });

    const placesOf: SharedFoldersShape["placesOf"] = (thread) =>
      Effect.gen(function* () {
        const workspaceId = thread.workspaceId;
        if (workspaceId === undefined || !isSharedWorkspaceId(workspaceId)) return undefined;
        const here = yield* folderOf(workspaceId);
        if (here === undefined) return undefined;
        const checkout = effectiveCheckout(thread);
        if (isLocalHost(checkout)) return { here, there: undefined, inStep: Effect.void };
        const hostId = hostOf(checkout);
        const host = yield* hosts.get(hostId).pipe(Effect.option);
        if (host._tag === "None" || host.value.shared === undefined) {
          return { here, there: undefined, inStep: Effect.void };
        }
        const opened = yield* host.value.shared
          .open(workspaceId)
          .pipe(Effect.timeoutOption(SHARED_OPEN_WAIT));
        if (opened._tag === "None") return { here, there: undefined, inStep: Effect.void };
        const { path } = opened.value;
        const inStep = round(hostId, workspaceId).pipe(
          Effect.timeoutOption(waits.round),
          Effect.asVoid,
        );
        return { here, there: path, inStep };
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("shared folder: couldn't place one").pipe(
            Effect.annotateLogs({ threadId: thread.id, cause: String(cause) }),
            Effect.as(undefined),
          ),
        ),
      );

    const { statusOf, arrival } = copyStatus(treeOf, lastRound);

    return SharedFolders.of({
      statusOf,
      arrival,
      forSession,
      folderOf,
      flush,
      placesOf,
      notices: Stream.fromPubSub(noticeHub),
      dropGoneMachines,
    });
  });
