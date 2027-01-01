import {
  fieldsOf,
  type HostId,
  type InvalidState,
  embeddingOn,
  LOCAL_HOST_ID,
  type Thread,
  type ThreadId,
  type ThreadProfileBinding,
} from "@gram/contracts";
import {
  decodeThreadProfile,
  type ProfileFile,
  type ProfileMoveRequest,
  profileBindingOf,
  profileFilesOf,
} from "@gram/contracts/server";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { KeyedLock } from "../git/keyed-lock.ts";
import { claimsUnowned, holderOf, keepsOwner, sameOwner } from "../host/ownership.ts";
import { HOST_THREADS_DIR } from "../host/thread-places.ts";
import type { WorkerHostsShape } from "../host/worker-host.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import { endedBeforeTheLoss, LOST_KEEP_MS, type LostContinuation } from "./continue-lost.ts";
import {
  makeRepositoriesAgain,
  movableRepositories,
  type MovedWork,
  type PutBack,
  withMovedCheckouts,
} from "./move-repositories.ts";
import { NOT_PLACED_HERE, placesOn as sharedPlacesOn } from "./own-folder.ts";
import { NAME_A_MACHINE, PROFILES_OFF, refuse, SUPPLIED_ID } from "./refusals.ts";
import { asKeptBefore, startedFrom } from "./profile-match.ts";
import type { ProfileRepositories } from "./repositories.ts";
import { sameValue } from "./same-value.ts";

/** A thread moved, and whether this call moved it. */
export interface ProfileMoved {
  readonly thread: Thread;
  readonly moved: boolean;
}

/** What a move hears for a thread that isn't one started from a profile into a folder of its own. */
export const NOT_MOVABLE =
  "Only a thread started from a profile that works on a joined machine, in a folder of its own or in its profile's repositories, moves.";

/** What a move hears for a machine started for someone else than the thread's. */
export const NOT_THE_THREADS_OWNER =
  "That machine was started for someone else than the thread is for, so the thread can't move to it.";

/** What a move hears for a thread whose machine is no longer on record. */
export const OWNER_UNKNOWN =
  "The thread's machine is no longer on record, so who the thread is for can't be told. It doesn't move.";

/** What a move hears for a thread at work. */
export const THREAD_AT_WORK =
  "The thread is at work, or has something open on its machine, so it doesn't move now.";

/** What a move hears while the thread's machine is still there. */
export const MACHINE_STILL_THERE =
  "The thread's machine is online, so the thread stays on it. Move it once that machine is gone.";

/** How a thread is moved, as its `ProfileMoveRequest` says. */
export type MoveOptions = Pick<
  ProfileMoveRequest,
  "lost" | "continueTurn" | "keepFolder" | "replaceProfile" | "continueWith"
>;

/** What moving a thread is made of, beside the lock and the wait it shares with starting one. */
export interface ThreadMoverDeps {
  readonly store: Pick<ThreadStoreShape, "getSettings" | "getThread" | "listClosed"> &
    Partial<Pick<ThreadStoreShape, "lastTurn" | "updateThread">>;
  /** Without `relocate` nothing moves. */
  readonly runtimes: Partial<Pick<ThreadRuntimesShape, "relocate">>;
  /**
   * The joined machines' records, for whom each was started (`owner`, `onDemand`, where the
   * server records them): a thread moves only between machines started for the same person and
   * the same purpose, or between machines started for nobody. Absent: nothing moves.
   */
  readonly machines?: { readonly get: (id: HostId) => object | undefined } | undefined;
  readonly repositories?: ProfileRepositories | undefined;
  readonly hosts?: Pick<WorkerHostsShape, "headless" | "get"> | undefined;
  /** Carries on the turn a machine gone for good took with it; absent, such a turn only ends. */
  readonly lostTurn?: LostContinuation | undefined;
  /**
   * Puts a thread's checkout back on a joined machine from its saved work; absent, a thread that
   * works in repositories doesn't move.
   */
  readonly putBack?: PutBack | undefined;
  /** Held while a thread is started, placed or moved. */
  readonly starting: KeyedLock<ThreadId>;
  /** Names the machine of a thread that waits for one. */
  readonly placeAwaited: (
    thread: Thread,
    to: HostId,
    value: unknown,
  ) => Effect.Effect<ProfileMoved, InvalidState>;
}

/** Completes the move recorded with the checkout, under the thread's placement lock. */
export const finishMove = (
  store: ThreadMoverDeps["store"],
  lostTurn: LostContinuation,
  thread: Thread,
  resume = true,
) =>
  Effect.gen(function* () {
    const pending = thread.moveContinuation;
    if (!pending || !store.updateThread || !store.lastTurn) return thread;
    if (
      resume &&
      thread.checkout.hostId === pending.hostId &&
      (yield* Clock.currentTimeMillis) - pending.at < LOST_KEEP_MS &&
      (yield* store.lastTurn(thread.id))?.id === pending.turnId
    ) {
      const sent = yield* lostTurn.send(
        thread.id,
        pending.saved ? "saved" : undefined,
        pending.words,
        pending,
      );
      if (sent === false) return thread;
    }
    return yield* store
      .updateThread(thread.id, (current) => {
        const { moveContinuation, ...rest } = current;
        return moveContinuation?.turnId === pending.turnId &&
          moveContinuation.hostId === pending.hostId
          ? rest
          : current;
      })
      .pipe(Effect.orElseSucceed(() => thread));
  });

/** Moves a thread started from a profile to another joined machine. */
export const makeThreadMover = ({
  store,
  runtimes,
  repositories,
  hosts,
  machines,
  lostTurn,
  putBack,
  starting,
  placeAwaited,
}: ThreadMoverDeps) => {
  const placesOn = (hostId: HostId) => sharedPlacesOn(hosts, hostId);

  const moveOne = (
    threadId: ThreadId,
    to: HostId,
    value?: unknown,
    options: MoveOptions = {},
  ): Effect.Effect<ProfileMoved, InvalidState> =>
    Effect.gen(function* () {
      if (!embeddingOn(yield* store.getSettings)) return yield* refuse(PROFILES_OFF);
      if (!SUPPLIED_ID.test(threadId)) return yield* refuse("Not a thread id.");
      if (to === LOCAL_HOST_ID) return yield* refuse(NAME_A_MACHINE);
      return yield* starting.withLock(
        threadId,
        Effect.gen(function* () {
          const found = yield* store.getThread(threadId).pipe(Effect.option);
          if (Option.isNone(found)) {
            const closed = (yield* store.listClosed).some((c) => c.thread.id === threadId);
            return yield* refuse(closed ? "The thread with that id was closed." : NOT_MOVABLE);
          }
          const thread = found.value;
          const { checkout } = thread;
          const from = checkout.hostId;
          const own = ownFolder(checkout, threadId);
          if (thread.profile === undefined || from === undefined) return yield* refuse(NOT_MOVABLE);
          if (!own && checkout.kind !== "worktree") return yield* refuse(NOT_MOVABLE);
          if (own && thread.awaitingMachine !== undefined)
            return yield* placeAwaited(thread, to, value);
          if (from === to) {
            const next =
              options.lost && lostTurn
                ? yield* finishMove(store, lostTurn, thread, options.continueTurn !== false)
                : thread;
            return { thread: next, moved: false };
          }
          if (
            own &&
            (thread.currentCheckout !== undefined ||
              (thread.extraCheckouts ?? []).length > 0 ||
              (thread.additionalDirectories ?? []).length > 0)
          )
            return yield* refuse(NOT_MOVABLE);
          const { relocate } = runtimes;
          if (hosts === undefined || machines === undefined || relocate === undefined)
            return yield* refuse(NOT_PLACED_HERE);
          const away = Effect.suspend(() => hosts.get(from)).pipe(
            Effect.as(false),
            Effect.orElseSucceed(() => true),
          );
          if (!(yield* away)) return yield* refuse(MACHINE_STILL_THERE);
          const source = machines.get(from);
          if (source === undefined) return yield* refuse(OWNER_UNKNOWN);
          const target = machines.get(to);
          const ownerOf = (id: HostId) =>
            id === from
              ? holderOfRecord(from, source)
              : id === to && target !== undefined
                ? holderOfRecord(to, target)
                : undefined;
          const keeps =
            claimsUnowned(ownerOf, from, to) ||
            (keepsOwner(ownerOf, thread, { hostId: to }) &&
              sameOwner(ownerOf, checkout, { hostId: to }));
          if (
            target === undefined ||
            !keeps ||
            !sameKind(stringField(source, "onDemand"), stringField(target, "onDemand"))
          )
            return yield* refuse(NOT_THE_THREADS_OWNER);
          let files: ReadonlyArray<ProfileFile> = [];
          let binding = thread.profile;
          let moving: ReturnType<typeof movableRepositories>;
          if (value !== undefined) {
            const decoded = decodeThreadProfile(value);
            if (!decoded.ok)
              return yield* refuse(`That profile can't be applied. ${decoded.problems.join(" ")}`);
            if (
              !startedFrom(thread.profile, decoded.profile) &&
              (options.replaceProfile !== true ||
                !givesCommandsBack(thread.profile, asKeptBefore(thread.profile, decoded.profile)))
            )
              return yield* refuse("That isn't the profile the thread was started from.");
            binding = profileBindingOf(decoded.profile);
            files = profileFilesOf(decoded.profile);
            const { workplace } = decoded.profile;
            if (workplace.kind === "repositories")
              moving = movableRepositories(thread, workplace.repositories);
          }
          if (!own && (moving === undefined || repositories === undefined || putBack === undefined))
            return yield* refuse(NOT_MOVABLE);
          const places = yield* placesOn(to);
          let takeBack: Effect.Effect<void> = Effect.void;
          let work: MovedWork | undefined;
          let rewrite: ((current: Thread) => Thread) | undefined;
          const inRepositories = Effect.gen(function* () {
            if (moving === undefined || repositories === undefined || putBack === undefined)
              return yield* refuse(NOT_MOVABLE);
            const again = yield* makeRepositoriesAgain(
              { repositories, putBack, places },
              thread,
              to,
              moving,
              files,
            );
            takeBack = again.discard;
            work = again.work;
            rewrite = (current) => withMovedCheckouts(current, again.checkouts);
            if (!(yield* away)) return yield* refuse(MACHINE_STILL_THERE);
            return again.checkouts[0];
          });
          const inItsFolder = Effect.gen(function* () {
            const keep = options.keepFolder === true;
            if (!keep) yield* places.remove(threadId);
            const { path } = yield* places.make(threadId, files, { keep });
            if (!keep) takeBack = places.remove(threadId);
            if (path !== checkout.path)
              return yield* refuse(
                "That machine keeps thread folders at another path, so the thread can't move to it.",
              );
            if (!(yield* away)) return yield* refuse(MACHINE_STILL_THERE);
            return { ...checkout, hostId: to };
          });
          const cut =
            options.lost && lostTurn && store.lastTurn && store.updateThread
              ? yield* store.lastTurn(threadId)
              : undefined;
          const prior = thread.moveContinuation;
          const at = yield* Clock.currentTimeMillis;
          const owed =
            prior &&
            prior.hostId === from &&
            prior.turnId === cut?.id &&
            at - prior.at < LOST_KEEP_MS
              ? prior
              : undefined;
          const carryOn =
            options.lost === true &&
            lostTurn !== undefined &&
            (owed !== undefined || (yield* lostTurn.owed(thread))) &&
            options.continueTurn !== false;
          const moved = yield* relocate(threadId, {
            from: checkout,
            prepare: own ? inItsFolder : inRepositories,
            rewrite: (current) => {
              const { moveContinuation: _, ...placed } = rewrite?.(current) ?? current;
              const next = { ...placed, profile: binding };
              if (!carryOn || !cut) return next;
              return {
                ...next,
                moveContinuation: {
                  hostId: to,
                  turnId: cut.id,
                  at: owed?.at ?? at,
                  saved: work === "saved",
                  ...(cut.endedAt === undefined || !endedBeforeTheLoss(cut.reason)
                    ? {}
                    : { background: true }),
                  ...(options.continueWith === undefined ? {} : { words: options.continueWith }),
                },
              };
            },
            ...(options.lost === true ? { endWork: true } : {}),
          }).pipe(
            Effect.tapError(() => takeBack),
            Effect.mapError((error) =>
              error._tag === "ThreadNotFound"
                ? refuse(NOT_MOVABLE)
                : error.message === "the thread is at work"
                  ? refuse(THREAD_AT_WORK)
                  : error,
            ),
          );
          yield* Effect.logInfo("a thread was moved to another machine").pipe(
            Effect.annotateLogs({ threadId, from, to }),
          );
          if (!carryOn) return { thread: moved, moved: true };
          if (!cut) yield* lostTurn.send(threadId, work, options.continueWith);
          return { thread: yield* finishMove(store, lostTurn, moved), moved: true };
        }),
      );
    });

  return moveOne;
};

const givesCommandsBack = (from: ThreadProfileBinding, to: ThreadProfileBinding): boolean => {
  const { charter: _was, commands: _held, ...kept } = from;
  const { charter: _is, commands, ...given } = to;
  return commands === undefined && sameValue(kept, given);
};

const ownFolder = (checkout: Thread["checkout"], threadId: ThreadId): boolean => {
  if (checkout.kind !== "main" || checkout.hostId === undefined) return false;
  const parts = checkout.path.split(/[\\/]/);
  return parts.at(-1) === threadId && parts.at(-2) === HOST_THREADS_DIR;
};

const sameKind = (from: string | undefined, to: string | undefined): boolean =>
  from === to || (from === undefined && to === "thread");

/** Whom a joined machine's record says it was started for. */
export const holderOfRecord = (id: HostId, record: object): string | undefined =>
  holderOf({
    id,
    owner: stringField(record, "owner"),
    onDemand: stringField(record, "onDemand"),
    via: stringField(record, "via"),
  });

/** The person a machine was started for, where its record names one. */
export const personOfRecord = (record: object): string | undefined =>
  stringField(record, "owner") === undefined ? undefined : stringField(record, "person");

const stringField = (record: object, field: string): string | undefined => {
  const value = fieldsOf(record).get(field);
  return typeof value === "string" ? value : undefined;
};
