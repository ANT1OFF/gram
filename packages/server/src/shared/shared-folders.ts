import {
  effectiveCheckout,
  HostId,
  hostOf,
  isLocalHost,
  type Thread,
  WorkspaceId,
} from "@gram/contracts";
import { isSharedWorkspaceId } from "@gram/contracts/server";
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
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ServerConfig } from "../config.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { SqlClient } from "../platform/unstable.ts";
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
import { sharedTrees, sideOf } from "./host-shared.ts";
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
import { replacedNotices } from "./replaced-notice.ts";
import { sharedLog, soleThreadOf } from "./shared-log.ts";
import { makeSharedStore, unkeptRound } from "./shared-store.ts";
export type { SharedNotice } from "./limit-notices.ts";
export type { SharedArrival, SharedPlaces, SharedStatus } from "./copy-status.ts";
export type { SharedManage } from "./manage.ts";
export { sessionFolder, unarrivedFiles } from "./copy-status.ts";
export { sharedFolderNote } from "./note.ts";
import {
  NO_BASE,
  SHARED_ROUND_BUDGET,
  type SharedBase,
  type SharedBudget,
  syncRound,
} from "./sync.ts";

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
        const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
        const threads = yield* Effect.serviceOption(ThreadStore);
        const keep = Option.isSome(sql)
          ? {
              sql: sql.value,
              threads: Option.isSome(threads) ? threads.value.listThreads : Effect.succeed([]),
            }
          : undefined;
        const folders = yield* makeSharedFolders(
          config.dataDir,
          hosts,
          SHARED_SYNC_EVERY,
          undefined,
          undefined,
          keep,
        );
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
    "sql" | "threads" | "maxBytes" | "keepFor" | "archiveKeepFor"
  > & {
    readonly every?: Duration.Input;
  },
) =>
  Effect.gen(function* () {
    const treeOf = sharedTrees(
      join(dataDir, "shared"),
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
    const basesDir = join(dataDir, "shared-sync");
    const rounds = makeKeyedLock<string>();
    const mirrored = new Map<HostId, Set<WorkspaceId>>();
    const refusalLastSaid = new Map<string, string>();
    const lastRound: SharedRoundsSeen = new Map();
    const pinned = new Map<string, Map<string, number>>();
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
          const paths = (key: string) => {
            const value: unknown = (parsed as Record<string, unknown>)[key];
            return Array.isArray(value)
              ? value.filter((path): path is string => typeof path === "string")
              : undefined;
          };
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
            remote: paths("remote"),
          };
        } catch {
          return NO_BASE;
        }
      });

    const writeBase = (hostId: HostId, workspaceId: WorkspaceId, base: SharedBase) =>
      Effect.tryPromise(async () => {
        const file = baseFile(hostId, workspaceId);
        await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
        const partial = await open(`${file}.partial`, "w", 0o600);
        try {
          await partial.writeFile(JSON.stringify(base));
          await partial.sync();
        } finally {
          await partial.close();
        }
        await rename(`${file}.partial`, file);
      });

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
    const log = versions === undefined ? undefined : sharedLog(versions.sql);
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
                const reads = yield* sharedLog(versions.sql).reads(workspaceId);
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
          if (done.replacedUnseen.length > 0) {
            const writer = soleThreadOf(
              yield* (versions?.threads ?? Effect.succeed([])).pipe(Effect.orElseSucceed(() => [])),
              hostId,
              workspaceId,
            );
            for (const notice of replacedNotices(workspaceId, hostId, writer, done.replacedUnseen))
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
          rememberRound(lastRound, key, done, own.seen, there.seen, ended, yield* kept.counted);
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

    const { round, keep, comparing } = yield* sharedMirrors(mirrored, every, runRound);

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
        const workspaceId = thread.workspaceId;
        if (workspaceId === undefined || !isSharedWorkspaceId(workspaceId)) return;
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
        const workspaceId = thread.workspaceId;
        const checkout = effectiveCheckout(thread);
        if (workspaceId === undefined || !isSharedWorkspaceId(workspaceId)) return;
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

    const { statusOf, arrival, filesUnder } = copyStatus(treeOf, lastRound, store?.last);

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
      placesOf,
      notices: pending.notices,
      dropGoneMachines,
    });
  });
