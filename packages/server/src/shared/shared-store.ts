import type { HostId, Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import {
  isSharedHeldName,
  isSharedPath,
  SHARED_ABSENT,
  SHARED_PART_BYTES,
  SHARED_STORE_MAX_BYTES,
  type SharedEntry,
} from "@gram/contracts/server";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Queue from "effect/Queue";
import { lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import { durableCommit } from "../persistence/durable-commit.ts";
import type { SqlClient } from "../platform/unstable.ts";
import { type SharedChange, sharedLog, type SharedVersion, soleThreadOf } from "./shared-log.ts";
import { type BodyKept, isSha256, stagedAt, storeBodies } from "./store-bodies.ts";
import { storeSweep } from "./store-sweep.ts";
import type { SharedSide } from "./sync.ts";
import {
  goneByName,
  type SetAside,
  type SharedDisplaced,
  type SharedTree,
  type SharedWrite,
} from "./tree.ts";
import type { SharedRoundStore, SharedStore, SharedStoreTrouble } from "./store-contract.ts";
import {
  asLogged,
  type SharedListed,
  type SharedStoreChanging,
  storeActs,
  storeWrites,
} from "./store-actions.ts";

export { SHARED_STORE_DIR } from "./store-bodies.ts";
export { SHARED_ARCHIVE_KEEP_FOR, SHARED_STORE_KEEP_FOR } from "./store-sweep.ts";
export {
  SharedRefused,
  type SharedStoreAccess,
  type SharedStoreChanging,
} from "./store-actions.ts";
export {
  type SharedLogCount,
  type SharedRoundStore,
  type SharedStore,
  type SharedStoreTrouble,
  unkeptRound,
} from "./store-contract.ts";

/**
 * The most changes one workspace's store holds waiting to be logged: past it a change is dropped
 * with a warning and a notice, and the folder's next listing logs what it then holds.
 */
export const SHARED_STORE_QUEUE = 1_000;

const COUNT_WAIT = Duration.millis(200);
/**
 * How long a round waits to read what the tools deleted: longer than for a count, since without it
 * the round leaves every file the control plane lacks for the next one.
 */
const INTENDED_WAIT = Duration.seconds(2);

const LOSER_WAIT = Duration.seconds(10);
const LOSER_TRIES = 3;
const FLUSH_POLL = Duration.millis(50);

type ThreadOf = Effect.Effect<ThreadId | undefined>;

interface Row {
  readonly sha256: string | undefined;
  readonly size: number;
  readonly hostId?: HostId;
  readonly thread: ThreadOf;
  readonly conflict?: boolean;
  readonly refused?: boolean;
  readonly unlessLatest?: boolean;
  readonly loser?: boolean;
  readonly winnerAgain?: boolean;
}

interface Body {
  readonly sha256: string;
  readonly from: { readonly take: SetAside } | { readonly copy: string };
}

interface Job {
  readonly task?: (tree: SharedTree) => Effect.Effect<void>;
  readonly path: string;
  readonly rows: ReadonlyArray<Row>;
  readonly bodies: ReadonlyArray<Body>;
  readonly onlyIfCopied?: boolean;
  readonly logged?: () => void;
  readonly finish?: () => void;
}

interface Kept {
  readonly latest: Map<string, SharedVersion>;
}

const carried = (path: string) => isSharedPath(path) && !isSharedHeldName(path);

const lastPart = (write: Parameters<SharedSide["write"]>[0]) =>
  write.offset + Buffer.byteLength(write.data, "base64") >= write.size;

const placingKey = (workspaceId: WorkspaceId, path: string) => `${workspaceId}\u0000${path}`;

/**
 * The shared folder's store on the control plane: each version's body by hash and each change in
 * the `shared_log` table. A file a round replaces keeps a second name in staging, by a hard link made
 * just before the write's rename (a delete keeps it in the folder's trash, which the store copies
 * from), so the round never waits on the
 * store and nothing is lost while it is slow; the body is hashed, deduplicated, counted against
 * `SHARED_STORE_MAX_BYTES` and logged afterwards, by one fiber per workspace, from a queue of at
 * most `SHARED_STORE_QUEUE` changes. A version whose body it couldn't keep is logged as not kept,
 * with a warning, and a notice unless only a listing raced a local writer.
 *
 * Nothing is dropped from the store before the folder has been listed since it started, and
 * never a body that listing saw on disk or that a job or a tool's call under way holds
 * (`SweepGuard`). Each listing also keeps again the body of a current version the store lacks.
 */
export const makeSharedStore = (
  dataDir: string,
  options: {
    readonly sql: SqlClient.SqlClient;
    /** The threads now, to name the one that wrote a change when it was alone on its machine. */
    readonly threads: Effect.Effect<ReadonlyArray<Thread>>;
    /** Told each outcome: `true` while `trouble` holds for the workspace, `false` once it doesn't. */
    readonly trouble: (
      workspaceId: WorkspaceId,
      trouble: SharedStoreTrouble,
      holds: boolean,
    ) => Effect.Effect<void>;
    readonly every: Duration.Input;
    readonly maxBytes?: number;
    /** How long an earlier version is kept once replaced; `SHARED_STORE_KEEP_FOR` unless given. */
    readonly keepFor?: Duration.Input;
    /** How long what an archive took out is kept; `SHARED_ARCHIVE_KEEP_FOR` unless given. */
    readonly archiveKeepFor?: Duration.Input;
    /** Run with each age sweep: the folder as the log has it, for the orchestrator's tidy line. */
    readonly swept?: (
      workspaceId: WorkspaceId,
      latest: ReadonlyMap<string, SharedVersion>,
      now: number,
    ) => Effect.Effect<void>;
  },
) =>
  Effect.gen(function* () {
    const log = sharedLog(options.sql);
    const bodies = storeBodies(dataDir, options.maxBytes ?? SHARED_STORE_MAX_BYTES);
    const workers = yield* FiberMap.make<WorkspaceId>();
    const scope = yield* Effect.scope;
    const started = new Map<WorkspaceId, Deferred.Deferred<void>>();
    const queues = new Map<WorkspaceId, Queue.Queue<Job>>();
    const kept = new Map<WorkspaceId, Kept>();
    const placing = new Map<string, number>();
    const every = Duration.toMillis(Duration.fromInputUnsafe(options.every));
    const onDisk = new Map<WorkspaceId, ReadonlySet<string>>();
    const heldByWork = new Map<WorkspaceId, Map<string, number>>();
    /** Holds `sha256s` against every sweep until what it answers is run. */
    const holding = (workspaceId: WorkspaceId, sha256s: ReadonlyArray<string>) => {
      let held = heldByWork.get(workspaceId);
      if (held === undefined) {
        held = new Map();
        heldByWork.set(workspaceId, held);
      }
      for (const sha256 of sha256s) held.set(sha256, (held.get(sha256) ?? 0) + 1);
      const mine = held;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        for (const sha256 of sha256s) {
          const left = (mine.get(sha256) ?? 1) - 1;
          if (left > 0) mine.set(sha256, left);
          else mine.delete(sha256);
        }
      };
    };
    const sweep = storeSweep(
      log,
      bodies,
      {
        listed: (workspaceId) => onDisk.has(workspaceId),
        holds: (workspaceId, sha256) =>
          onDisk.get(workspaceId)?.has(sha256) === true ||
          heldByWork.get(workspaceId)?.has(sha256) === true,
      },
      options.keepFor,
      options.archiveKeepFor,
    );
    const tryAgainAt = new Map<WorkspaceId, Map<string, number>>();
    const heldByCall = new Map<WorkspaceId, Array<() => void>>();

    const said = (workspaceId: WorkspaceId, trouble: SharedStoreTrouble, holds: boolean) =>
      options.trouble(workspaceId, trouble, holds).pipe(Effect.ignore);

    const soleThread = (hostId: HostId | undefined, workspaceId: WorkspaceId) =>
      options.threads.pipe(
        Effect.map((threads) => soleThreadOf(threads, hostId, workspaceId)),
        Effect.catchCause(() => Effect.succeed(undefined)),
      );

    const mark = (workspaceId: WorkspaceId, path: string) => {
      const key = placingKey(workspaceId, path);
      placing.set(key, (placing.get(key) ?? 0) + 1);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const left = (placing.get(key) ?? 1) - 1;
        if (left > 0) placing.set(key, left);
        else placing.delete(key);
      };
    };

    const discard = (job: Job) =>
      Effect.gen(function* () {
        for (const body of job.bodies)
          if ("take" in body.from) {
            const { take } = body.from;
            yield* Effect.promise(() => take.drop());
          }
        job.finish?.();
      });

    const submit = (workspaceId: WorkspaceId, job: Job) =>
      Effect.suspend(() => {
        const queue = queues.get(workspaceId);
        if (queue !== undefined && Queue.offerUnsafe(queue, job)) return Effect.void;
        return behind(
          discard(job).pipe(
            Effect.andThen(
              queue === undefined
                ? Effect.void
                : Effect.logWarning(
                    "shared folder: the store is behind, a change wasn't logged",
                  ).pipe(
                    Effect.annotateLogs({ workspaceId, path: job.path }),
                    Effect.andThen(said(workspaceId, "failing", true)),
                  ),
            ),
          ),
        );
      });

    const stateOf = (workspaceId: WorkspaceId) =>
      Effect.gen(function* () {
        const known = kept.get(workspaceId);
        if (known !== undefined) return known;
        const state: Kept = { latest: yield* log.latest(workspaceId) };
        kept.set(workspaceId, state);
        return state;
      });

    const keptAlready = (workspaceId: WorkspaceId, sha256: string) =>
      Effect.promise(async () =>
        !isSha256(sha256)
          ? false
          : lstat(join(bodies.folderOf(workspaceId), "objects", sha256)).then(
              (info) => info.isFile(),
              () => false,
            ),
      );

    const run = (workspaceId: WorkspaceId, tree: SharedTree, job: Job) =>
      Effect.gen(function* () {
        if (!(yield* stillThere(workspaceId))) {
          yield* discard(job);
          return false;
        }
        const state = yield* stateOf(workspaceId);
        const outcome = new Map<string, BodyKept>();
        const keptNow: string[] = [];
        yield* Effect.addFinalizer(() =>
          Effect.sync(
            holding(workspaceId, [
              ...job.bodies.map((each) => each.sha256),
              ...job.rows.flatMap((row) => (row.sha256 === undefined ? [] : [row.sha256])),
            ]),
          ),
        );
        const roomFor = sweep.roomFor(workspaceId);
        for (const body of job.bodies) {
          const done = yield* bodies
            .keep(
              workspaceId,
              body.sha256,
              "take" in body.from ? { take: body.from.take.path } : { copy: body.from.copy, tree },
              roomFor,
            )
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("shared folder: the store couldn't keep a body").pipe(
                  Effect.annotateLogs({ workspaceId, path: job.path, cause: String(cause) }),
                  Effect.as("failed" as const),
                ),
              ),
            );
          if (!outcome.has(body.sha256) || done === "kept" || done === "had")
            outcome.set(body.sha256, done);
          if (done === "kept") keptNow.push(body.sha256);
          if (done === "kept") yield* log.kept(workspaceId, body.sha256);
          if (done === "kept") yield* said(workspaceId, "full", false);
          if (done === "kept" || done === "had") yield* said(workspaceId, "failing", false);
          if (done === "full") yield* said(workspaceId, "full", true);
          if (done === "failed") yield* said(workspaceId, "failing", true);
        }
        if (
          job.onlyIfCopied === true &&
          job.bodies.some((b) => outcome.get(b.sha256) === "changed")
        )
          return true;
        let beforeLoser: SharedVersion | undefined;
        for (const row of job.rows) {
          const latest = state.latest.get(job.path);
          if (row.unlessLatest === true && latest?.sha256 === row.sha256) continue;
          if (row.loser === true) beforeLoser = latest;
          const source = row.winnerAgain === true ? beforeLoser : undefined;
          if (row.winnerAgain === true && source?.sha256 === undefined) continue;
          const sha256 = source === undefined ? row.sha256 : source.sha256;
          const done = sha256 === undefined ? undefined : outcome.get(sha256);
          const isKept =
            sha256 !== undefined &&
            (done === "kept" || done === "had" || (yield* keptAlready(workspaceId, sha256)));
          const change: SharedChange = {
            path: job.path,
            sha256,
            size: source?.size ?? row.size,
            at: yield* Clock.currentTimeMillis,
            hostId: source === undefined ? row.hostId : source.hostId,
            threadId: source === undefined ? yield* row.thread : source.threadId,
            conflict: row.conflict === true,
            refused: row.refused === true,
            kept: isKept,
          };
          const seq = yield* log.append(workspaceId, change);
          if (seq === undefined) {
            for (const sha of keptNow)
              yield* Effect.promise(() =>
                rm(join(bodies.folderOf(workspaceId), "objects", sha), { force: true }),
              );
            return false;
          }
          state.latest.set(job.path, { ...change, seq });
          job.logged?.();
          if (sha256 !== undefined && !isKept)
            yield* Effect.logWarning("shared folder: a version was logged without its body").pipe(
              Effect.annotateLogs({ workspaceId, path: job.path, why: done ?? "not given" }),
            );
        }
        return true;
      }).pipe(Effect.scoped, Effect.ensuring(Effect.sync(() => job.finish?.())));

    const marked = (workspaceId: WorkspaceId, path: string) =>
      placing.has(placingKey(workspaceId, path));

    const listed = new Map<WorkspaceId, SharedListed>();
    const listedNow = new Set<WorkspaceId>();
    const pass = (workspaceId: WorkspaceId, tree: SharedTree) =>
      Effect.gen(function* () {
        const began = yield* Clock.currentTimeMillis;
        listedNow.delete(workspaceId);
        const settled = (complete: boolean) => {
          listed.set(workspaceId, { at: began, complete });
          listedNow.add(workspaceId);
        };
        const listing = yield* tree.list;
        const state = yield* stateOf(workspaceId);
        onDisk.set(workspaceId, new Set(listing.entries.map((entry) => entry.sha256)));
        const inStore = yield* Effect.tryPromise(() => bodies.present(workspaceId));
        const again = tryAgainAt.get(workspaceId) ?? new Map<string, number>();
        tryAgainAt.set(workspaceId, again);
        for (const sha256 of again.keys()) if (inStore.has(sha256)) again.delete(sha256);
        const local = yield* Effect.cached(soleThread(undefined, workspaceId));
        for (const entry of listing.entries) {
          if (!carried(entry.path) || marked(workspaceId, entry.path)) continue;
          const logged = state.latest.get(entry.path)?.sha256 === entry.sha256;
          if (logged && (inStore.has(entry.sha256) || began < (again.get(entry.sha256) ?? 0)))
            continue;
          if (logged) again.set(entry.sha256, began + sweep.ageEvery);
          const going = yield* run(workspaceId, tree, {
            path: entry.path,
            onlyIfCopied: true,
            bodies: [{ sha256: entry.sha256, from: { copy: entry.path } }],
            rows: logged ? [] : [{ sha256: entry.sha256, size: entry.size, thread: local }],
          });
          if (!going) return false;
        }
        if (!listing.complete) {
          settled(false);
          return true;
        }
        const there = new Set([...listing.entries.map((e) => e.path), ...listing.held]);
        for (const [path, was] of state.latest) {
          if (was.sha256 === undefined || there.has(path) || !carried(path)) continue;
          if (marked(workspaceId, path)) continue;
          if (!(yield* Effect.promise(() => goneByName(tree.root, path)))) continue;
          const going = yield* run(workspaceId, tree, {
            path,
            bodies: [],
            rows: [{ sha256: undefined, size: 0, thread: local, unlessLatest: true }],
          });
          if (!going) return false;
        }
        settled(true);
        return true;
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("shared folder: the store couldn't list the folder").pipe(
            Effect.annotateLogs({ workspaceId, cause: String(cause) }),
            Effect.andThen(
              Effect.sync(() => {
                const before = listed.get(workspaceId);
                listed.set(workspaceId, {
                  ...(before?.at === undefined ? {} : { at: before.at }),
                  complete: false,
                });
              }),
            ),
            Effect.as(true),
          ),
        ),
      );

    const stillThere = (workspaceId: WorkspaceId) =>
      log.alive(workspaceId).pipe(Effect.catchCause(() => Effect.succeed(true)));

    const worker = (workspaceId: WorkspaceId, tree: SharedTree, queue: Queue.Queue<Job>) =>
      Effect.gen(function* () {
        let nextPass = 0;
        let nextAgeSweep = 0;
        for (;;) {
          if (!(yield* stillThere(workspaceId))) return;
          const now = yield* Clock.currentTimeMillis;
          if (now >= nextPass) {
            if (!(yield* pass(workspaceId, tree))) return;
            nextPass = (yield* Clock.currentTimeMillis) + every;
            continue;
          }
          if (now >= nextAgeSweep) {
            yield* sweep.aged(workspaceId, now);
            nextAgeSweep = now + sweep.ageEvery;
            if (options.swept !== undefined) {
              const state = yield* stateOf(workspaceId).pipe(Effect.option);
              if (state._tag === "Some")
                yield* options.swept(workspaceId, state.value.latest, now).pipe(Effect.ignore);
            }
          }
          const job = yield* Queue.take(queue).pipe(
            Effect.timeoutOption(Duration.millis(Math.min(nextPass, nextAgeSweep) - now)),
          );
          if (job._tag === "None") continue;
          const { task } = job.value;
          if (task !== undefined) {
            yield* task(tree);
            continue;
          }
          const going = yield* run(workspaceId, tree, job.value).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("shared folder: the store couldn't log a change").pipe(
                Effect.annotateLogs({ workspaceId, path: job.value.path, cause: String(cause) }),
                Effect.andThen(said(workspaceId, "failing", true)),
                Effect.andThen(discard(job.value)),
                Effect.as(true),
              ),
            ),
          );
          if (!going) return;
        }
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            queues.delete(workspaceId);
            kept.delete(workspaceId);
            const left = yield* Queue.clear(queue).pipe(
              Effect.catchCause(() => Effect.succeed([])),
            );
            Queue.shutdownUnsafe(queue);
            for (const job of left) yield* discard(job);
          }),
        ),
      );

    const watch: SharedStore["watch"] = (workspaceId, tree) =>
      Effect.suspend(() => {
        const known = started.get(workspaceId);
        if (known !== undefined) return Deferred.await(known);
        const ready = Deferred.makeUnsafe<void>();
        started.set(workspaceId, ready);
        return Effect.gen(function* () {
          if (!(yield* stillThere(workspaceId))) return;
          yield* bodies.clearStaged(workspaceId);
          const queue = yield* Queue.dropping<Job>(SHARED_STORE_QUEUE);
          queues.set(workspaceId, queue);
          yield* FiberMap.run(workers, workspaceId, worker(workspaceId, tree, queue));
        }).pipe(Effect.ensuring(Deferred.succeed(ready, undefined)));
      });

    const claimReplaced: SharedStore["claimReplaced"] = (workspaceId, held, size) =>
      queues.has(workspaceId) ? bodies.claim(workspaceId, held, size) : Promise.resolve(undefined);
    const behind = (effect: Effect.Effect<unknown>) => Effect.asVoid(Effect.forkIn(effect, scope));
    const putOff = new Map<string, number>();

    const within = <A>(wait: Duration.Input, effect: Effect.Effect<A, unknown>) =>
      Effect.gen(function* () {
        const fiber = yield* Effect.forkIn(
          effect.pipe(Effect.catchCause(() => Effect.succeed(undefined))),
          scope,
        );
        const done = yield* Fiber.join(fiber).pipe(Effect.timeoutOption(wait));
        return done._tag === "Some" ? done.value : undefined;
      });

    const last: SharedStore["last"] = (workspaceId) => within(COUNT_WAIT, log.last(workspaceId));

    const forRound: SharedStore["forRound"] = (
      hostId,
      workspaceId,
      tree,
      host,
      { counting, enough },
    ) =>
      Effect.gen(function* () {
        yield* behind(watch(workspaceId, tree));
        const before = counting && !enough() ? yield* last(workspaceId) : undefined;
        const remote = yield* Effect.cached(soleThread(hostId, workspaceId));
        const local = yield* Effect.cached(soleThread(undefined, workspaceId));
        const conflicts = new Set<string>();
        const refusedBack = new Set<string>();
        const onServer = new Map<string, SharedEntry>();
        let mine = 0;
        const logged = () => {
          mine += 1;
        };
        const submitted = (job: Job) => submit(workspaceId, { ...job, logged });

        const planned: SharedRoundStore["planned"] = (plan, server) =>
          Effect.gen(function* () {
            for (const entry of server.entries) onServer.set(entry.path, entry);
            for (const step of plan.steps)
              if (step.kind === "copy" && step.conflict === true) conflicts.add(step.entry.path);
            for (const refusal of plan.refused)
              for (const path of refusal.paths) {
                if (refusal.on === "host") {
                  refusedBack.add(path);
                  continue;
                }
                const entry = onServer.get(path);
                if (entry === undefined || !carried(path)) continue;
                yield* submitted({
                  path,
                  bodies: [{ sha256: entry.sha256, from: { copy: path } }],
                  rows: [
                    { sha256: entry.sha256, size: entry.size, thread: local, unlessLatest: true },
                    {
                      sha256: entry.sha256,
                      size: entry.size,
                      hostId,
                      thread: remote,
                      refused: true,
                    },
                  ],
                });
              }
          });

        const replacedSize = (path: string, aside: string | undefined) =>
          aside === undefined
            ? Effect.succeed(onServer.get(path)?.size ?? 0)
            : Effect.promise(() =>
                lstat(aside).then(
                  (info) => info.size,
                  () => 0,
                ),
              );

        const serverSide: SharedSide = {
          ...tree,
          write: (write) =>
            Effect.gen(function* () {
              if (!lastPart(write) || !carried(write.path)) return yield* tree.write(write);
              return yield* Effect.uninterruptible(placedAndHanded(write));
            }),
          remove: (path, ifMatch) =>
            Effect.gen(function* () {
              if (!carried(path)) return yield* tree.remove(path, ifMatch);
              return yield* Effect.uninterruptible(removedAndHanded(path, ifMatch));
            }),
        };

        /**
         * Keeps and logs a file a step took out of `path` and couldn't put back, because another
         * writer took the name meanwhile: under the hash its bytes had in the trash, as a version
         * of its own, so it is neither lost nor passed off as the version the step expected.
         */
        const leftInTrash = (path: string, left: SharedDisplaced, unmark: () => void) =>
          left.sha256 === undefined
            ? Effect.sync(unmark)
            : submitted({
                path,
                finish: unmark,
                bodies: [{ sha256: left.sha256, from: { copy: left.at } }],
                rows: [
                  {
                    sha256: left.sha256,
                    size: left.size,
                    thread: local,
                    unlessLatest: true,
                    conflict: true,
                  },
                ],
              });

        const placedAndHanded = (write: SharedWrite) =>
          Effect.gen(function* () {
            const unmark = mark(workspaceId, write.path);
            const done = yield* tree.write(write).pipe(Effect.onError(() => Effect.sync(unmark)));
            if (!done.placed) {
              if (done.displaced === undefined) unmark();
              else yield* leftInTrash(write.path, done.displaced, unmark);
              return { placed: false };
            }
            const conflict = conflicts.has(write.path);
            const aside = done.setAside;
            const inTrash = done.displaced;
            const replaced: Row[] =
              write.ifMatch === SHARED_ABSENT
                ? []
                : [
                    {
                      sha256: write.ifMatch,
                      size: inTrash?.size ?? (yield* replacedSize(write.path, aside)),
                      thread: local,
                      unlessLatest: !conflict,
                      conflict,
                    },
                  ];
            yield* submitted({
              path: write.path,
              finish: unmark,
              bodies: [
                ...(aside === undefined
                  ? []
                  : [{ sha256: write.ifMatch, from: { take: stagedAt(aside) } }]),
                ...(inTrash === undefined
                  ? []
                  : [{ sha256: write.ifMatch, from: { copy: inTrash.at } }]),
                { sha256: write.sha256, from: { copy: write.path } },
              ],
              rows: [
                ...replaced,
                {
                  sha256: write.sha256,
                  size: write.size,
                  hostId,
                  thread: remote,
                  conflict,
                  refused: refusedBack.has(write.path),
                },
              ],
            });
            return { placed: true };
          });

        const removedAndHanded = (path: string, ifMatch: string) =>
          Effect.gen(function* () {
            const unmark = mark(workspaceId, path);
            const done = yield* tree
              .remove(path, ifMatch)
              .pipe(Effect.onError(() => Effect.sync(unmark)));
            if (!done.removed) {
              if (done.displaced === undefined) unmark();
              else yield* leftInTrash(path, done.displaced, unmark);
              return { removed: false };
            }
            const trashedAt = done.trash;
            yield* submitted({
              path,
              finish: unmark,
              bodies:
                trashedAt === undefined ? [] : [{ sha256: ifMatch, from: { copy: trashedAt } }],
              rows: [
                ...(trashedAt === undefined
                  ? []
                  : [
                      {
                        sha256: ifMatch,
                        size: onServer.get(path)?.size ?? 0,
                        thread: local,
                        unlessLatest: true,
                      },
                    ]),
                { sha256: undefined, size: 0, hostId, thread: remote, unlessLatest: true },
              ],
            });
            return { removed: true };
          });

        const waiting = new Map<string, Job>();
        const flushWaiting = Effect.gen(function* () {
          while (!enough()) yield* Effect.sleep(FLUSH_POLL);
          return undefined;
        });

        const loserOf = (write: Parameters<SharedSide["write"]>[0]) =>
          Effect.gen(function* () {
            const first = yield* host.read(write.path, 0, SHARED_PART_BYTES).pipe(Effect.option);
            if (first._tag === "Some" && first.value.sha256 !== write.ifMatch)
              return { changed: true as const };
            const staged =
              first._tag === "None"
                ? undefined
                : yield* bodies
                    .fetch(workspaceId, host, write.path, first.value, write.ifMatch, enough)
                    .pipe(
                      Effect.timeoutOption(LOSER_WAIT),
                      Effect.map((got) => (got._tag === "Some" ? got.value : undefined)),
                      Effect.raceFirst(flushWaiting),
                      Effect.catchCause(() => Effect.succeed(undefined)),
                    );
            return { staged, size: first._tag === "Some" ? first.value.size : 0 };
          });

        const hostSide: SharedSide = {
          ...host,
          write: (write) =>
            Effect.gen(function* () {
              if (!carried(write.path)) return yield* host.write(write);
              const key = placingKey(workspaceId, write.path);
              if (write.offset === 0) {
                const conflict = conflicts.has(write.path) && write.ifMatch !== SHARED_ABSENT;
                const winner: Row = {
                  sha256: write.sha256,
                  size: write.size,
                  thread: local,
                  unlessLatest: true,
                };
                const current: Body = { sha256: write.sha256, from: { copy: write.path } };
                if (!conflict)
                  waiting.set(write.path, {
                    path: write.path,
                    onlyIfCopied: true,
                    bodies: [current],
                    rows: [winner],
                  });
                else {
                  const loser = yield* loserOf(write);
                  if ("changed" in loser) return yield* host.write(write);
                  const tries = (putOff.get(key) ?? 0) + 1;
                  if (loser.staged === undefined && tries < LOSER_TRIES) {
                    putOff.set(key, tries);
                    return yield* Effect.fail(
                      new Error("the machine's version is kept before it is replaced"),
                    );
                  }
                  putOff.delete(key);
                  if (loser.staged === undefined) yield* said(workspaceId, "failing", true);
                  waiting.set(write.path, {
                    path: write.path,
                    bodies: [
                      current,
                      ...(loser.staged === undefined
                        ? []
                        : [{ sha256: write.ifMatch, from: { take: loser.staged } }]),
                    ],
                    rows: [
                      winner,
                      {
                        sha256: write.ifMatch,
                        size: loser.size,
                        hostId,
                        thread: remote,
                        conflict: true,
                        loser: true,
                      },
                      {
                        sha256: undefined,
                        size: 0,
                        thread: local,
                        conflict: true,
                        winnerAgain: true,
                      },
                    ],
                  });
                }
              }
              const job = waiting.get(write.path);
              const done = yield* host.write(write).pipe(
                Effect.onError(() =>
                  Effect.suspend(() => {
                    waiting.delete(write.path);
                    return job === undefined ? Effect.void : submitted(job);
                  }),
                ),
              );
              if (!lastPart(write) || job === undefined) return done;
              waiting.delete(write.path);
              if (done.placed) yield* submitted(job);
              else yield* behind(discard(job));
              return done;
            }),
        };

        const ended = Effect.suspend(() => {
          const left = [...waiting.values()];
          waiting.clear();
          return Effect.forEach(left, submitted, { discard: true });
        });

        const counted = Effect.gen(function* () {
          if (!counting || before === undefined || enough()) return undefined;
          const after = yield* last(workspaceId);
          if (after === undefined) return undefined;
          return { before, after, mine };
        });

        return { server: serverSide, host: hostSide, planned, counted, ended };
      });

    const offer = (
      workspaceId: WorkspaceId,
      task: (tree: SharedTree) => Effect.Effect<void>,
      giveUp: () => void,
    ) => {
      const queue = queues.get(workspaceId);
      return (
        queue !== undefined &&
        Queue.offerUnsafe(queue, { task, path: "", rows: [], bodies: [], finish: giveUp })
      );
    };
    const act = storeActs({
      offer,
      inStep: (workspaceId, tree) =>
        Effect.gen(function* () {
          const state = yield* stateOf(workspaceId);
          asLogged(state.latest, yield* log.latest(workspaceId));
          return {
            listed: listed.get(workspaceId) ?? { complete: false },
            tree,
            log,
            latest: state.latest,
            hasBody: (sha256: string) => keptAlready(workspaceId, sha256),
          };
        }),
    });
    const change = storeActs<SharedStoreChanging>({
      offer,
      inStep: (workspaceId, tree) =>
        Effect.gen(function* () {
          const state = yield* stateOf(workspaceId);
          asLogged(state.latest, yield* log.latest(workspaceId));
          if (!(yield* pass(workspaceId, tree)) || !listedNow.has(workspaceId)) return undefined;
          return {
            listed: listed.get(workspaceId) ?? { complete: false },
            tree,
            log,
            latest: state.latest,
            hasBody: (sha256: string) => keptAlready(workspaceId, sha256),
            writes: storeWrites({
              workspaceId,
              tree,
              latest: state.latest,
              log,
              bodies,
              sweep,
              hold: (sha256s) => {
                const held = heldByCall.get(workspaceId) ?? [];
                held.push(holding(workspaceId, sha256s));
                heldByCall.set(workspaceId, held);
              },
              durably: (effect) => durableCommit(options.sql, effect),
            }),
          };
        }),
      after: (workspaceId) => {
        for (const release of heldByCall.get(workspaceId) ?? []) release();
        heldByCall.delete(workspaceId);
      },
    });

    const intended: SharedStore["intended"] = (workspaceId) =>
      within(INTENDED_WAIT, log.tombstones(workspaceId));

    return {
      intended,
      watch,
      claimReplaced,
      forRound,
      last,
      act,
      change,
    } satisfies SharedStore;
  });
