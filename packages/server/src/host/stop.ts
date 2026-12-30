import { SAVED_DIFF_BYTES, type SavedDiff, type ThreadId } from "@gram/contracts";
import {
  type HostBusy,
  HostFailed,
  type HostStopCheckout,
  type HostStopKept,
  type HostStopPrepared,
  type HostStopRestored,
} from "@gram/contracts/host";
import {
  asideBranchOf,
  type CheckpointError,
  dropWip,
  fetchBranchTip,
  fetchKeptCommit,
  fetchWip,
  git,
  hasWip,
  holdsKept,
  isInside,
  isPushRemote,
  isWipRefOf,
  noteNotPutBack,
  Proc,
  type ProcShape,
  pushWip,
  restoreWip,
  restoreWipWorktree,
  samePath,
  setAsideFor,
  tryRealPathSync,
  snapshotWip,
  tryRepoRoots,
  WIP_LEASE_REFUSED,
  wipBehind,
  wipCaughtUp,
  wipChanges,
  type WipKept,
  wipRef,
} from "@gram/git";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { Admission } from "./admission.ts";
import { HOST_DROP_MS, HOST_RESTORE_MS, HOST_STEP_MARGIN_MS, HOST_STOP_MS } from "./budgets.ts";
import { redactUrlCredentials } from "./remote-url.ts";
import { toDiffFile } from "../git/mapping.ts";

const SAVED_FILES_MAX = 5000;
const NO_UNTRACKED: ReadonlySet<string> = new Set();

/** A diff's note when it leaves whole files out. */
export const moreFilesNote = (more: number) =>
  `${more} more changed ${more === 1 ? "file isn't" : "files aren't"} listed.`;

const savedOf = (
  top: string,
  snapshot: { readonly commit: string; readonly uncommitted: boolean },
): Effect.Effect<SavedDiff | undefined, never, Proc> =>
  wipChanges(top, snapshot, SAVED_DIFF_BYTES).pipe(
    Effect.map((changes): SavedDiff => {
      const more = changes.files.length - SAVED_FILES_MAX;
      const note = more > 0 ? moreFilesNote(more) : changes.note;
      return {
        ...(changes.base === undefined ? {} : { base: changes.base.slice(0, 1024) }),
        files: changes.files
          .slice(0, SAVED_FILES_MAX)
          .map((file) => toDiffFile(file, NO_UNTRACKED)),
        uncommitted: snapshot.uncommitted,
        ...(note === undefined ? {} : { note: note.slice(0, 1024) }),
      };
    }),
    Effect.orElseSucceed(() => undefined),
    Effect.catchDefect(() => Effect.succeed(undefined)),
  );

/** Why new work is refused while the host is readied to stop. */
export const STOPPING = "This machine is about to stop. Try again once it is back.";

/**
 * A restore's note for a folder that is there already and is left as it is. A resume reads it from a
 * host built before `HostStopRestored.there`.
 */
export const FOLDER_THERE = "Its folder is there already.";

/**
 * A restore's note for a folder whose kept work is gone from the remote, its branch there without
 * it: nothing is put back, and the note names the two ways out a person has.
 */
export const keptWorkGone = (threadId: string, cwd?: string): string =>
  `The work its last stop kept is gone from the remote, and its branch there doesn't hold it. Push ${wipRef(threadId, cwd)} back to the remote and Gram puts it back at the next resume, or resume the machine with this thread in fromBranch to make the folder from its branch without that work.`;

/** Why a folder isn't put back of which the remote has no saved work, no branch and no commit. */
export const NOTHING_KEPT = "Nothing was kept of it at the remote.";

/**
 * Why a thread whose kept work is gone (`keptWorkGone`) doesn't open on its machine, in this Gram's
 * words whatever the host's: what its error says (`ThreadError.code` `kept-work-gone`), with the two
 * ways out a person has. Within `THREAD_ERROR_TEXT_MAX`.
 */
export const KEPT_WORK_GONE_REASON =
  "Its saved work is gone from the remote and its branch doesn't hold it, so its folder wasn't put back. Push its saved ref back and the next resume brings it, or open it from the branch without that work.";

/** `text` a host gave cut to `max` characters, marked as cut: its own words, held to a size. */
export const cutHostText = (text: string, max = 1024): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/** How long a host readied to stop refuses new work when no stop and no cancel follows. */
export const STOP_HOLD_MS = 10 * 60_000;

const KEEP_CONCURRENCY = 4;

export interface StopRequest {
  readonly checkouts: ReadonlyArray<HostStopCheckout>;
  readonly force?: boolean | undefined;
  readonly remote?: string | undefined;
}

export interface RestoreRequest {
  readonly threadId: ThreadId;
  readonly cwd: string;
  readonly url: string;
  readonly branch?: string | undefined;
  readonly remote?: string | undefined;
  /** The commit the stop said it kept: the ref must name it, or nothing is put back. */
  readonly commit?: string | undefined;
  /** The stop kept no ref, the branch at the remote holding everything: made from the branch. */
  readonly caughtUp?: boolean | undefined;
  /** Another machine's ref of the thread, read in place of this host's own (`isWipRefOf`). */
  readonly ref?: string | undefined;
  /** A resume before set out to put it back and didn't finish: one there is checked first. */
  readonly pending?: boolean | undefined;
  /** A person took the branch without the kept `commit`, gone from the remote (`keptWorkGone`). */
  readonly fromBranch?: boolean | undefined;
}

export interface KeepRequest {
  readonly checkouts: ReadonlyArray<HostStopCheckout>;
  readonly remote?: string | undefined;
}

export interface DropRequest {
  readonly threadId: ThreadId;
  readonly cwd: string;
  readonly remote?: string | undefined;
}

/** A host's readiness to stop, as it serves `host.stop.*`. */
export interface HostStop {
  readonly prepare: (request: StopRequest) => Effect.Effect<HostStopPrepared, HostFailed>;
  readonly cancel: Effect.Effect<void>;
  /** Keeps the folders' work in progress now, while the host works on (`host.stop.keep`). */
  readonly keep: (request: KeepRequest) => Effect.Effect<HostStopKept[], HostFailed>;
  /** Makes a thread's folder again from what a stop kept of it; absent where nothing clones. */
  readonly restore?: (request: RestoreRequest) => Effect.Effect<HostStopRestored, HostFailed>;
  /** Deletes the kept work of a thread gone for good, when the repository at its folder has any. */
  readonly drop: (request: DropRequest) => Effect.Effect<{ readonly dropped: boolean }, HostFailed>;
  /** Whether new work is refused now because the host was readied to stop. */
  readonly stopping: () => boolean;
  /**
   * Says once, when `goAway` is called, that the host is about to be taken away
   * (`host.stop.going`). Each listener counts while it listens: `goAway` waits for them.
   */
  readonly going: Stream.Stream<HostGoing>;
  /**
   * The host is about to be taken away: says so to every listener of `going`, and waits until none
   * listens any more (each readied it to stop and let go, or its connection closed) or `withinMs`
   * pass. Answers at once when none listens.
   */
  readonly goAway: (withinMs: number) => Effect.Effect<GoneAway>;
}

/** What `host.stop.going` says: how long the host waits for its listeners. */
export interface HostGoing {
  readonly withinMs: number;
}

/**
 * How a `goAway` ended: `stopped` when its listeners let go after a stop was readied, `unheard`
 * when none listened or they let go with no stop, `late` when `withinMs` ran out first.
 */
export type GoneAway = "stopped" | "unheard" | "late";

export interface StopDeps {
  readonly proc: ProcShape;
  /** What runs on the host now, as its update reads it. */
  readonly busy: Effect.Effect<HostBusy>;
  /**
   * Work no session, check or terminal's foreground says is there (`detachedWork`), which only an
   * unforced stop waits for: `undefined` when it couldn't be told. None when left out.
   */
  readonly detached?: Effect.Effect<number | undefined>;
  /**
   * The host's gate for new work: what was let in and hasn't answered, and an update's hold. The
   * commits and pushes run as work let in, so an update doesn't restart the host under them.
   */
  readonly admission: Pick<Admission, "inflight" | "closed" | "admit">;
  /**
   * Lets a folder through as the place it really is, or says why not: a joined machine's folder
   * gate. Without one (this machine's own host) a folder is taken as written.
   */
  readonly admit?: (
    cwd: string,
  ) => Effect.Effect<{ readonly path: string }, { readonly message: string }>;
  /** The transports a push may use; `wip.ts`'s when left out. */
  readonly protocols?: string;
  /**
   * The host's own clone of a repository, made when it has none (`repos.ts`): where a thread's
   * folder is made again from, with `branch` when the remote has it. Without it nothing is restored.
   */
  readonly ensure?: (
    url: string,
    branch?: string,
  ) => Effect.Effect<{ readonly path: string }, { readonly message: string }>;
  /** The machine's home folder, for tests; the user's own otherwise. */
  readonly home?: string;
  readonly now?: () => number;
  readonly holdMs?: number;
}

const DETACHED_NOTE =
  "Work runs on it in the background, or listens on a port, or that couldn't be told.";

/** A keep's note for a folder that is safe while the save in its place holds other work. */
export const LEFT_OTHER_WORK =
  "The folder's ref at the remote holds other work of the thread and was left there.";

const isBusy = (busy: HostBusy) => busy.turns + busy.terminals + busy.clones + busy.checks > 0;

const note = (message: string) => redactUrlCredentials(message).slice(0, 1024);

const refused = (message: string) => new HostFailed({ message: note(message) });

const within =
  (callMs: number, what: string) =>
  <A>(effect: Effect.Effect<A, HostFailed>): Effect.Effect<A, HostFailed> =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration: callMs - HOST_STEP_MARGIN_MS,
        orElse: () =>
          Effect.fail(
            refused(
              `${what} took longer than ${Math.round((callMs - HOST_STEP_MARGIN_MS) / 60_000)} minutes on this machine, so it was stopped.`,
            ),
          ),
      }),
    );

class NotKept {
  readonly why: string;
  constructor(why: string) {
    this.why = why;
  }
}

const worktreeOf = (clone: string, cwd: string) =>
  git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).pipe(
    Effect.map((out) => {
      if (out.status !== 0) return false;
      const common = tryRealPathSync(out.stdout.trim());
      return common !== undefined && common === tryRealPathSync(join(clone, ".git"));
    }),
    Effect.orElseSucceed(() => false),
  );

export const stopOn = (deps: StopDeps): HostStop => {
  const now = deps.now ?? Date.now;
  const holdMs = deps.holdMs ?? STOP_HOLD_MS;
  let heldUntil: number | undefined;
  let cancels = 0;
  const lock = Semaphore.makeUnsafe(1);
  const announced = Deferred.makeUnsafe<HostGoing>();
  let goingSaid = false;
  let listeners = 0;
  const unheard = Deferred.makeUnsafe<void>();
  let readiedAfterGoing = false;

  const stopping = () => {
    if (heldUntil !== undefined && now() >= heldUntil) heldUntil = undefined;
    return heldUntil !== undefined;
  };

  const gate = (cwd: string) =>
    deps.admit === undefined
      ? Effect.succeed(cwd)
      : deps.admit(cwd).pipe(
          Effect.map((admitted) => admitted.path),
          Effect.mapError((error) => new NotKept(error.message)),
        );

  const placeOf = (cwd: string) =>
    Effect.gen(function* () {
      const path = yield* gate(cwd);
      const roots = yield* tryRepoRoots(path).pipe(
        Effect.mapError((error) => new NotKept(error.message)),
      );
      if (roots === undefined)
        return yield* Effect.fail(new NotKept(`${path} is not a git repository`));
      if (deps.admit !== undefined && !samePath(roots.top, path))
        return yield* Effect.fail(
          new NotKept(`${path} is inside a repository rooted at ${roots.top}, so it isn't kept.`),
        );
      if (deps.admit !== undefined && isInside(roots.top, deps.home ?? homedir()))
        return yield* Effect.fail(
          new NotKept(`${roots.top} holds this machine's home folder, so it isn't kept.`),
        );
      return roots;
    });

  const keepThread = (
    checkouts: ReadonlyArray<HostStopCheckout>,
    remote: string,
  ): Effect.Effect<ReadonlyArray<HostStopKept>> =>
    Effect.gen(function* () {
      const kept: Array<HostStopKept> = [];
      for (const checkout of checkouts) {
        const base = { threadId: checkout.threadId, cwd: checkout.cwd };
        const one: HostStopKept = yield* Effect.gen(function* () {
          const roots = yield* placeOf(checkout.cwd);
          const snapshot = yield* snapshotWip(roots.top, checkout.threadId, checkout.cwd).pipe(
            Effect.mapError((error) => new NotKept(error.message)),
          );
          const on = yield* git(roots.top, ["symbolic-ref", "--quiet", "--short", "HEAD"]).pipe(
            Effect.map((out) => (out.status === 0 ? out.stdout.trim() : "")),
            Effect.orElseSucceed(() => ""),
          );
          const branch = on === "" || on.length > 1024 ? {} : { branch: on };
          const saved = yield* savedOf(roots.top, snapshot);
          const local = {
            ...base,
            ref: snapshot.ref,
            commit: snapshot.carrier ?? snapshot.commit,
            ...branch,
            ...(saved === undefined ? {} : { saved }),
          };
          const caughtUp = yield* wipCaughtUp(roots.top, snapshot, remote, deps.protocols).pipe(
            Effect.orElseSucceed(() => false),
          );
          if (caughtUp) {
            const dropped = yield* dropWip(
              roots.top,
              checkout.threadId,
              remote,
              deps.protocols,
              {
                by: snapshot.commit,
                also: [snapshot.previous, snapshot.lease].filter((own) => own !== undefined),
              },
              checkout.cwd,
            ).pipe(Effect.orElseSucceed(() => "failed" as const));
            return {
              ...base,
              commit: snapshot.commit,
              ...branch,
              ...(saved === undefined ? {} : { saved }),
              pushed: true,
              caughtUp: true,
              ...(dropped === "left"
                ? {
                    note: LEFT_OTHER_WORK,
                  }
                : dropped === "failed"
                  ? { note: "A ref kept at an earlier stop couldn't be deleted at the remote." }
                  : {}),
            };
          }
          return yield* pushWip(roots.top, snapshot, remote, deps.protocols, {
            carry: true,
          }).pipe(
            Effect.map((commit): HostStopKept => ({ ...local, commit, pushed: true })),
            Effect.catch((error) =>
              Effect.gen(function* () {
                const behind =
                  error.message === WIP_LEASE_REFUSED &&
                  (yield* wipBehind(roots.top, snapshot, remote, deps.protocols));
                if (!behind) return { ...local, pushed: false, note: note(error.message) };
                const { ref: _ref, ...held } = local;
                return {
                  ...held,
                  commit: snapshot.commit,
                  pushed: true,
                  caughtUp: true,
                  note: LEFT_OTHER_WORK,
                };
              }),
            ),
          );
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed<HostStopKept>({ ...base, pushed: false, note: note(error.why) }),
          ),
          Effect.catchCause(() =>
            Effect.succeed<HostStopKept>({
              ...base,
              pushed: false,
              note: "Its work in progress couldn't be kept.",
            }),
          ),
        );
        kept.push(one);
      }
      return kept;
    }).pipe(Effect.provideService(Proc, deps.proc));

  const prepare = (request: StopRequest): Effect.Effect<HostStopPrepared, HostFailed> =>
    Effect.gen(function* () {
      const remote = request.remote ?? "origin";
      if (!isPushRemote(remote))
        return yield* new HostFailed({ message: "That isn't a remote to push to." });
      const force = request.force === true;
      const was = stopping() ? heldUntil : undefined;
      const cancelled = cancels;
      heldUntil = now() + holdMs;
      const busy = yield* deps.busy;
      const updating = deps.admission.closed();
      const inflight = deps.admission.inflight();
      const quiet = !isBusy(busy) && inflight === 0 && !updating;
      const loose = force || !quiet || deps.detached === undefined ? 0 : yield* deps.detached;
      const idle = quiet && loose === 0;
      if (!idle && !force) {
        if (cancels === cancelled) heldUntil = was;
        return {
          idle,
          busy,
          kept: [],
          ...(updating
            ? { note: "It is updating Gram." }
            : quiet
              ? { note: DETACHED_NOTE }
              : !isBusy(busy)
                ? { note: "It is starting work." }
                : {}),
        };
      }
      const byThread = new Map<string, Array<HostStopCheckout>>();
      for (const checkout of request.checkouts) {
        const list = byThread.get(checkout.threadId) ?? [];
        if (!list.some((known) => known.cwd === checkout.cwd)) list.push(checkout);
        byThread.set(checkout.threadId, list);
      }
      const keeping = Effect.forEach([...byThread.values()], (list) => keepThread(list, remote), {
        concurrency: KEEP_CONCURRENCY,
      }).pipe(Effect.map((lists) => lists.flat()));
      const kept = yield* deps.admission
        .admit(keeping, () => "closed" as const)
        .pipe(Effect.catch(() => keeping));
      if (cancels !== cancelled)
        return {
          idle: false,
          busy,
          kept,
          released: true,
          note: "The stop was taken back meanwhile.",
        };
      if (!stopping())
        return {
          idle: false,
          busy,
          kept,
          released: true,
          note: "Keeping its work took too long; ask again.",
        };
      heldUntil = now() + holdMs;
      return { idle, busy, kept };
    });

  const asWork = <A>(effect: Effect.Effect<A, HostFailed>) =>
    deps.admission.admit(effect, () => refused("It is updating Gram."));

  const restore = (
    ensure: NonNullable<StopDeps["ensure"]>,
    request: RestoreRequest,
  ): Effect.Effect<HostStopRestored, HostFailed> =>
    Effect.gen(function* () {
      const remote = request.remote ?? "origin";
      if (!isPushRemote(remote)) return yield* refused("That isn't a remote to fetch from.");
      const cwd = request.cwd;
      if (!isAbsolute(cwd) || cwd.startsWith("-") || /\0/.test(cwd))
        return yield* refused("That isn't a folder to restore.");
      const expected = request.commit;
      if (expected !== undefined && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(expected))
        return yield* refused("That isn't a commit a stop kept.");
      const from = request.ref;
      if (from !== undefined && (expected === undefined || !isWipRefOf(from, request.threadId)))
        return yield* refused("That isn't a ref of this thread to put back.");
      const { path: clone } = yield* ensure(request.url, request.branch).pipe(
        Effect.mapError((error) => refused(error.message)),
      );
      let into = samePath(clone, cwd) ? cwd : undefined;
      if (existsSync(cwd) && into === undefined) {
        if (request.pending !== true) return { restored: false, there: true, note: FOLDER_THERE };
        if (readdirSync(cwd).length === 0) rmSync(cwd, { recursive: true, force: true });
        else if (yield* worktreeOf(clone, cwd)) into = cwd;
        else
          return yield* refused(
            "A resume before set out to put this folder back, and what is there now isn't a worktree of its repository.",
          );
      }
      const inClone = into !== undefined && existsSync(into);
      if (!inClone && from === undefined)
        yield* noteNotPutBack(
          clone,
          request.threadId,
          cwd,
          request.caughtUp === true ? expected : undefined,
        ).pipe(Effect.mapError((error) => refused(error.message)));
      const fetch = (ref?: string) =>
        fetchWip(
          clone,
          request.threadId,
          remote,
          deps.protocols,
          expected,
          ref,
          ref === undefined ? cwd : undefined,
        ).pipe(Effect.mapError((error) => refused(error.message)));
      let ref =
        request.caughtUp === true
          ? undefined
          : ((yield* fetch(from)) ??
            (from === undefined && expected !== undefined
              ? yield* fetch(wipRef(request.threadId))
              : undefined));
      let kept: WipKept | undefined =
        ref ??
        (request.branch === undefined || from !== undefined
          ? undefined
          : yield* fetchBranchTip(clone, request.branch, remote, deps.protocols).pipe(
              Effect.mapError((error) => refused(error.message)),
            ));
      let refUnused: string | undefined;
      const tryRef = (named?: string) =>
        fetch(named).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              refUnused ??= error.message;
              return undefined;
            }),
          ),
        );
      const exactRef = tryRef().pipe(
        Effect.flatMap((own) =>
          own === undefined ? tryRef(wipRef(request.threadId)) : Effect.succeed(own),
        ),
      );
      let byId = false;
      if (kept === undefined && expected !== undefined && from === undefined) {
        if (request.caughtUp === true) kept = ref = yield* exactRef;
        if (kept === undefined) {
          kept = yield* fetchKeptCommit(
            clone,
            request.threadId,
            expected,
            remote,
            deps.protocols,
          ).pipe(Effect.mapError((error) => refused(error.message)));
          byId = kept !== undefined;
        }
      }
      if (kept === undefined) return { restored: false, note: NOTHING_KEPT };
      let without =
        ref === undefined &&
        expected !== undefined &&
        !(yield* holdsKept(clone, request.threadId, expected, kept, remote, deps.protocols));
      if (without && request.caughtUp === true && from === undefined) {
        const exact = yield* exactRef;
        if (exact !== undefined) {
          ref = exact;
          kept = exact;
          without = false;
        }
      }
      if (without && request.fromBranch !== true)
        return {
          restored: false,
          keptGone: true as const,
          note: keptWorkGone(request.threadId, cwd),
        };
      const forget =
        ref === undefined
          ? Effect.void
          : git(clone, ["update-ref", "--no-deref", "-d", ref.ref]).pipe(Effect.ignore);
      let made: string | undefined;
      let setAside: string | undefined;
      const unmake = Effect.sync(() => {
        if (made !== undefined) rmSync(made, { recursive: true, force: true });
      });
      const put = Effect.gen(function* () {
        if (inClone) {
          yield* placeOf(cwd).pipe(Effect.mapError((error) => refused(error.why)));
          const back = restoreWip(into ?? clone, kept, request.branch, { release: clone });
          const setOthersAsideAndRetry = (refusal: CheckpointError) =>
            Effect.gen(function* () {
              const status = yield* git(into ?? clone, ["status", "--porcelain"]).pipe(
                Effect.orElseSucceed(() => undefined),
              );
              const holdsChangesOfOthers = (status?.stdout.trim() ?? "") !== "";
              if (kept.head === undefined || !holdsChangesOfOthers)
                return yield* Effect.fail(refusal);
              setAside = yield* setAsideFor(
                into ?? clone,
                kept,
                request.branch,
                asideBranchOf(request.branch ?? request.threadId, now()),
              );
              return yield* back;
            });
          return yield* back.pipe(
            Effect.catch(setOthersAsideAndRetry),
            Effect.mapError((error) => refused(error.message)),
          );
        }
        yield* Effect.try({
          try: () => {
            made = mkdirSync(cwd, { recursive: true });
          },
          catch: () => refused("Its folder couldn't be made."),
        });
        const path = yield* gate(cwd).pipe(Effect.mapError((error) => refused(error.why)));
        if (deps.admit !== undefined && isInside(path, deps.home ?? homedir()))
          return yield* refused(`${path} holds this machine's home folder, so it isn't restored.`);
        const done = yield* restoreWipWorktree(clone, cwd, kept, request.branch).pipe(
          Effect.mapError((error) => refused(error.message)),
        );
        yield* placeOf(cwd).pipe(
          Effect.mapError((error) => refused(error.why)),
          Effect.tapError(() =>
            git(clone, ["worktree", "remove", "--force", cwd]).pipe(
              Effect.ignore,
              Effect.andThen(Effect.sync(() => rmSync(cwd, { recursive: true, force: true }))),
              Effect.andThen(git(clone, ["worktree", "prune"]).pipe(Effect.ignore)),
            ),
          ),
        );
        return done;
      });
      const { ahead } = yield* put.pipe(Effect.onError(() => Effect.andThen(unmake, forget)));
      const count = (range: string) =>
        git(clone, ["rev-list", "--count", range, "--"]).pipe(
          Effect.map((out) => out.status === 0 && Number(out.stdout.trim()) > 0),
          Effect.orElseSucceed(() => false),
        );
      let said: string | undefined;
      if (ahead)
        said =
          "The branch was on this disk with commits made after this work was kept, and is as it was.";
      else if (without)
        said =
          "Made from its branch without the work its last stop kept, which is gone from the remote, as asked.";
      else if (byId)
        said =
          request.caughtUp === true
            ? "Its branch is gone from the remote; the folder is at the commit the stop kept."
            : "Its ref and branch are gone from the remote; the folder is from the commit the stop kept.";
      else if (ref === undefined) {
        if (expected !== undefined && kept.commit !== expected)
          said =
            request.caughtUp === true
              ? "The branch at the remote has moved since the stop."
              : "The ref the stop wrote is gone from the remote; the folder is the remote's branch.";
      } else if (
        request.branch !== undefined &&
        kept.head !== undefined &&
        (yield* count(`${kept.head}..refs/remotes/origin/${request.branch}`))
      )
        said = "The branch at the remote has commits made after this work was kept.";
      const notes = [
        said,
        byId && refUnused !== undefined ? `${cutHostText(refUnused, 512)}.` : undefined,
        setAside === undefined
          ? undefined
          : `What else was in its folder, from another thread or by hand, is on the branch ${setAside}.`,
      ].filter((line) => line !== undefined);
      return {
        restored: true,
        commit: kept.commit,
        uncommitted: kept.uncommitted,
        source: ref === undefined && !kept.uncommitted ? ("branch" as const) : ("ref" as const),
        ...(notes.length === 0 ? {} : { note: notes.join(" ") }),
      };
    }).pipe(
      Effect.provideService(Proc, deps.proc),
      Effect.catchDefect(() => Effect.fail(refused("Its work in progress couldn't be put back."))),
    );

  const drop = (request: DropRequest): Effect.Effect<{ readonly dropped: boolean }, HostFailed> =>
    Effect.gen(function* () {
      const remote = request.remote ?? "origin";
      if (!isPushRemote(remote)) return yield* refused("That isn't a remote to push to.");
      const roots = yield* placeOf(request.cwd).pipe(
        Effect.mapError((error) => refused(error.why)),
      );
      let dropped = false;
      for (const folder of [request.cwd, undefined]) {
        const has = yield* hasWip(roots.top, request.threadId, folder).pipe(
          Effect.orElseSucceed(() => false),
        );
        if (!has) continue;
        yield* dropWip(roots.top, request.threadId, remote, deps.protocols, undefined, folder).pipe(
          Effect.mapError((error) => refused(error.message)),
        );
        dropped = true;
      }
      return { dropped };
    }).pipe(
      Effect.provideService(Proc, deps.proc),
      Effect.catchDefect(() => Effect.fail(refused("Its kept work couldn't be deleted."))),
    );

  const keep = (request: KeepRequest): Effect.Effect<HostStopKept[], HostFailed> =>
    Effect.gen(function* () {
      const remote = request.remote ?? "origin";
      if (!isPushRemote(remote)) return yield* refused("That isn't a remote to push to.");
      if (stopping())
        return request.checkouts.map((checkout): HostStopKept => ({
          threadId: checkout.threadId,
          cwd: checkout.cwd,
          pushed: false,
          note: "The machine is readied to stop, and the stop keeps its work.",
        }));
      const byThread = new Map<string, Array<HostStopCheckout>>();
      for (const checkout of request.checkouts) {
        const list = byThread.get(checkout.threadId) ?? [];
        if (!list.some((known) => known.cwd === checkout.cwd)) list.push(checkout);
        byThread.set(checkout.threadId, list);
      }
      const lists = yield* Effect.forEach(
        [...byThread.values()],
        (list) => keepThread(list, remote),
        { concurrency: KEEP_CONCURRENCY },
      );
      return lists.flat();
    });

  const going: Stream.Stream<HostGoing> = Stream.suspend(() => {
    listeners += 1;
    return Stream.concat(Stream.fromEffect(Deferred.await(announced)), Stream.never).pipe(
      Stream.ensuring(
        Effect.sync(() => {
          listeners -= 1;
          if (goingSaid && listeners === 0) Deferred.doneUnsafe(unheard, Exit.void);
        }),
      ),
    );
  });

  const goAway = (withinMs: number): Effect.Effect<GoneAway> =>
    Effect.suspend(() => {
      goingSaid = true;
      Deferred.doneUnsafe(announced, Exit.succeed({ withinMs }));
      if (listeners === 0) Deferred.doneUnsafe(unheard, Exit.void);
      return Deferred.await(unheard).pipe(
        Effect.map((): GoneAway => (readiedAfterGoing ? "stopped" : "unheard")),
        Effect.timeoutOrElse({
          duration: withinMs,
          orElse: () => Effect.succeed<GoneAway>("late"),
        }),
      );
    });

  const ensure = deps.ensure;
  return {
    going,
    goAway,
    keep: (request) =>
      lock.withPermits(1)(within(HOST_STOP_MS, "Keeping the work")(asWork(keep(request)))),
    ...(ensure === undefined
      ? {}
      : {
          restore: (request: RestoreRequest) =>
            lock.withPermits(1)(
              within(HOST_RESTORE_MS, "Putting the folder back")(asWork(restore(ensure, request))),
            ),
        }),
    drop: (request) =>
      lock.withPermits(1)(within(HOST_DROP_MS, "Deleting the kept work")(asWork(drop(request)))),
    prepare: (request) =>
      lock
        .withPermits(1)(within(HOST_STOP_MS, "Readying the machine to stop")(prepare(request)))
        .pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (goingSaid) readiedAfterGoing = true;
            }),
          ),
        ),
    cancel: Effect.sync(() => {
      cancels += 1;
      heldUntil = undefined;
    }),
    stopping,
  };
};
