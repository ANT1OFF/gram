import {
  type Checkout,
  effectiveCheckout,
  type HostId,
  hostOf,
  type HostUnavailable,
  type Thread,
  type ThreadId,
  type TurnId,
} from "@gram/contracts";
import {
  type HostBusy,
  type HostFailed,
  type HostStopKept,
  hostServes,
} from "@gram/contracts/host";
import { isWipRefOf, WIP_LEASE_REFUSED } from "@gram/git";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import type { RemoteHostsShape } from "./remote-hosts.ts";
import type { HostGitConnection } from "./protocol.ts";
import { SHARED_FLUSH_MS, STOP_CANCEL_MS } from "./budgets.ts";
import type { HeardChanges, StopMarks } from "./stop-marks.ts";
import { LEFT_OTHER_WORK } from "./stop.ts";
import { unsavedCause } from "./unsaved-notices.ts";

const TAKEN_BACK = "The stop was taken back meanwhile.";
const SHARED_UNSENT =
  "Its shared folder's files couldn't all be sent up, or it couldn't be told whether they were.";

export interface StopResumeDeps {
  readonly hosts: Pick<RemoteHostsShape, "connection" | "machines" | "stops">;
  readonly store: Pick<ThreadStore["Service"], "listThreads"> &
    Partial<Pick<ThreadStore["Service"], "lastTurn">>;
  readonly runtimes: Pick<ThreadRuntimesShape, "restSession" | "startSession"> &
    Partial<Pick<ThreadRuntimesShape, "summaryOf">>;
  /** Sends the machine's shared-folder files up one last time; how many it couldn't, if known. */
  readonly sharedFlush?: (id: HostId) => Effect.Effect<number | undefined>;
  /** Whether a spawn holds a seat on the machine: its worker has no thread there yet. */
  readonly spawning?: (id: HostId) => boolean;
  /**
   * Carries on, without being waited for, the threads a stop cut off mid-turn whose saved folders
   * are back on another disk. Marks each delivery with `stops.continued`. Absent, each waits
   * for its person.
   */
  readonly carryOn?: (
    threadIds: ReadonlyArray<ThreadId>,
    recovery: { stops: StopMarks; hostId: HostId; generation: number },
  ) => Effect.Effect<void>;
}

export const checkoutsOf = (thread: Thread): ReadonlyArray<Checkout> => [
  thread.checkout,
  ...(thread.currentCheckout === undefined ? [] : [thread.currentCheckout]),
  ...(thread.extraCheckouts ?? []),
];

export const placedOn = (threads: ReadonlyArray<Thread>, id: HostId) =>
  threads.flatMap((thread) => {
    const cwds = [
      ...new Set(
        checkoutsOf(thread)
          .filter((checkout) => hostOf(checkout) === id)
          .map((checkout) => checkout.path),
      ),
    ];
    if (thread.dreamHost === id && !thread.parked) return [{ thread, cwds: [], session: true }];
    return cwds.length === 0
      ? []
      : [
          {
            thread,
            cwds,
            session: !thread.parked && hostOf(effectiveCheckout(thread)) === id,
          },
        ];
  });

export const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The most folders one stop is asked to keep (`host.stop.prepare`'s limit). */
export const STOP_FOLDERS_MAX = 512;

const NOTHING_ASKED: HostBusy = { turns: 0, terminals: 0, clones: 0, checks: 0 };
const SPAWNING = "A worker is on its way to it.";

const NOT_BACK_KEPT =
  "Its folder wasn't put back at the machine's last resume, so nothing of it was kept over what the remote has.";

const PRESENCE_WITHIN = "10 seconds";

const notKnownGone = <Folder extends { readonly cwd: string }>(
  git: Pick<HostGitConnection, "presence"> | undefined,
  folders: ReadonlyArray<Folder>,
) =>
  Effect.gen(function* () {
    const presence = git?.presence;
    if (presence === undefined || folders.length === 0) return folders;
    const gone = new Set<string>();
    yield* Effect.forEach(
      new Set(folders.map(({ cwd }) => cwd)),
      (cwd) =>
        Effect.map(presence(cwd), (there) => {
          if (there === false) gone.add(cwd);
        }),
      { concurrency: 8, discard: true },
    ).pipe(Effect.timeoutOption(PRESENCE_WITHIN));
    return folders.filter(({ cwd }) => !gone.has(cwd));
  });

/** What a stop kept of one folder, as this Gram vouches for it. */
export interface KeptWork {
  readonly threadId: ThreadId;
  readonly cwd: string;
  readonly ref?: string;
  readonly commit?: string;
  readonly pushed: boolean;
  /** The branch at the remote already held all of it, so no ref is kept there. */
  readonly caughtUp?: boolean;
  /** The branch the folder was on, when the machine said. */
  readonly branch?: string;
  /** Where it was pushed, when the stop named a remote: where a resume fetches it from. */
  readonly remote?: string;
  readonly note?: string;
}

/** What a resume's caller says a stop kept of a folder: the stop's own answer, given back. */
export type KeptBefore = Pick<KeptWork, "threadId" | "cwd" | "commit" | "caughtUp" | "branch"> & {
  readonly remote?: string | undefined;
};

export interface StopPrepared {
  /** Whether the machine can be stopped now with nothing cut off. */
  readonly idle: boolean;
  readonly busy: HostBusy;
  readonly kept: ReadonlyArray<KeptWork>;
  readonly note?: string;
  /** The threads at work on it that a stop now would cut off, and that go on once it is back. */
  readonly working: ReadonlyArray<ThreadId>;
  /**
   * Idle, judged with every check a stop not forced makes: its sessions, what runs detached on it
   * and its shared folder's last flush. Absent from a forced stop, and from a host from before.
   */
  readonly idleChecked?: true;
}

/** What a host's keep (`host.stop.keep`) said of each folder asked, as a stop records it. */
export const keptOf = (
  asked: ReadonlyArray<{ readonly threadId: ThreadId; readonly cwd: string }>,
  said: ReadonlyArray<HostStopKept>,
  remote?: string,
): ReadonlyArray<KeptWork> =>
  asked.map(({ threadId, cwd }) => {
    const answer = said.find((kept) => kept.threadId === threadId && kept.cwd === cwd);
    if (answer === undefined)
      return { threadId, cwd, pushed: false, note: "The machine didn't say." };
    const commit = answer.commit !== undefined && OID.test(answer.commit);
    const where = {
      ...(answer.branch === undefined || answer.branch === "" ? {} : { branch: answer.branch }),
      ...(remote === undefined ? {} : { remote }),
    };
    if (commit && answer.caughtUp === true && answer.ref === undefined)
      return {
        threadId,
        cwd,
        commit: answer.commit,
        pushed: answer.pushed,
        caughtUp: true,
        ...where,
        ...(answer.note === undefined ? {} : { note: answer.note }),
      };
    const sound = answer.ref !== undefined && isWipRefOf(answer.ref, threadId) && commit;
    return {
      threadId,
      cwd,
      ...(sound ? { ref: answer.ref, commit: answer.commit, ...where } : {}),
      pushed: sound && answer.pushed,
      ...(answer.note === undefined ? {} : { note: answer.note }),
    };
  });

export const remember = (
  deps: Pick<StopResumeDeps, "hosts">,
  id: HostId,
  kept: ReadonlyArray<KeptWork>,
  said: ReadonlyArray<HostStopKept>,
  at: number,
) => {
  const heard = new Map<ThreadId, Array<HeardChanges["folders"][number]>>();
  for (const work of kept) {
    const cause = work.pushed ? undefined : unsavedCause(work.note);
    if (cause !== undefined)
      deps.hosts.stops.unsaved(id, { threadId: work.threadId, cwd: work.cwd, cause });
    if (work.pushed && work.note !== LEFT_OTHER_WORK)
      deps.hosts.stops.savedAgain(id, work.threadId, work.cwd);
    if (work.commit === undefined) continue;
    const saved = said.find(
      (answer) => answer.threadId === work.threadId && answer.cwd === work.cwd,
    )?.saved;
    if (saved !== undefined) {
      const folders = heard.get(work.threadId) ?? [];
      folders.push({
        cwd: work.cwd,
        commit: work.commit,
        ...(work.branch === undefined ? {} : { branch: work.branch }),
        pushed: work.pushed,
        at,
        saved,
      });
      heard.set(work.threadId, folders);
    }
    if (!work.pushed) continue;
    deps.hosts.stops.keep(id, work.threadId, work.cwd, {
      commit: work.commit,
      caughtUp: work.caughtUp === true,
      at,
      ...(work.remote === undefined ? {} : { remote: work.remote }),
      ...(work.branch === undefined ? {} : { branch: work.branch }),
      ...(work.ref === undefined || work.caughtUp === true ? {} : { ref: work.ref }),
      ...(saved === undefined ? {} : { saved }),
    });
  }
  for (const [threadId, folders] of heard) deps.hosts.stops.changesHeard({ threadId, folders });
};

const wasSaved = (deps: Pick<StopResumeDeps, "hosts">, id: HostId, work: KeptWork): boolean =>
  work.commit !== undefined &&
  work.note !== WIP_LEASE_REFUSED &&
  deps.hosts.stops.keptOf(id, work.threadId, work.cwd)?.commit === work.commit;

/**
 * How a keep of a machine's folders went, as a log says it. `savedBefore` counts work it couldn't
 * push that an earlier keep did, at the very commit: whoever stops a machine readies it first, and
 * may have closed its way to the remote by the time its host is told to go. Work whose place at the
 * remote holds other work now (`WIP_LEASE_REFUSED`) is missed.
 */
export const howKept = (
  deps: Pick<StopResumeDeps, "hosts">,
  id: HostId,
  kept: ReadonlyArray<KeptWork>,
) => {
  const failed = kept.filter((work) => !work.pushed);
  const savedBefore = failed.filter((work) => wasSaved(deps, id, work));
  return {
    kept: kept.length - failed.length,
    savedBefore: savedBefore.length,
    missed: failed.length - savedBefore.length,
    ...(failed.length > 0 ? { notes: failed.map((work) => work.note) } : {}),
  };
};

/**
 * Readies the machine to stop (`host.stop.prepare`), with every folder its threads hold there to
 * keep. When it says it is idle, the threads' sessions there are put to rest, so each opens again
 * on its conversation with its next message. Forced, whatever runs there is cut off by the stop:
 * those threads wait for the machine and go on once a host on its disk dials in. With `keepCards`,
 * a thread whose turn only waits for an answer is put to rest too, its card left open, so nothing
 * wants the machine until somebody answers.
 *
 * The machine is held as being readied (`StopMarks.readying`) from before the host is asked until
 * this ends, however it ends, so a session that wants it meanwhile waits for it
 * (`StopMarks.wanting`) rather than open on a host that refuses new work, and so whoever runs it
 * knows it is wanted once it is stopped. That hold is no stop: a connection lost and made
 * meanwhile owes the machine nothing. Not forced, nothing short of a confirmed idle lets it go: a
 * shared-folder flush that left a file unsent, couldn't say, or ran out of time is not idle, and
 * neither is a stop taken back at any point before it is answered, nor one of a machine a spawn
 * holds a seat on (`spawning`), whose host isn't asked at all. An idle answer says
 * `idleChecked` only when it was not forced and its host counts what runs detached on it too
 * (`stop-detached`): what an idle pause stops on, and nothing less.
 *
 * A folder the machine's last resume couldn't put back is said not to be kept, unless the machine
 * says it isn't there: then a stop loses nothing of it, and it isn't named at all.
 */
export const prepareStop = (
  deps: StopResumeDeps,
  id: HostId,
  options: {
    readonly force?: boolean | undefined;
    readonly remote?: string | undefined;
    readonly keepCards?: boolean | undefined;
  } = {},
): Effect.Effect<StopPrepared, HostFailed | HostUnavailable> =>
  Effect.gen(function* () {
    const connection = yield* deps.hosts.connection(id);
    if (options.force !== true && deps.spawning?.(id) === true)
      return { idle: false, busy: NOTHING_ASKED, kept: [], working: [], note: SPAWNING };
    const placed = placedOn(yield* deps.store.listThreads, id);
    const rank = (entry: (typeof placed)[number]) =>
      entry.session ? 0 : entry.thread.parked ? 2 : 1;
    const all = placed
      .toSorted((a, b) => rank(a) - rank(b))
      .flatMap(({ thread, cwds }) => cwds.map((cwd) => ({ threadId: thread.id, cwd })));
    const notBack = yield* notKnownGone(
      connection.git,
      all.filter(({ threadId }) => deps.hosts.stops.blocked(id, threadId) !== undefined),
    );
    const folders = all.filter(
      ({ threadId }) => deps.hosts.stops.blocked(id, threadId) === undefined,
    );
    const asked = folders.slice(0, STOP_FOLDERS_MAX);
    const cancels = deps.hosts.stops.cancels(id);
    const takeBack = connection.stop.cancel.pipe(
      Effect.timeout(STOP_CANCEL_MS),
      Effect.ignore,
      Effect.ensuring(Effect.sync(() => deps.hosts.stops.back(id))),
    );
    const prepared = yield* connection.stop
      .prepare({
        checkouts: asked,
        ...(options.force === undefined ? {} : { force: options.force }),
        ...(options.remote === undefined ? {} : { remote: options.remote }),
      })
      .pipe(
        Effect.tapError((error) => (error._tag === "HostFailed" ? takeBack : Effect.void)),
        Effect.onInterrupt(() => takeBack),
      );
    const kept = [
      ...keptOf(asked, prepared.kept, options.remote),
      ...notBack.map((folder) => ({ ...folder, pushed: false, note: NOT_BACK_KEPT })),
    ];
    remember(deps, id, kept, prepared.kept, yield* Clock.currentTimeMillis);
    const left = folders.length - asked.length;
    const note =
      prepared.note ??
      (left > 0 ? `${left} more folders than one stop keeps were left as they are.` : undefined);
    const answer = { busy: prepared.busy, kept, ...(note === undefined ? {} : { note }) };
    if (prepared.released === true || (!prepared.idle && options.force !== true)) {
      if (prepared.released === true) deps.hosts.stops.back(id);
      return { ...answer, kept: prepared.kept.length === 0 ? [] : kept, idle: false, working: [] };
    }
    const rested: Array<ThreadId> = [];
    const working: Array<ThreadId> = [];
    for (const { thread, session } of placed) {
      if (!session) continue;
      const state = yield* deps.runtimes.restSession(thread.id, {
        keepingCards: options.keepCards,
      });
      if (state === "rested") rested.push(thread.id);
      else if (state === "working") working.push(thread.id);
    }
    if (working.length > 0 && options.force !== true) {
      yield* takeBack;
      return {
        ...answer,
        idle: false,
        working,
        note: "A thread on it is at work or has something waiting to go.",
      };
    }
    const takenBack = () => deps.hosts.stops.cancels(id) !== cancels;
    if (takenBack()) {
      yield* takeBack;
      return { ...answer, idle: false, working, note: TAKEN_BACK };
    }
    const unsent =
      deps.sharedFlush === undefined
        ? 0
        : Option.getOrUndefined(
            yield* deps.sharedFlush(id).pipe(Effect.timeoutOption(SHARED_FLUSH_MS)),
          );
    if (takenBack()) {
      yield* takeBack;
      return { ...answer, idle: false, working, note: TAKEN_BACK };
    }
    if (options.force !== true && unsent !== 0) {
      yield* takeBack;
      return { ...answer, idle: false, working, note: SHARED_UNSENT };
    }
    const safe = (threadId: ThreadId, cwd: string) =>
      kept.some(
        (work) =>
          work.threadId === threadId &&
          work.cwd === cwd &&
          (work.pushed || wasSaved(deps, id, work)),
      );
    const cut = placed.flatMap(({ thread, cwds }) =>
      working.includes(thread.id) && cwds.length > 0 && cwds.every((cwd) => safe(thread.id, cwd))
        ? [thread.id]
        : [],
    );
    const unsaved = working.filter((threadId) => !cut.includes(threadId));
    const turns: Record<string, TurnId> = {};
    if (deps.store.lastTurn) {
      for (const threadId of cut) {
        const last = yield* deps.store.lastTurn(threadId);
        if (last) turns[threadId] = last.id;
      }
      if (takenBack()) {
        yield* takeBack;
        return { ...answer, idle: false, working, note: TAKEN_BACK };
      }
    }
    deps.hosts.stops.stopped(id, rested, cut, unsaved, turns);
    yield* Effect.logInfo("a machine was readied to stop").pipe(
      Effect.annotateLogs({ hostId: id, idle: prepared.idle, rested: rested.length }),
    );
    const idle = prepared.idle && working.length === 0;
    const checked = idle && options.force !== true && hostServes(connection.hello, "stop-detached");
    return { ...answer, idle, working, ...(checked ? { idleChecked: true as const } : {}) };
  }).pipe((prepare) =>
    Effect.acquireUseRelease(
      Effect.sync(() => deps.hosts.stops.readying(id)),
      () => prepare,
      (release) => Effect.sync(release),
    ),
  );
