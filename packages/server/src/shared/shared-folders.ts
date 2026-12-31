import {
  effectiveCheckout,
  HostId,
  hostOf,
  isLocalHost,
  type Thread,
  WorkspaceId,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ServerConfig } from "../config.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ServerRecords } from "../persistence/server-records.ts";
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
import { pendingStoreNotices } from "./store-pending.ts";
import { sharedMirrors, comparisonStep, type RoundProgress } from "./shared-mirrors.ts";
import { baseFiles } from "./base-files.ts";
import { sharedTrees, sideOf } from "./host-shared.ts";
import { folderForSession } from "./folder-for-session.ts";
import { foldCopyLevels } from "./limit-levels.ts";
import {
  type SharedNotice,
  sideThatNotes,
  speakOf,
  storeNotice,
  storeLosses,
} from "./limit-notices.ts";
import { type SharedManage, sharedManage } from "./manage.ts";
import { tidyNotice } from "./tidy.ts";
import { namedSharedPaths } from "../runtime/named-shared.ts";
import { newerReplacedNotices, replacedNewer, replacedNotices } from "./replaced-notice.ts";
import { soleThreadOf } from "./shared-log.ts";
import { SharedOrigin, type SharedOriginShape } from "./shared-origin.ts";
import { makeSharedStore, unkeptRound } from "./shared-store.ts";
export type { SharedNotice } from "./limit-notices.ts";
export type { SharedArrival, SharedPlaces, SharedStatus } from "./copy-status.ts";
export type { SharedManage } from "./manage.ts";
export { sessionFolder, unarrivedFiles } from "./copy-status.ts";
export { sharedFolderNote } from "./note.ts";
import { SHARED_ROUND_BUDGET, type SharedBudget, syncRound } from "./sync.ts";
import { sharedWorkspaceOf } from "./shared-workspace.ts";

/** Where the data folder keeps what each machine's copy last agreed on. */
export const SHARED_SYNC_DIR = "shared-sync";
/** Where the data folder keeps the shared folders themselves, one per workspace. */
export const SHARED_DIR = "shared";
const TOLD_FILE = "told.json";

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
/**
 * How long a session's open waits for the folder here, where its machine holds an earlier copy. A
 * control plane that starts on an empty disk first brings back all of a folder (`SharedOrigin`),
 * which took over a minute for a large one, and held up every session that opened meanwhile.
 */
export const SHARED_HERE_WAIT = Duration.seconds(3);
/**
 * How long a message to a thread on another machine waits for the shared-folder files it names to
 * reach that machine before it is delivered without them.
 */
export const SHARED_NAMED_WAIT = Duration.seconds(30);
/** How long a message mid-turn (a steer) waits for the files it names, at most. */
export const SHARED_NAMED_STEER_WAIT = Duration.seconds(10);
/** The pause between the rounds that bring a message's named files. */
export const SHARED_NAMED_GAP = Duration.seconds(1);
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
/** How long a machine has to say whether it holds a file before it counts as not held there. */
export const SHARED_HOLDS_WAIT = Duration.seconds(10);

export interface SharedFoldersShape {
  /**
   * The folder a thread's session is given, on the machine it runs on, brought in step first (for
   * at most `SHARED_ROUND_WAIT`, or `SHARED_FIRST_COPY_WAIT` on a machine that has never held it). While the folder here is still
   * being brought back it is the machine's earlier copy, which is brought in step after; or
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
  /** What the folders hold now is in their logs: before the server stops. */
  readonly settle: Effect.Effect<void>;
  /**
   * A thread's shared folder as this machine reads it: `here`, the control plane's own, and for a
   * thread on another machine `there`, its mirror on that machine, with `inStep` bringing what was
   * written there here (for at most `SHARED_ROUND_WAIT`). `undefined` for a thread with none.
   */
  readonly placesOf: (thread: Thread) => Effect.Effect<SharedPlaces | undefined>;
  /**
   * What the workspace's orchestrator and the person are told about a folder: a limit near or hit,
   * files held back, deletes refused. A limit is said of the folder, not of each copy, as
   * `nextTold` decides; the rest once per change of state. Kept across restarts.
   */
  readonly notices: Stream.Stream<SharedNotice>;
  /**
   * Drops the agreement records of machines no longer paired (`WorkerHostsShape.paired`), so a
   * machine removed for good leaves none behind; answers how many it dropped. Without a record,
   * a machine that comes back is a first copy, which deletes nothing.
   */
  readonly dropGoneMachines: Effect.Effect<number>;
  /**
   * Starts comparing again with each machine that is back after comparing with it stopped for its
   * being away (`sharedMirrors`), without waiting for a session or a tool there to ask.
   */
  readonly compareBack: Effect.Effect<void>;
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
  /**
   * The files under `prefix` (relative to the folder, `""` for all of it) in the control plane's
   * copy, by path; `undefined` for a thread with no folder, or when the copy can't be listed.
   */
  readonly filesUnder: (
    thread: Thread,
    prefix: string,
  ) => Effect.Effect<ReadonlyArray<string> | undefined>;
  /**
   * Asks for `paths`' bodies on the machine a thread runs on: a lazy copy brings them in its
   * rounds from then on, in place of their stand-ins, and so does a copy whose stand-in beside a
   * path isn't one Gram wrote. Nothing for a thread on this machine.
   */
  readonly pin: (thread: Thread, paths: ReadonlyArray<string>) => Effect.Effect<void>;
  /**
   * Before `text` reaches a thread on another machine: the files it names as `<shared>/…` that the
   * control plane has and that machine doesn't hold at that version are pinned and brought there,
   * round after round, `SHARED_NAMED_GAP` apart, for at most `within` (`SHARED_NAMED_WAIT`): until
   * they are there, a whole round brings none of them, or a stop's flush begins. Never fails: what
   * didn't arrive in time follows, and `shared_get` waits for it.
   */
  readonly bringNamed: (
    thread: Thread,
    text: string,
    within?: Duration.Input,
  ) => Effect.Effect<void>;
  /**
   * The tools' work on the folder by its log: `shared_ls` and `shared_history`, which read;
   * `shared_restore`, `shared_rm` and `shared_archive`, which write; and a tool's read recorded.
   */
  readonly manage: SharedManage;
}

export class SharedFolders extends Context.Service<SharedFolders, SharedFoldersShape>()(
  "@gram/server/SharedFolders",
) {
  static readonly layer: Layer.Layer<SharedFolders, never, ServerConfig | WorkerHosts> =
    Layer.effect(
      SharedFolders,
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const hosts = yield* WorkerHosts;
        const records = yield* Effect.serviceOption(ServerRecords);
        const threads = yield* Effect.serviceOption(ThreadStore);
        const keep = Option.isSome(records)
          ? {
              log: records.value.sharedLog,
              ready: (yield* SharedOrigin).ready,
              threads: Option.isSome(threads) ? threads.value.listThreads : Effect.succeed([]),
            }
          : undefined;
        const remote = yield* Effect.serviceOption(RemoteHosts);
        const folders = yield* makeSharedFolders(
          config.dataDir,
          {
            get: hosts.get,
            ...(hosts.paired === undefined ? {} : { paired: hosts.paired }),
            ...(Option.isNone(remote) ? {} : { disk: (id) => remote.value.stops.disk(id) }),
          },
          SHARED_SYNC_EVERY,
          undefined,
          undefined,
          keep,
        );
        const sweeps = yield* Queue.sliding<void>(1);
        if (Option.isSome(remote)) {
          const unwatch = remote.value.watch(() => Queue.offerUnsafe(sweeps, undefined));
          yield* Effect.addFinalizer(() => Effect.sync(unwatch));
        }
        Queue.offerUnsafe(sweeps, undefined);
        yield* Queue.take(sweeps).pipe(
          Effect.andThen(folders.dropGoneMachines),
          Effect.andThen(folders.compareBack),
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
  hosts: Pick<WorkerHostsShape, "get"> &
    Partial<Pick<WorkerHostsShape, "paired">> & {
      /** The disk a machine was last on (`StopMarks.disk`): what a round found holds for that one. */
      readonly disk?: (hostId: HostId) => string | undefined;
    },
  every: Duration.Input = SHARED_SYNC_EVERY,
  waits: {
    readonly round: Duration.Input;
    readonly firstCopy: Duration.Input;
    readonly here?: Duration.Input;
    readonly flushSends?: Duration.Input;
    readonly named?: Duration.Input;
    readonly capBytes?: number;
    readonly flushGivesUp?: Duration.Input;
  } = {
    round: SHARED_ROUND_WAIT,
    firstCopy: SHARED_FIRST_COPY_WAIT,
  },
  budget: Pick<SharedBudget, "steps" | "within"> = SHARED_ROUND_BUDGET,
  versions?: Pick<
    Parameters<typeof makeSharedStore>[1],
    "log" | "threads" | "maxBytes" | "keepFor" | "archiveKeepFor"
  > & {
    readonly every?: Duration.Input;
    readonly ready?: SharedOriginShape["ready"];
  },
) =>
  Effect.gen(function* () {
    const openTree = sharedTrees(
      join(dataDir, SHARED_DIR),
      (workspaceId) =>
        versions === undefined
          ? {}
          : {
              claimReplaced: (held, size) =>
                store?.claimReplaced(WorkspaceId.make(workspaceId), held, size) ??
                Promise.resolve(undefined),
            },
      (tree) => tree,
    );
    const treeOf = (workspaceId: string) =>
      openTree(workspaceId).pipe(
        Effect.tap(() => versions?.ready?.(WorkspaceId.make(workspaceId)) ?? Effect.void),
      );
    const basesDir = join(dataDir, SHARED_SYNC_DIR);
    const rounds = makeKeyedLock<string>();
    const mirrored = new Map<HostId, Set<WorkspaceId>>();
    const refusalLastSaid = new Map<string, string>();
    const lastRound: SharedRoundsSeen = new Map();
    const diskOf = hosts.disk ?? (() => undefined);
    const pinned = new Map<string, Map<string, number>>();
    const openedOn = new Map<string, ReadonlyMap<string, string>>();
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
    const foldedAtStart = foldCopyLevels(told, yield* Clock.currentTimeMillis);
    const toldWrites = Semaphore.makeUnsafe(1);
    const saveTold = toldWrites.withPermits(1)(
      Effect.tryPromise(async () => {
        await mkdir(basesDir, { recursive: true, mode: 0o700 });
        await writeFile(`${toldFile}.partial`, JSON.stringify(Object.fromEntries(told)), {
          mode: 0o600,
        });
        await rename(`${toldFile}.partial`, toldFile);
      }).pipe(
        Effect.catch(() => Effect.logWarning("shared folder: could not save notice state")),
        Effect.uninterruptible,
      ),
    );
    if (foldedAtStart) yield* saveTold;
    const flushing = new Map<string, number>();
    const isFlushing = (key: string) => (flushing.get(key) ?? 0) > 0;

    const { readBaseNoneIfUnnamed, writeBase } = baseFiles(basesDir);

    const tell = (key: string, state: string, notice: SharedNotice | undefined) =>
      Effect.gen(function* () {
        const next = state === "ok" ? "" : state;
        if ((told.get(key) ?? "") === next) return;
        if (next === "") told.delete(key);
        else told.set(key, next);
        yield* saveTold;
        if (notice !== undefined) yield* PubSub.publish(noticeHub, notice);
      });
    const speak = speakOf(tell, told);
    const log = versions?.log;
    const pending = pendingStoreNotices(told, saveTold, noticeHub, log);
    const loss = yield* storeLosses(pending.publish, pending.remember);
    const store =
      versions === undefined
        ? undefined
        : yield* makeSharedStore(dataDir, {
            ...versions,
            stopped: pending.remember,
            every: versions.every ?? every,
            swept: (workspaceId, latest, now) =>
              Effect.gen(function* () {
                const reads = yield* versions.log.reads(workspaceId);
                const tidy = tidyNotice(workspaceId, latest, reads, now);
                yield* tell(`tidy server ${workspaceId}`, tidy?.state ?? "ok", tidy?.notice);
              }).pipe(Effect.ignore),
            trouble: (workspaceId, trouble, holds, path, version, outage) =>
              trouble === "failing"
                ? loss(workspaceId, path, holds ? (version ?? "") : undefined, outage)
                : tell(
                    `store-${trouble} server ${workspaceId}`,
                    holds ? trouble : "",
                    holds ? storeNotice(workspaceId, trouble, [path]) : undefined,
                  ),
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

    const runRound = (
      progress: RoundProgress,
      hostId: HostId,
      workspaceId: WorkspaceId,
      kind: { readonly flushUntil: number } | undefined = undefined,
      until?: number,
    ) =>
      rounds.withLock(
        keyOf(hostId, workspaceId),
        Effect.gen(function* () {
          const key = keyOf(hostId, workspaceId);
          if (kind === undefined && isFlushing(key)) return { cut: false, unsent: undefined };
          progress.step = () => "host lookup";
          const host = yield* hosts.get(hostId).pipe(Effect.option);
          if (host._tag === "None" || host.value.shared === undefined) return undefined;
          const disk = diskOf(hostId);
          const started = yield* Clock.currentTimeMillis;
          progress.step = () => "store preparation";
          const tree = yield* treeOf(workspaceId);
          const shared = sideOf(host.value.shared, workspaceId);
          const kept = yield* store === undefined
            ? Effect.succeed(unkeptRound(tree, shared))
            : store.forRound(hostId, workspaceId, tree, shared, {
                counting: kind === undefined,
                enough: () => kind === undefined && isFlushing(key),
              });
          const wrote = () => {
            progress.writes++;
          };
          const own = sideThatNotes(kept.server, wrote);
          const there = sideThatNotes(kept.host, wrote);
          progress.step = () => "reading last agreement";
          const base = yield* readBaseNoneIfUnnamed(hostId, workspaceId);
          progress.step = () => comparisonStep(own.seen, there.seen);
          const planned: typeof kept.planned = (...args) =>
            kept.planned(...args).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  progress.step = () => "transferring files";
                }),
              ),
            );
          const done = yield* (
            kind === undefined
              ? syncRound(
                  own.side,
                  there.side,
                  base,
                  {
                    ...budget,
                    enough: () => isFlushing(key),
                    ...(until === undefined ? {} : { until }),
                  },
                  {
                    planned,
                    ...(store === undefined ? {} : { intended: store.intended(workspaceId) }),
                    lazy: {
                      pinned: new Set(pinned.get(key)?.keys()),
                      askedAt: pinned.get(key) ?? new Map(),
                      ...(waits.capBytes === undefined ? {} : { capBytes: waits.capBytes }),
                    },
                  },
                )
              : syncRound(
                  own.side,
                  there.side,
                  base,
                  {
                    steps: Number.POSITIVE_INFINITY,
                    within: Duration.infinity,
                    until: kind.flushUntil,
                  },
                  {
                    upOnly: true,
                    planned,
                    ...(store === undefined ? {} : { intended: store.intended(workspaceId) }),
                  },
                )
          ).pipe(Effect.ensuring(kept.ended));
          progress.step = () => "replacement notices";
          const overNewer = replacedNewer(done.wonOver, openedOn.get(key));
          if (!done.cut && done.unsent === 0) openedOn.delete(key);
          if (done.replacedUnseen.length + overNewer.length > 0) {
            const writer = soleThreadOf(
              yield* (versions?.threads ?? Effect.succeed([])).pipe(Effect.orElseSucceed(() => [])),
              hostId,
              workspaceId,
            );
            for (const notice of [
              ...replacedNotices(workspaceId, hostId, writer, done.replacedUnseen),
              ...newerReplacedNotices(workspaceId, hostId, writer, overNewer),
            ])
              yield* PubSub.publish(noticeHub, notice);
          }
          for (const path of done.evicted)
            if ((pinned.get(key)?.get(path) ?? Number.POSITIVE_INFINITY) < started)
              pinned.get(key)?.delete(path);
          progress.step = () => "saving agreement";
          if (JSON.stringify(done.base) !== JSON.stringify(base))
            yield* writeBase(hostId, workspaceId, done.base);
          progress.step = () => "limit notices";
          yield* speak(hostId, workspaceId, own.seen, there.seen, done.refused, host.value.name);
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
          progress.step = () => "counting stored changes";
          const ended = yield* Clock.currentTimeMillis;
          rememberRound(
            lastRound,
            key,
            done,
            own.seen,
            there.seen,
            ended,
            yield* kept.counted,
            disk,
          );
          return { cut: done.cut, unsent: done.unsent, completed: true };
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("shared folder: a round failed").pipe(
              Effect.annotateLogs({ hostId, workspaceId, cause: String(cause) }),
              Effect.as({ cut: false, unsent: undefined }),
            ),
          ),
        ),
      );

    const { round, keep, comparing, stopped } = yield* sharedMirrors(mirrored, every, runRound);

    const folderOf: SharedFoldersShape["folderOf"] = (workspaceId) =>
      treeOf(workspaceId).pipe(
        Effect.flatMap((tree) =>
          tree.open.pipe(Effect.tap(() => store?.watch(workspaceId, tree) ?? Effect.void)),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("shared folder: couldn't make one").pipe(
            Effect.annotateLogs({ workspaceId, cause: String(cause) }),
            Effect.as(undefined),
          ),
        ),
      );

    const forSession = yield* folderForSession({
      get: hosts.get,
      folderOf,
      round,
      keep,
      inStepBefore: (hostId, workspaceId) =>
        Effect.map(
          readBaseNoneIfUnnamed(hostId, workspaceId),
          (base) => Object.keys(base.files).length > 0,
        ),
      openedOn: (hostId, workspaceId, held) => {
        const key = keyOf(hostId, workspaceId);
        if (!openedOn.has(key)) openedOn.set(key, held);
      },
      waits: { ...waits, here: waits.here ?? SHARED_HERE_WAIT },
    });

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
        const workspaceId = sharedWorkspaceOf(thread);
        if (workspaceId === undefined) return undefined;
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
        const key = keyOf(hostId, workspaceId);
        if (lastRound.has(key) && !comparing(key) && thread.role !== "dream")
          yield* keep(hostId, workspaceId);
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

    const pin: SharedFoldersShape["pin"] = (thread, paths) =>
      Effect.gen(function* () {
        const workspaceId = sharedWorkspaceOf(thread);
        if (workspaceId === undefined) return;
        const checkout = effectiveCheckout(thread);
        if (isLocalHost(checkout)) return;
        const key = keyOf(hostOf(checkout), workspaceId);
        const asked = pinned.get(key) ?? new Map<string, number>();
        const now = yield* Clock.currentTimeMillis;
        for (const path of paths) asked.set(path, now);
        pinned.set(key, asked);
      });

    const bringNamed: SharedFoldersShape["bringNamed"] = (
      thread,
      text,
      within = waits.named ?? SHARED_NAMED_WAIT,
    ) =>
      Effect.gen(function* () {
        const workspaceId = sharedWorkspaceOf(thread);
        const checkout = effectiveCheckout(thread);
        if (workspaceId === undefined) return;
        if (isLocalHost(checkout) || thread.role === "dream") return;
        const named = namedSharedPaths(text);
        if (named.length === 0) return;
        const behind = Effect.filter(named, (path) =>
          arrival(thread, path).pipe(
            Effect.map((at) => at?.sha256 !== undefined && at.held === undefined && !at.there),
          ),
        );
        const waiting = yield* behind;
        if (waiting.length === 0) return;
        yield* pin(thread, waiting);
        const hostId = hostOf(checkout);
        const key = keyOf(hostId, workspaceId);
        const until = (yield* Clock.currentTimeMillis) + Duration.toMillis(within);
        let left = waiting.length;
        while ((yield* Clock.currentTimeMillis) < until && !isFlushing(key)) {
          const done = yield* round(hostId, workspaceId, undefined, until);
          if (done === undefined) return;
          const still = (yield* behind).length;
          if (still === 0 || (still >= left && !done.cut)) return;
          left = still;
          const rest = until - (yield* Clock.currentTimeMillis);
          yield* Effect.sleep(Math.max(0, Math.min(rest, Duration.toMillis(SHARED_NAMED_GAP))));
        }
      }).pipe(Effect.catchCause(() => Effect.void));

    const compareBack = Effect.suspend(() =>
      Effect.forEach(
        stopped(),
        ({ hostId, workspaceId }) =>
          hosts.get(hostId).pipe(
            Effect.flatMap((host) =>
              host.shared === undefined ? Effect.void : keep(hostId, workspaceId),
            ),
            Effect.ignore,
          ),
        { discard: true },
      ),
    );

    const { statusOf, arrival, filesUnder } = copyStatus(
      treeOf,
      lastRound,
      store?.last ?? (() => Effect.succeed(undefined)),
      {
        disk: diskOf,
        holds: (hostId, workspaceId, path) =>
          hosts.get(hostId).pipe(
            Effect.flatMap(
              (host) =>
                host.shared
                  ?.read(workspaceId, path, 0, 0)
                  .pipe(Effect.map((part) => part.sha256)) ?? Effect.succeed(undefined),
            ),
            Effect.timeoutOption(SHARED_HOLDS_WAIT),
            Effect.map(Option.getOrUndefined),
            Effect.orElseSucceed(() => undefined),
          ),
      },
    );

    const manage = sharedManage({
      store,
      log,
      rootOf: (workspaceId) =>
        treeOf(workspaceId).pipe(
          Effect.map((tree) => tree.root),
          Effect.catchCause(() => Effect.succeed(undefined)),
        ),
      folderOf,
      rounds: lastRound,
      disk: diskOf,
      threads: versions?.threads ?? Effect.succeed([]),
      ...(versions?.keepFor === undefined ? {} : { keepFor: versions.keepFor }),
      ...(versions?.archiveKeepFor === undefined
        ? {}
        : { archiveKeepFor: versions.archiveKeepFor }),
    });

    return SharedFolders.of({
      manage,
      statusOf,
      arrival,
      filesUnder,
      pin,
      bringNamed,
      forSession,
      folderOf,
      flush,
      settle: store?.settle ?? Effect.void,
      placesOf,
      notices: pending.notices,
      dropGoneMachines,
      compareBack,
    });
  });
