import {
  embeddingOn,
  type HostId,
  hostOf,
  HostUnavailable,
  InvalidState,
  LOCAL_HOST_ID,
  type Thread,
  type ThreadId,
  ThreadNotFound,
} from "@gram/contracts";
import { HostFailed, hostServes } from "@gram/contracts/host";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { ThreadStore } from "../persistence/thread-store.ts";
import { cloneUrlOf } from "./repos.ts";
import { HOST_RESTORE_MS, STOP_CANCEL_MS } from "./budgets.ts";
import type { JobReport } from "./machine-jobs.ts";
import {
  cutHostText,
  FOLDER_THERE,
  KEPT_WORK_GONE_REASON,
  keptWorkGone,
  NOTHING_KEPT,
} from "./stop.ts";
import { repoOf } from "./machine-restore.ts";
import { blockedInLog } from "./resume-log.ts";
import { sessionOpened } from "./session-opened.ts";
import {
  checkoutsOf,
  howKept,
  type KeptBefore,
  type KeptWork,
  keptOf,
  OID,
  placedOn,
  prepareStop,
  remember,
  type StopResumeDeps,
} from "./stop-prepare.ts";

export {
  type KeptBefore,
  type KeptWork,
  keptOf,
  prepareStop,
  STOP_FOLDERS_MAX,
  type StopPrepared,
  type StopResumeDeps,
} from "./stop-prepare.ts";

/**
 * What runs when a machine's host says it is about to be taken away (`host.stop.going`, a
 * provisioned host sent SIGTERM): the machine is readied to stop as whoever runs it would ask,
 * forced, so each thread's work is kept and remembered before the host's process ends, and the
 * machine is owed a resume when a host dials in as it again. Within `withinMs`, past which the
 * host goes regardless. Nothing while the hosted features are off.
 */
export const readyOnGoing =
  (deps: StopResumeDeps & { readonly settings: Pick<ThreadStore["Service"], "getSettings"> }) =>
  (id: HostId, withinMs: number): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (!embeddingOn(yield* deps.settings.getSettings))
        return yield* Effect.logInfo("a machine about to go wasn't readied to stop").pipe(
          Effect.annotateLogs({ hostId: id, reason: "the hosted features are off" }),
        );
      const prepared = yield* prepareStop(deps, id, { force: true, keepCards: true }).pipe(
        Effect.timeoutOrElse({
          duration: withinMs,
          orElse: () =>
            Effect.fail(new HostFailed({ message: "The machine went before its stop was ready." })),
        }),
      );
      const how = howKept(deps, id, prepared.kept);
      yield* (how.missed > 0 ? Effect.logWarning : Effect.logInfo)(
        "a machine about to go was readied to stop",
      ).pipe(
        Effect.annotateLogs({
          hostId: id,
          ...how,
          ...(prepared.note === undefined ? {} : { note: prepared.note }),
        }),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("a machine about to go wasn't readied to stop").pipe(
          Effect.annotateLogs({ hostId: id, reason: Cause.pretty(cause).slice(0, 1024) }),
        ),
      ),
    );

/**
 * Keeps one thread's work in progress on the machine off it now, while it works on
 * (`host.stop.keep`): the thread's folders there that Gram made from a clone, each under its own
 * hidden ref at the remote. Remembered as a stop's is, so a resume on another disk is held to it;
 * after a restart the remote's ref is taken as it is. A host built before it keeps nothing.
 */
export const keepThreadWork = (
  deps: Pick<StopResumeDeps, "hosts">,
  id: HostId,
  thread: Thread,
  options: { readonly remote?: string | undefined } = {},
): Effect.Effect<ReadonlyArray<KeptWork>, HostFailed | HostUnavailable> =>
  Effect.gen(function* () {
    const connection = yield* deps.hosts.connection(id);
    const keep = connection.stop.keep;
    if (keep === undefined) return [];
    if (deps.hosts.stops.blocked(id, thread.id) !== undefined) return [];
    const asked = [
      ...new Set(
        checkoutsOf(thread)
          .filter((checkout) => hostOf(checkout) === id)
          .map((checkout) => checkout.path),
      ),
    ]
      .filter((cwd) => madeFrom(thread, id, cwd) !== undefined)
      .map((cwd) => ({ threadId: thread.id, cwd }));
    if (asked.length === 0) return [];
    const said = yield* keep({
      checkouts: asked,
      ...(options.remote === undefined ? {} : { remote: options.remote }),
    });
    const kept = keptOf(asked, said, options.remote);
    remember(deps, id, kept, said, yield* Clock.currentTimeMillis);
    return kept;
  });

/** Takes a stop back: the machine takes work again and no longer counts as stopped. */
export const cancelStop = (
  deps: Pick<StopResumeDeps, "hosts">,
  id: HostId,
): Effect.Effect<void, HostFailed | HostUnavailable> =>
  Effect.gen(function* () {
    const connection = yield* deps.hosts.connection(id);
    deps.hosts.stops.cancel(id);
    yield* connection.stop.cancel.pipe(
      Effect.timeoutOrElse({
        duration: STOP_CANCEL_MS,
        orElse: () => Effect.fail(new HostFailed({ message: "The machine didn't answer." })),
      }),
    );
  });

export interface HostResumed {
  /** The threads whose sessions were opened on the machine again. */
  readonly reopened: ReadonlyArray<ThreadId>;
  /** Those left to open with their next message, and why. */
  readonly left: ReadonlyArray<{ readonly threadId: ThreadId; readonly reason: string }>;
  /**
   * Threads with a folder there whose folder the machine doesn't have: its disk isn't the one, and
   * the folder wasn't made again, with why when the machine was asked to.
   */
  readonly missing: ReadonlyArray<{
    readonly threadId: ThreadId;
    readonly cwd: string;
    readonly note?: string;
  }>;
  /**
   * Folders the machine was asked to put back and didn't: it refused, failed or didn't answer, or
   * couldn't say whether the folder is there. Such a folder may be there without the thread's work
   * (a plain clone), so it isn't taken for back.
   */
  readonly refused: ReadonlyArray<{
    readonly threadId: ThreadId;
    readonly cwd: string;
    readonly note: string;
  }>;
  /** Folders that weren't on its disk and were made again from what a stop kept of them. */
  readonly restored: ReadonlyArray<{
    readonly threadId: ThreadId;
    readonly cwd: string;
    readonly commit?: string;
    /** Whether files that weren't committed came back with the branch. */
    readonly uncommitted?: boolean;
    /** Made from the thread's hidden ref, or from its branch at the remote when none was kept. */
    readonly source?: "ref" | "branch";
    readonly note?: string;
  }>;
  /**
   * Folders taken as back for being there, a readable repository, with nothing kept to hold them
   * to: one the user picked, and maybe put back by hand. Not checked against any work.
   */
  readonly unverified?: ReadonlyArray<{ readonly threadId: ThreadId; readonly cwd: string }>;
}

const RESTORE_WITHIN = HOST_RESTORE_MS;
const PRESENCE_TRIES = 3;
const PRESENCE_RETRY = "1 second";

const madeFrom = (thread: Thread, id: HostId, cwd: string) => {
  for (const checkout of checkoutsOf(thread)) {
    if (hostOf(checkout) !== id || checkout.path !== cwd) continue;
    const url =
      checkout.cloneIdentity === undefined ? undefined : cloneUrlOf(checkout.cloneIdentity);
    if (url !== undefined) return { url, branch: checkout.branch, clone: repoOf(checkout) };
  }
  return undefined;
};

const SHARED_FROM_BRANCH =
  "Its folder is shared with another thread that wasn't named in fromBranch, whose saved work taking the branch would drop too: name every thread in that folder, or none.";

const FOLDER_UNREAD =
  "Git on the machine couldn't read its folder, so it wasn't checked; the next resume asks again.";

const namedIn = (fromBranch: ReadonlyArray<ThreadId> | undefined, threadId: ThreadId) =>
  fromBranch?.includes(threadId) === true;

type FolderOutcome =
  | { readonly kind: "there"; readonly unverified?: true }
  | ({ readonly kind: "restored" } & HostResumed["restored"][number])
  | { readonly kind: "missing"; readonly note?: string; readonly keptGone?: true }
  | { readonly kind: "refused"; readonly note: string; readonly keptGone?: true };

const blockReason = (outcome: FolderOutcome) =>
  (outcome.kind === "missing" || outcome.kind === "refused") && outcome.keptGone === true
    ? KEPT_WORK_GONE_REASON
    : outcome.kind === "refused" || (outcome.kind === "missing" && outcome.note !== undefined)
      ? `Its folder wasn't put back on the machine: ${outcome.note}`
      : "Its folder isn't on the machine, and Gram can't put it back there.";

const counted = (entries: ReadonlyArray<{ readonly note?: string | undefined }>) =>
  Object.fromEntries(
    [...Map.groupBy(entries, (entry) => entry.note ?? "not made from a clone here")].map(
      ([why, each]) => [why, each.length],
    ),
  );

/**
 * A person took the thread's branch without the work its last stop kept, which is gone from the
 * remote: each joined machine whose resume holds the thread off for that (`KEPT_WORK_GONE_REASON`)
 * is resumed with it in `fromBranch`. Fails with why when no machine holds it off so, a resume
 * fails, or the thread is still held off after one.
 */
export const restoreFromBranch = (
  deps: StopResumeDeps,
  threadId: ThreadId,
): Effect.Effect<void, InvalidState | ThreadNotFound> =>
  Effect.gen(function* () {
    const thread = (yield* deps.store.listThreads).find((each) => each.id === threadId);
    if (thread === undefined) return yield* new ThreadNotFound({ threadId });
    const stops = deps.hosts.stops;
    const machines = [...new Set(checkoutsOf(thread).map(hostOf))].filter(
      (id) => id !== LOCAL_HOST_ID && stops.blocked(id, threadId) === KEPT_WORK_GONE_REASON,
    );
    if (machines.length === 0)
      return yield* new InvalidState({
        threadId,
        message: "This thread isn't held off its machine for saved work that is gone.",
      });
    for (const id of machines) {
      yield* resumeHost(deps, id, { fromBranch: [threadId] }).pipe(
        Effect.mapError((error) => new InvalidState({ threadId, message: error.message })),
      );
      const still = stops.blocked(id, threadId);
      if (still !== undefined) return yield* new InvalidState({ threadId, message: still });
    }
  });

const LOOK_CONCURRENCY = 4;

type Folder = { readonly thread: Thread; readonly cwd: string };

const awaitedLastElseFirst = (
  left: ReadonlyArray<ReadonlyArray<Folder>>,
  awaited: ReadonlySet<ThreadId>,
): number => {
  const order = [...awaited];
  const ranks = left.map((sharing) =>
    Math.max(...sharing.map(({ thread }) => order.indexOf(thread.id))),
  );
  return ranks.indexOf(Math.max(...ranks));
};

/**
 * Resumes the machine's threads on the host that dialled in as it: checks each thread's folders
 * are on its disk, and opens again the sessions the stop put to rest, each on its own
 * conversation. A turn a forced stop cut off needs nothing from here: it goes on by itself once
 * the host is back (`machine-restart.ts`). On another disk it doesn't, since its session is lost
 * there: once its folders are back it is carried on here (`StopResumeDeps.carryOn`), when the stop
 * saved all of its work. Fails while the machine is away.
 *
 * Whether each folder is there is asked once, before anything is put back: a folder another
 * folder's restore makes meanwhile (the machine's clone, for a worktree of it) is still put back
 * from what was kept of it. A folder the machine can't say of, or one a resume before couldn't put
 * back, is the host's to decide (`host.stop.restore`). A thread whose folder is missing or refused
 * isn't back: its session doesn't open on the machine (`StopMarks.block`), and says why. A folder
 * several threads share comes back with the work of the one active last.
 *
 * One folder is put back at a time, as the host restores one at a time (`stop.ts`'s lock). Asked
 * more at once, a folder's `RESTORE_WITHIN` would run while it waits its turn there, and a slow
 * folder ahead of it would make it read as not answering while the host went on with it. Which
 * goes next is chosen as each is done: one whose thread a session waits for, the thread asked for
 * last first, so a thread somebody opens meanwhile goes next.
 *
 * A folder the remote truthfully had nothing of isn't asked for again (`StopMarks.foundNothing`),
 * and its thread stays held off as before, unless the call says `lookAgain` or names what to take
 * (`kept`, `fromBranch`). It is where its repository has no clone on the disk yet: the host makes
 * one as it looks, which a person who has the folder made again needs.
 *
 * A folder made again is held to what the stop said it kept of it: `options.kept` (a stop's
 * answer, given back by whoever asks) before what this Gram remembers of its own stops. With
 * neither, as after this Gram restarted, the remote's ref is taken as it is.
 */
export const resumeHost = (
  deps: StopResumeDeps,
  id: HostId,
  options: {
    readonly remote?: string | undefined;
    readonly kept?: ReadonlyArray<KeptBefore> | undefined;
    /** Told of each folder as it goes: a resume job's progress. */
    readonly follow?: JobReport | undefined;
    /**
     * Threads a person said to make from their branch when the work their stop kept is gone from
     * the remote (`keptWorkGone`): without that work, rather than not at all.
     */
    readonly fromBranch?: ReadonlyArray<ThreadId> | undefined;
    /** A person asks: the remote is asked again for folders it had nothing of before. */
    readonly lookAgain?: boolean | undefined;
  } = {},
): Effect.Effect<HostResumed, HostUnavailable> =>
  Effect.suspend(() => {
    const stops = deps.hosts.stops;
    const generation = stops.resumeStarted(id);
    return Effect.gen(function* () {
      const startedAt = yield* Clock.currentTimeMillis;
      const connection = yield* deps.hosts.connection(id);
      const lost = (): boolean => (connection.gone as (() => boolean) | undefined)?.() === true;
      const placed = placedOn(yield* deps.store.listThreads, id);
      const missing: Array<HostResumed["missing"][number]> = [];
      const refused: Array<HostResumed["refused"][number]> = [];
      const restored: Array<HostResumed["restored"][number]> = [];
      const unverified: Array<NonNullable<HostResumed["unverified"]>[number]> = [];
      const restore = connection.stop.restore;
      const folders = placed.flatMap(({ thread, cwds }) => cwds.map((cwd) => ({ thread, cwd })));
      const presence = connection.git.presence ?? ((cwd: string) => connection.git.present(cwd));
      const look = (cwd: string) =>
        Effect.gen(function* () {
          for (let tries = 0; tries < PRESENCE_TRIES; tries++) {
            if (tries > 0) yield* Effect.sleep(PRESENCE_RETRY);
            const there = yield* presence(cwd);
            if (there !== undefined) return there;
          }
          return undefined;
        });
      const seen = new Map(
        yield* Effect.forEach(
          [...new Set(folders.map(({ cwd }) => cwd))],
          (cwd) => Effect.map(look(cwd), (there) => [cwd, there] as const),
          { concurrency: LOOK_CONCURRENCY },
        ),
      );
      const remakeable = (sharing: ReadonlyArray<(typeof folders)[number]>) =>
        restore !== undefined &&
        sharing.some(({ thread, cwd }) => madeFrom(thread, id, cwd) !== undefined);
      const otherDisk = stops.onOtherDisk(id);
      const local = (
        connection.git as {
          local?: (cwd: string) => Effect.Effect<{ readonly repo?: boolean }, unknown>;
        }
      ).local;
      const probe = (read: NonNullable<typeof local>, cwd: string) =>
        Effect.gen(function* () {
          for (let tries = 0; tries < PRESENCE_TRIES; tries++) {
            if (tries > 0) yield* Effect.sleep(PRESENCE_RETRY);
            const said = yield* read(cwd).pipe(
              Effect.map((state) => (state.repo === true ? "checkout" : "not")),
              Effect.orElseSucceed(() => undefined),
            );
            if (said !== undefined) return said;
          }
          return "unknown" as const;
        });
      const rechecked = new Map(
        local === undefined || !otherDisk
          ? []
          : yield* Effect.forEach(
              [...Map.groupBy(folders, ({ cwd }) => cwd)]
                .filter(
                  ([cwd, sharing]) =>
                    seen.get(cwd) === true &&
                    stops.isFolderConfirmed(id, cwd) &&
                    remakeable(sharing),
                )
                .map(([cwd]) => cwd),
              (cwd) => Effect.map(probe(local, cwd), (said) => [cwd, said] as const),
              { concurrency: LOOK_CONCURRENCY },
            ),
      );
      const unread = (cwd: string) => rechecked.get(cwd) === "unknown";
      const verifyThere = (cwd: string) =>
        otherDisk && (!stops.isFolderConfirmed(id, cwd) || rechecked.get(cwd) === "not");
      const owedBefore = new Set(
        [...new Set(folders.map(({ cwd }) => cwd))].filter((cwd) => stops.isFolderOwed(id, cwd)),
      );
      const owing = [...Map.groupBy(folders, ({ cwd }) => cwd)]
        .filter(
          ([cwd, sharing]) => remakeable(sharing) && (seen.get(cwd) !== true || verifyThere(cwd)),
        )
        .map(([cwd]) => cwd);
      const written = yield* Effect.try(() => {
        for (const cwd of owing) stops.folderOwed(id, cwd, generation);
      }).pipe(Effect.option);
      if (written._tag === "None")
        return yield* new HostUnavailable({
          hostId: id,
          message: "The machine's record couldn't be kept, so nothing was put back.",
        });
      const follow = options.follow;
      if (follow !== undefined)
        yield* follow.folders(folders.map(({ thread, cwd }) => ({ threadId: thread.id, cwd })));
      const checksPending =
        connection.hello !== undefined && hostServes(connection.hello, "wip-restore-pending");
      const holdsKept =
        connection.hello !== undefined && hostServes(connection.hello, "wip-restore-kept");
      const putBack = (
        { thread, cwd }: (typeof folders)[number],
        there: boolean | undefined,
        pending: boolean,
        fromBranch: boolean,
      ): Effect.Effect<FolderOutcome> =>
        Effect.gen(function* () {
          const made = madeFrom(thread, id, cwd);
          if (restore === undefined || made === undefined) {
            if (there === true) {
              const git = connection.git as {
                local?: (cwd: string) => Effect.Effect<{ readonly repo?: boolean }, unknown>;
              };
              const repo =
                git.local === undefined
                  ? true
                  : yield* git.local(cwd).pipe(
                      Effect.map((state) => state.repo === true),
                      Effect.orElseSucceed(() => undefined),
                    );
              if (repo === undefined)
                return {
                  kind: "refused",
                  note: "Its folder is there, but Git can't read it.",
                };
              if (repo || !verifyThere(cwd)) return { kind: "there", unverified: true };
              const files = (
                connection as {
                  files?: {
                    list: (
                      path: string,
                      options: { readonly showHidden: boolean; readonly limit: number },
                    ) => Effect.Effect<{ readonly entries: ReadonlyArray<unknown> }, unknown>;
                  };
                }
              ).files;
              const held =
                files !== undefined &&
                (yield* files.list(cwd, { showHidden: true, limit: 1 }).pipe(
                  Effect.map((listing) => listing.entries.length > 0),
                  Effect.orElseSucceed(() => false),
                ));
              return held
                ? { kind: "there", unverified: true }
                : {
                    kind: "refused",
                    note: "Its folder is there on a new disk, but empty: put its files back there.",
                  };
            }
            if (there === false) return { kind: "missing" };
            return {
              kind: "refused",
              note: "The machine couldn't say whether its folder is there.",
            };
          }
          const before =
            options.kept?.find((kept) => kept.threadId === thread.id && kept.cwd === cwd) ??
            stops.keptOf(id, thread.id, cwd);
          const commit =
            before?.commit !== undefined && OID.test(before.commit) ? before.commit : undefined;
          const branch = (commit === undefined ? undefined : before?.branch) ?? made.branch;
          const remote = options.remote ?? (commit === undefined ? undefined : before?.remote);
          const looked = { url: made.url, branch, remote };
          const mayHoldNothing = commit === undefined && there === false && !fromBranch;
          if (
            mayHoldNothing &&
            stops.knownNothing(id, thread.id, cwd, looked) &&
            (yield* presence(made.clone)) === true
          )
            return { kind: "missing", note: NOTHING_KEPT };
          const answer = yield* restore({
            threadId: thread.id,
            cwd,
            url: made.url,
            ...(branch === undefined ? {} : { branch }),
            ...(remote === undefined ? {} : { remote }),
            ...(commit === undefined ? {} : { commit }),
            ...(commit !== undefined && before?.caughtUp === true ? { caughtUp: true } : {}),
            ...(pending ? { pending: true } : {}),
            ...(fromBranch ? { fromBranch: true } : {}),
          }).pipe(
            Effect.map((said) => ({ said, failed: undefined })),
            Effect.timeoutOrElse({
              duration: RESTORE_WITHIN,
              orElse: () =>
                Effect.succeed({ said: undefined, failed: "The machine didn't answer." }),
            }),
            Effect.catch((error) => Effect.succeed({ said: undefined, failed: error.message })),
          );
          if (!answer.said) return { kind: "refused", note: cutHostText(answer.failed) };
          const said = answer.said;
          const note = said.note === undefined ? {} : { note: said.note };
          if (
            said.restored &&
            !holdsKept &&
            !fromBranch &&
            said.source === "branch" &&
            commit !== undefined &&
            said.commit !== commit
          )
            return { kind: "refused", note: keptWorkGone(thread.id, cwd), keptGone: true };
          if (said.restored)
            return {
              kind: "restored",
              threadId: thread.id,
              cwd,
              ...(said.commit !== undefined && OID.test(said.commit)
                ? { commit: said.commit }
                : {}),
              ...(said.uncommitted === undefined ? {} : { uncommitted: said.uncommitted }),
              ...(said.source === undefined ? {} : { source: said.source }),
              ...note,
            };
          if (said.there === true || said.note === FOLDER_THERE)
            return pending && !checksPending
              ? {
                  kind: "refused",
                  note: "A resume before set out to put this folder back, and this machine's host can't check it: update it, or remove the folder.",
                }
              : { kind: "there" };
          if (mayHoldNothing && said.note === NOTHING_KEPT && !lost())
            stops.foundNothing(id, thread.id, cwd, looked, generation);
          return {
            kind: "missing",
            ...note,
            ...(said.keptGone === true ? { keptGone: true } : {}),
          };
        });
      const toGo = new Map<ThreadId, number>();
      for (const { thread } of folders) toGo.set(thread.id, (toGo.get(thread.id) ?? 0) + 1);
      const notBack = new Map<ThreadId, string>();
      const done = (threadId: ThreadId, cwd: string, outcome: FolderOutcome) =>
        Effect.sync(() => {
          if (outcome.kind === "there" && outcome.unverified === true)
            unverified.push({ threadId, cwd });
          if (outcome.kind === "restored") {
            const { kind: _, ...entry } = outcome;
            restored.push(entry);
          } else if (outcome.kind === "missing")
            missing.push({
              threadId,
              cwd,
              ...(outcome.note === undefined ? {} : { note: outcome.note }),
            });
          else if (outcome.kind === "refused") refused.push({ threadId, cwd, note: outcome.note });
          if (
            (outcome.kind === "missing" || outcome.kind === "refused") &&
            !notBack.has(threadId) &&
            !lost()
          )
            notBack.set(threadId, blockReason(outcome));
          const more = (toGo.get(threadId) ?? 1) - 1;
          toGo.set(threadId, more);
          stops.progress(id, generation);
          if (more > 0 || lost()) return;
          const why = notBack.get(threadId);
          if (why === undefined) stops.threadBack(id, threadId, generation);
          else stops.block(id, threadId, why, generation);
        });
      let restoredMs = 0;
      let blockedMs = 0;
      const putBackShared = (sharing: ReadonlyArray<(typeof folders)[number]>) =>
        Effect.gen(function* () {
          const cwd = sharing[0]!.cwd;
          const from = yield* Clock.currentTimeMillis;
          if (options.lookAgain === true || seen.get(cwd) !== false) stops.askAgain(id, cwd);
          const again =
            remakeable(sharing) &&
            (owedBefore.has(cwd) || (verifyThere(cwd) && seen.get(cwd) === true));
          const ordered = [...sharing].toSorted(
            (a, b) =>
              Number(madeFrom(b.thread, id, b.cwd) !== undefined) -
                Number(madeFrom(a.thread, id, a.cwd) !== undefined) ||
              b.thread.lastActivityAt - a.thread.lastActivityAt,
          );
          const there = again && seen.get(cwd) === true ? undefined : seen.get(cwd);
          const takesBranch = sharing.every(({ thread }) => namedIn(options.fromBranch, thread.id));
          const outcomes: Array<FolderOutcome> = [];
          if (follow !== undefined)
            for (const folder of ordered) yield* follow.folder(folder.thread.id, cwd, "running");
          let back = false;
          for (const folder of ordered) {
            if (unread(cwd)) {
              outcomes.push({ kind: "refused", note: FOLDER_UNREAD });
              continue;
            }
            if (back || (there === true && remakeable(sharing))) {
              outcomes.push({ kind: "there" });
              continue;
            }
            if (!takesBranch && namedIn(options.fromBranch, folder.thread.id)) {
              outcomes.push({ kind: "refused", note: SHARED_FROM_BRANCH });
              continue;
            }
            const outcome = yield* putBack(folder, there, again, takesBranch);
            outcomes.push(outcome);
            back = outcome.kind === "there" || outcome.kind === "restored";
          }
          for (const [at, folder] of ordered.entries()) {
            const outcome = outcomes[at]!;
            const settled =
              back && (outcome.kind === "missing" || outcome.kind === "refused")
                ? ({ kind: "there" } as const)
                : outcome;
            yield* done(folder.thread.id, cwd, settled);
            if (follow !== undefined)
              yield* follow.folder(
                folder.thread.id,
                cwd,
                settled.kind,
                "note" in settled ? settled.note : undefined,
              );
          }
          if (!lost() && back)
            yield* Effect.try(() => stops.folderDone(id, cwd, generation)).pipe(Effect.ignore);
          const took = (yield* Clock.currentTimeMillis) - from;
          if (outcomes.some(({ kind }) => kind === "restored")) restoredMs += took;
          else if (!back && outcomes.some(({ kind }) => kind !== "there")) blockedMs += took;
        });
      const left = [...Map.groupBy(folders, ({ cwd }) => cwd).values()];
      while (left.length > 0)
        yield* putBackShared(left.splice(awaitedLastElseFirst(left, stops.awaited(id)), 1)[0]!);
      if (lost() || !stops.isCurrent(id, generation))
        return yield* new HostUnavailable({
          hostId: id,
          message: lost()
            ? "The machine's connection went while its threads were put back."
            : "The machine came back on another disk while its threads were put back.",
        });
      const live = new Set(placed.filter(({ session }) => session).map(({ thread }) => thread.id));
      const reopened: Array<ThreadId> = [];
      const unopened: Array<HostResumed["left"][number]> = [];
      const superseded = () =>
        lost() || !stops.isCurrent(id, generation)
          ? new HostUnavailable({
              hostId: id,
              message:
                "The machine went, or came back on another disk, while its threads reopened.",
            })
          : undefined;
      const opening: Array<ThreadId> = [];
      for (const threadId of stops.restedOf(id)) {
        const why = notBack.get(threadId);
        if (why !== undefined) {
          unopened.push({ threadId, reason: why });
          continue;
        }
        if (!live.has(threadId)) {
          yield* Effect.try(() => stops.restedDone(id, threadId, generation)).pipe(Effect.ignore);
          continue;
        }
        const started = yield* deps.runtimes.startSession(threadId).pipe(
          Effect.as(undefined),
          Effect.catch((error) =>
            Effect.succeed(error._tag === "InvalidState" ? error.message : "The thread is gone."),
          ),
        );
        const stop = superseded();
        if (stop !== undefined) return yield* stop;
        if (started === undefined) opening.push(threadId);
        else unopened.push({ threadId, reason: started });
      }
      const opened = yield* Effect.forEach(
        opening,
        (threadId) =>
          Effect.map(sessionOpened(deps.runtimes, threadId), (ok) => [threadId, ok] as const),
        { concurrency: "unbounded" },
      );
      const stop = superseded();
      if (stop !== undefined) return yield* stop;
      for (const [threadId, ok] of opened) {
        if (!ok) {
          unopened.push({ threadId, reason: "Its session didn't open." });
          continue;
        }
        reopened.push(threadId);
        yield* Effect.try(() => stops.restedDone(id, threadId, generation)).pipe(Effect.ignore);
      }
      const pending = stops.continuing(id);
      const cut = [...stops.cutOf(id), ...pending].filter(
        (each) => live.has(each) && !notBack.has(each),
      );
      const settled = yield* Effect.try(() => {
        for (const each of pending) {
          if (!live.has(each) || notBack.has(each)) stops.continued(id, each, generation);
        }
        stops.settle(id, generation, deps.carryOn ? cut : []);
      }).pipe(Effect.option);
      if (settled._tag === "None")
        return yield* new HostUnavailable({
          hostId: id,
          message:
            "The machine's threads are back, but its record couldn't be kept: resume it again.",
        });
      if (deps.carryOn && cut.length > 0)
        yield* deps.carryOn(cut, { stops, hostId: id, generation });
      yield* Effect.logInfo("a machine's threads were resumed").pipe(
        Effect.annotateLogs({
          hostId: id,
          reopened: reopened.length,
          missing: missing.length,
          refused: refused.length,
          restored: restored.length,
          blocked: notBack.size,
          tookMs: (yield* Clock.currentTimeMillis) - startedAt,
          restoredMs,
          blockedMs,
          ...(missing.length === 0 ? {} : { missingWhy: counted(missing) }),
          ...(refused.length === 0 ? {} : { refusedWhy: counted(refused) }),
          ...blockedInLog(id, stops, placed, notBack),
        }),
      );
      return {
        reopened,
        left: unopened,
        missing,
        refused,
        restored,
        ...(unverified.length === 0 ? {} : { unverified }),
      };
    }).pipe(Effect.onExit(() => Effect.sync(() => stops.resumed(id, generation, false))));
  });

export { type StopState, stopStatus, savedDiffOf } from "./stop-status.ts";
