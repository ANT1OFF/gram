import {
  effectiveCheckout,
  type HostId,
  hostOf,
  isLocalHost,
  isSharedWorkspaceId,
  type Thread,
  type WorkspaceId,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ServerConfig } from "../config.ts";
import { makeKeyedLock } from "../git/keyed-lock.ts";
import { WorkerHosts, type WorkerHostsShape } from "../host/worker-host.ts";
import { sharedTrees, sideOf } from "./host-shared.ts";
export { sharedFolderNote } from "./note.ts";
import {
  NO_BASE,
  SHARED_ROUND_BUDGET,
  type SharedBase,
  type SharedBudget,
  type SharedSide,
  syncRound,
} from "./sync.ts";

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
}

/** A thread's shared folder on this machine and on the thread's own. */
export interface SharedPlaces {
  readonly here: string;
  readonly there: string | undefined;
  readonly inStep: Effect.Effect<void>;
}

const keyOf = (hostId: HostId, workspaceId: WorkspaceId) => `${hostId}\u0000${workspaceId}`;

export class SharedFolders extends Context.Service<SharedFolders, SharedFoldersShape>()(
  "@gram/server/SharedFolders",
) {
  static readonly layer: Layer.Layer<SharedFolders, never, ServerConfig | WorkerHosts> =
    Layer.effect(
      SharedFolders,
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const hosts = yield* WorkerHosts;
        return yield* makeSharedFolders(config.dataDir, hosts);
      }),
    );
}

/** The shared folders under `dataDir`, mirrored to `hosts`' machines. */
export const makeSharedFolders = (
  dataDir: string,
  hosts: Pick<WorkerHostsShape, "get">,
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
          const own = yield* ownSide(workspaceId);
          const base = yield* readBaseNoneIfUnnamed(hostId, workspaceId);
          const done = yield* kind === undefined
            ? syncRound(own, sideOf(host.value.shared, workspaceId), base, {
                ...budget,
                enough: () => isFlushing(key),
              })
            : syncRound(
                own,
                sideOf(host.value.shared, workspaceId),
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

    return SharedFolders.of({ forSession, folderOf, flush, placesOf });
  });
