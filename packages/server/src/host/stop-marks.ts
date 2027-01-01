import {
  effectiveCheckout,
  HostId,
  hostOf,
  LOCAL_HOST_ID,
  type SavedDiff,
  type Thread,
  ThreadId,
  TurnId,
} from "@gram/contracts";
import { HostDiskId } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { RESUME_STALL_MS } from "./budgets.ts";
import {
  FoundNothingByFolder,
  holdsFor,
  type LookedFor,
  ofFolder,
  ofThread,
  withNothing,
  withoutNothing,
} from "./found-nothing.ts";
import { cutHostText, STOP_HOLD_MS } from "./stop.ts";

/** How long after a readied machine's hold its sessions are still waited for as a stopped one's. */
export const STOPPED_RECENTLY_MS = 15 * 60_000;
/**
 * How long a machine owed a resume may go with no restore progress (no resume started, no folder
 * done) before the sessions waiting on it give up, and say so. A resume under way always makes
 * progress sooner: each folder is done within `RESTORE_WITHIN` (20 minutes) of being started.
 * Only the end of its resume opens the machine to sessions; this never does.
 */
export { RESUME_STALL_MS };

/** How long a machine told to come back on another disk (`expect`) is taken at its word. */
export const EXPECT_FOR_MS = 15 * 60_000;

/**
 * Whether the thread's folder is missing only because its machine, back on a new disk, hasn't had
 * it put back yet: the machine is owed a resume (`resuming`) and the thread's folders aren't back.
 * A session waiting for that resume isn't stopped for a deleted folder meanwhile.
 */
export const folderOwedResume = (
  stops: Pick<StopMarks, "resuming" | "isThreadBack">,
  thread: Thread,
): boolean => {
  const id = hostOf(effectiveCheckout(thread));
  return id !== LOCAL_HOST_ID && stops.resuming(id) && !stops.isThreadBack(id, thread.id);
};

/** What a stop said it kept of one folder at a remote, for a resume to hold the remote to. */
export interface KeptRecord {
  /** The commit under the thread's ref, or the branch's tip when `caughtUp`. */
  readonly commit: string;
  /** No ref was kept: the branch at the remote held everything. */
  readonly caughtUp: boolean;
  /** Where it was pushed, as the stop was asked: the remote a resume fetches it from. */
  readonly remote?: string;
  /** The branch the folder was on, when the machine said. */
  readonly branch?: string;
  /** Epoch ms this Gram heard it was kept. */
  readonly at?: number;
  /**
   * The ref it was kept under, as the machine named it: what another machine reads when the
   * thread moves to it and this one is gone. Absent when `caughtUp`, and from before it was kept.
   */
  readonly ref?: string;
  /** What the save holds against the branch's base, when the machine said. */
  readonly saved?: SavedDiff;
}

/** A folder whose saves go on failing until a person acts: other work in its place, or GitHub's no. */
export interface UnsavedFolder {
  readonly threadId: ThreadId;
  readonly cwd: string;
  readonly cause: "other-work" | "workflow-files";
}

/** What a machine said one thread's folders hold against their base, as it kept their work. */
export interface HeardChanges {
  readonly threadId: ThreadId;
  readonly folders: ReadonlyArray<{
    readonly cwd: string;
    readonly commit: string;
    readonly branch?: string;
    /** Whether the remote has that commit. */
    readonly pushed: boolean;
    readonly at: number;
    readonly saved: SavedDiff;
  }>;
}

/**
 * How many folders' kept records a machine keeps, newest first: what a resume holds a folder to.
 * Older ones are dropped, so the marks file stays small however long a machine lives.
 */
export const KEPT_FOLDERS_MAX = 256;

/**
 * How many disks a machine is remembered to have been replaced from, newest kept: a host that says
 * one of them is refused (`fenced`). Its way out is to say a disk this Gram hasn't seen
 * (`gram-host new-disk`), which is the machine replaced again, owing a resume.
 */
export const RETIRED_DISKS_KEPT = 64;

/**
 * The longest reason a thread is kept blocked for: it often holds what a host said, which is the
 * host's own text, so it is cut there and a host can't grow the record without bound.
 */
export const BLOCK_REASON_MAX_CHARS = 2048;

const KeptRecordStored = Schema.Struct({
  commit: Schema.String,
  caughtUp: Schema.Boolean,
  remote: Schema.optionalKey(Schema.String),
  branch: Schema.optionalKey(Schema.String),
  at: Schema.optionalKey(Schema.Number),
  ref: Schema.optionalKey(Schema.String),
});

/** One machine's marks as kept across a restart of this Gram. */
export const MachineMarks = Schema.Struct({
  /** Readied to stop then, and whether its connection was lost since. */
  stop: Schema.optionalKey(Schema.Struct({ at: Schema.Number, left: Schema.Boolean })),
  last: Schema.optionalKey(Schema.Number),
  /** Its connection was last lost then (`away`). */
  left: Schema.optionalKey(Schema.Number),
  rested: Schema.optionalKey(Schema.Array(ThreadId)),
  /** Cut off mid-turn by its stop, every folder of theirs saved off the machine (`cutOf`). */
  cut: Schema.optionalKey(Schema.Array(ThreadId)),
  cutTurns: Schema.optionalKey(Schema.Record(Schema.String, TurnId)),
  continuing: Schema.optionalKey(Schema.Array(ThreadId)),
  /** Told to come back on another disk then (`expect`). */
  expected: Schema.optionalKey(Schema.Number),
  /** Told then to let this disk it refused back in, once (`readmit`). */
  readmit: Schema.optionalKey(Schema.Struct({ disk: HostDiskId, at: Schema.Number })),
  /**
   * Owed a resume: when it last made progress, the generation it is owed under, and whether it is
   * owed because what was kept of the machine couldn't be read (`unknown`).
   */
  owed: Schema.optionalKey(
    Schema.Struct({
      progress: Schema.Number,
      generation: Schema.optionalKey(Schema.Int),
      unknown: Schema.optionalKey(Schema.Literal(true)),
      /** Owed for a disk other than the one its folders were last seen on: none is taken as is. */
      replaced: Schema.optionalKey(Schema.Literal(true)),
      /**
       * Folders a resume of this generation confirmed back (`folderDone`): checked once, never
       * again until the machine is owed afresh, though a resume after them didn't complete.
       */
      confirmed: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  /**
   * Counts the times the machine was owed a resume afresh: a resume's results count only for the
   * one owed when it started (`StopMarks.resumeStarted`).
   */
  generation: Schema.optionalKey(Schema.Int),
  stalled: Schema.optionalKey(Schema.Number),
  /** While owed: the threads whose folders are back. */
  back: Schema.optionalKey(Schema.Array(ThreadId)),
  /** The threads whose folders a resume couldn't put back, with why. */
  blocks: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /** The folders a person was told can't be saved, each with its cause, oldest first. */
  toldUnsaved: Schema.optionalKey(Schema.Array(Schema.String)),
  kept: Schema.optionalKey(Schema.Record(Schema.String, KeptRecordStored)),
  /** Folders the remote was asked for and held nothing of (`foundNothing`), oldest first. */
  nothing: Schema.optionalKey(FoundNothingByFolder),
  /** The disk its host last said it runs on, the start of the host that said it, and when. */
  disk: Schema.optionalKey(
    Schema.Struct({ id: HostDiskId, boot: Schema.optionalKey(HostDiskId), at: Schema.Number }),
  ),
  /** Disks it was replaced from, oldest first. */
  retired: Schema.optionalKey(Schema.Array(HostDiskId)),
  /** Folders a resume set out to put back and didn't finish with (`folderOwed`). */
  owedFolders: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type MachineMarks = typeof MachineMarks.Type;

/** Every machine's marks, as `persisted` keeps them. */
export type MachineMarksByHost = Readonly<Record<string, MachineMarks>>;

/**
 * What a host dialling in said of its disk makes it, against the disk last remembered for its
 * machine (`StopMarks.hello`):
 * - `unknown`: it said none (a host built before it said one, or one that couldn't keep one);
 * - `first`: no disk was remembered for the machine;
 * - `redial`: the same disk and the same start of its host: only its connection dropped;
 * - `restarted`: the same disk, another start: its sessions went with the old one, its folders
 *   are there;
 * - `replaced`: another disk, a new machine under the same key, whose folders aren't there until
 *   a resume puts them back. It is owed one from then, in the same change that remembers the disk.
 * - `fenced`: a disk the machine was replaced from (`retired`), or the one it leaves while told it
 *   comes back on another (`expect`): an old host, cut off, dialling in again with the machine's
 *   key. It is refused, and nothing is remembered of it.
 */
export type DiskVerdict =
  | { readonly kind: "unknown" | "first" | "redial" | "restarted" }
  | { readonly kind: "replaced"; readonly was: string }
  | { readonly kind: "fenced"; readonly why: "replaced" | "expected" };

/** What a change that lifts a debt, or a host's arrival, does when its record can't be written. */
export class MarksNotKept extends Error {
  constructor(cause: unknown) {
    super("The machine's stop and restore record couldn't be kept.", { cause });
  }
}

/** A record kept for a machine, before it is read: given to `makeStopMarks` for one unreadable. */
export const UNKNOWN_MARKS = (at: number): MachineMarks => ({
  owed: { progress: at, generation: 1, unknown: true },
  generation: 1,
});

export interface StopMarks {
  /**
   * A host of the machine dialled in and said this of its disk: what that makes it, and the
   * machine is no longer stopped (`back`), in one write. Owes it a resume on another disk, or
   * after it left while readied to stop, or when told it comes back on another disk. A host that
   * dials again from the same boot (`redial`) never stopped: a stop it was readied for still
   * holds, as the host itself still holds it, and nothing is owed until a stop really comes. Throws
   * `MarksNotKept` when the record can't be written: the host is then not to come online. Nor is
   * one it says is `fenced`, which changes nothing.
   */
  readonly arrive: (
    id: HostId,
    said: {
      readonly diskId?: string | undefined;
      readonly bootId?: string | undefined;
      readonly diskUnknown?: true | undefined;
    },
  ) => DiskVerdict;
  /** The disk last remembered for the machine (`hello`), if any host of it ever said one. */
  readonly disk: (id: HostId) => string | undefined;
  /** A stop said the machine kept this of the thread's folder `cwd` at a remote. */
  readonly keep: (id: HostId, threadId: ThreadId, cwd: string, record: KeptRecord) => void;
  /** What the last stop that kept anything of the folder said; kept when a stop is taken back. */
  readonly keptOf: (id: HostId, threadId: ThreadId, cwd: string) => KeptRecord | undefined;
  /**
   * The remote was reached and held nothing of the thread's folder `cwd`, which isn't on the disk:
   * resumes needn't ask it again (`knownNothing`), this Gram's restarts and the machine's new disks
   * included. Only for a folder no stop is known to have kept work of. Forgotten once work of it is
   * kept (`keep`), the folder is back or there (`folderDone`, `askAgain`), a person writes to its
   * thread (`lookAgain`), or `FOUND_NOTHING_FOR_MS` pass. Never said of a look that failed.
   */
  readonly foundNothing: (
    id: HostId,
    threadId: ThreadId,
    cwd: string,
    looked: LookedFor,
    generation: number,
  ) => void;
  /** Whether `foundNothing` was said of the folder for this very question, and still counts. */
  readonly knownNothing: (
    id: HostId,
    threadId: ThreadId,
    cwd: string,
    looked: LookedFor,
  ) => boolean;
  /** The folder `cwd` is or may be on the machine's disk, or is asked for: `foundNothing` is over. */
  readonly askAgain: (id: HostId, cwd: string) => void;
  /** The thread is wanted or saved: the next resume of any machine asks for its folders again. */
  readonly lookAgain: (threadId: ThreadId) => void;
  /**
   * The machine was readied to stop now, these threads' sessions put to rest for it. `cut` are at
   * work with every folder saved (`cutOf`); `unsaved` are at work without, which takes back what an
   * earlier readying of the same stop said of them.
   */
  readonly stopped: (
    id: HostId,
    rested: ReadonlyArray<ThreadId>,
    cut?: ReadonlyArray<ThreadId>,
    unsaved?: ReadonlyArray<ThreadId>,
    turns?: Readonly<Record<string, TurnId>>,
  ) => void;
  /**
   * When the machine was readied to stop. Undefined once it dialled in again or its stop was taken
   * back, and once its hold ran out with its connection never lost: it wasn't stopped after all.
   */
  readonly stoppedAt: (id: HostId) => number | undefined;
  /**
   * Readied, still connected and within its hold, or being readied (`readying`): it is there but
   * takes no work.
   */
  readonly holding: (id: HostId) => boolean;
  /**
   * Holds the machine as being readied to stop, in this process only, until the release it returns
   * is called: it takes no work meanwhile (`holding`). Nothing confirmed a stop, so a connection
   * lost and made in that time owes it nothing, and it is never `stoppedAt`.
   */
  readonly readying: (id: HostId) => () => void;
  /** Readied within its hold and `STOPPED_RECENTLY_MS`, a connection lost or made since or not. */
  readonly recently: (id: HostId) => boolean;
  /** The machine's connection was lost: kept as when it was last there (`lastThere`). */
  readonly away: (id: HostId) => void;
  /**
   * The latest time this Gram kept of the machine being there: its connection lost, a stop
   * readied, or its host dialling in. Undefined when none was kept. For a machine that dropped
   * before drops were kept, its last dial: earlier than it left, never later.
   */
  readonly lastThere: (id: HostId) => number | undefined;
  /**
   * The machine takes work again: it is no longer stopped. The threads rested for it are kept. One
   * that had left after it was readied, or was told to come back on another disk, is owed a
   * resume from then (`resuming`). As `arrive`, for a stop taken back or released.
   */
  readonly back: (id: HostId) => void;
  /**
   * The machine will dial in on another disk, whatever this Gram remembers of its stop (none, after
   * a restart): once it is back, it is owed a resume as one that left after a stop is. Throws
   * `MarksNotKept` when that can't be written.
   */
  readonly expect: (id: HostId) => void;
  /**
   * The disk this process last refused a host of the machine on (`fenced`) is let in at that
   * host's next dial within `EXPECT_FOR_MS`, once: a disk it was replaced from as the machine
   * replaced again, owing a resume whose folders are checked; the disk it is leaving under an
   * `expect` as it is, the `expect` taken back. For a fenced host nobody can give a new disk id
   * (`gram-host new-disk`). Answers that disk, or undefined when no host of the machine was refused
   * since this Gram started. Lifts a fence, so written first: throws `MarksNotKept` when it can't be.
   */
  readonly readmit: (id: HostId) => string | undefined;
  /** The disk this process last refused a host of the machine on, if any (`readmit`). */
  readonly refusedDisk: (id: HostId) => string | undefined;
  /**
   * Its sessions wait for its resume: dialled in after a stop, or on another disk, and its threads
   * not yet resumed, until a resume of it completes on that disk. No timer and no cancel opens it.
   * When it goes `RESUME_STALL_MS` with no restore progress, `stalled` says since when, so what
   * waits on it is told rather than kept waiting; the gate stays shut.
   */
  readonly resuming: (id: HostId) => boolean;
  /** As `resuming`, without noting a stall: what whoever starts machines reads (`stopStatus`). */
  readonly owes: (id: HostId) => boolean;
  /** A resume of the machine, for the generation it owes now, runs. */
  readonly resumeRunning: (id: HostId) => boolean;
  /**
   * A resume of `generation` went through every folder: the machine owes nothing now, written
   * first. A no-op when it owes nothing or is owed afresh since; throws `MarksNotKept` when the
   * write fails, and it stays owed.
   */
  readonly settle: (id: HostId, generation: number, continuing?: ReadonlyArray<ThreadId>) => void;
  /** The disk generation whose restored threads are waiting for delivery. */
  readonly generation: (id: HostId) => number;
  readonly continuing: (id: HostId) => ReadonlyArray<ThreadId>;
  readonly cutTurn: (id: HostId, threadId: ThreadId) => TurnId | undefined;
  readonly continued: (id: HostId, threadId: ThreadId, generation: number) => void;
  /** Some thread's folders couldn't be put back on the machine (`block`), owed or not. */
  readonly anyBlocked: (id: HostId) => boolean;
  /**
   * The resume owed is for a disk the machine's folders weren't last seen on (replaced, unknown,
   * or what was kept couldn't be read): a folder there is checked against what was kept, never
   * taken as back for being there.
   */
  readonly onOtherDisk: (id: HostId) => boolean;
  /** Whether a resume that started under `generation` is still the machine's (`resumeStarted`). */
  readonly isCurrent: (id: HostId, generation: number) => boolean;
  /**
   * Since when the machine's owed resume has made no progress for `RESUME_STALL_MS`, while it is
   * owed and no resume has started since: sessions wanting it are told so at once, never opened.
   */
  readonly stalled: (id: HostId) => number | undefined;
  /**
   * A resume of the machine starts: its folders are being put back. Answers the generation it
   * runs for, which each of its results below names: a result for another generation (the
   * machine came back on another disk since) is dropped.
   */
  readonly resumeStarted: (id: HostId) => number;
  /** One of the machine's folders is done with by its resume, put back or not. */
  readonly progress: (id: HostId, generation?: number) => void;
  /**
   * A resume of the machine ended, having gone through every folder (`completed`) or not (it
   * couldn't reach the machine, failed, or was interrupted). Once none is running and one
   * completed, sessions open on it as on any machine, but those of `blocked` threads; one that
   * didn't complete leaves the resume owed.
   */
  readonly resumed: (id: HostId, generation?: number, completed?: boolean) => void;
  /**
   * While the machine is `resuming`: this thread's folders are confirmed back, so its session may
   * open before the others' are. Lifts a block a resume before put on it. Throws `MarksNotKept`
   * when that can't be written: the thread then stays owed.
   */
  readonly threadBack: (id: HostId, threadId: ThreadId, generation?: number) => void;
  /**
   * A resume couldn't put this thread's folder back (missing, or refused): its session doesn't open
   * on the machine, now or once the resume ends, until a later resume puts it back.
   */
  readonly block: (id: HostId, threadId: ThreadId, reason: string, generation?: number) => void;
  /** Why the thread's session doesn't open on the machine (`block`), if it doesn't. */
  readonly blocked: (id: HostId, threadId: ThreadId) => string | undefined;
  /** Every thread whose session doesn't open on the machine (`block`), with why. */
  readonly blocks: (id: HostId) => Readonly<Record<string, string>>;
  /** Told when threads' sessions may open on a machine now: a thread back, or its resume ended. */
  readonly onReady: (listener: (id: HostId) => void) => () => void;
  /** A machine said what threads' folders hold: every listener of `onChanges` is told. */
  readonly changesHeard: (heard: HeardChanges) => void;
  readonly onChanges: (listener: (heard: HeardChanges) => void) => () => void;
  /**
   * A folder can't be saved until a person acts, for `cause`: `onUnsaved` is told once for each
   * folder and cause, a restart of this Gram included, until `savedAgain`.
   */
  readonly unsaved: (id: HostId, work: UnsavedFolder) => void;
  /** The folder was saved: `unsaved` tells of it again when it next can't be. */
  readonly savedAgain: (id: HostId, threadId: ThreadId, cwd: string) => void;
  readonly onUnsaved: (listener: (work: UnsavedFolder) => void) => () => void;
  /** Whether `threadBack` said so of this thread since the machine was last owed a resume. */
  readonly isThreadBack: (id: HostId, threadId: ThreadId) => boolean;
  /**
   * A resume found the folder `cwd` missing and set out to put it back: until a resume is done
   * with it (`folderDone`), a later one asks the host for it again, though the path is there by
   * then. Another folder's restore may have made it (a worktree makes its clone) without the
   * thread's own work in it.
   */
  readonly folderOwed: (id: HostId, cwd: string, generation?: number) => void;
  /**
   * A resume confirmed the folder back, put back or there: no longer owed, and, while the machine
   * owes this generation, not checked again (`isFolderConfirmed`). Throws `MarksNotKept` when that
   * can't be written: it stays owed, and is checked again.
   */
  readonly folderDone: (id: HostId, cwd: string, generation?: number) => void;
  /** Whether a resume set out to put the folder back and didn't finish with it. */
  readonly isFolderOwed: (id: HostId, cwd: string) => boolean;
  /** Whether a resume of the generation the machine owes now confirmed the folder back. */
  readonly isFolderConfirmed: (id: HostId, cwd: string) => boolean;
  /** A session of this thread waits for the machine's resume: its folders go first. */
  readonly awaiting: (id: HostId, threadId: ThreadId) => void;
  /** The threads a session waits on the machine's resume for, the one asked for last at the end. */
  readonly awaited: (id: HostId) => ReadonlySet<ThreadId>;
  /** The stop was taken back: nothing is remembered of it, but a resume owed stays owed. */
  readonly cancel: (id: HostId) => void;
  /** How many times the machine's stops were taken back. */
  readonly cancels: (id: HostId) => number;
  /** The threads put to rest for the machine's last stop, until each is reopened (`restedDone`). */
  readonly restedOf: (id: HostId) => ReadonlyArray<ThreadId>;
  /**
   * The threads the machine's last stop cut off mid-turn with all their work saved off it, while
   * it is owed a resume on another disk. `settle` drops them, so each is carried on once at most.
   */
  readonly cutOf: (id: HostId) => ReadonlyArray<ThreadId>;
  /**
   * A resume of `generation` reopened the thread put to rest (or found it gone): it leaves the
   * list. Throws `MarksNotKept` when that can't be written, and nothing changes.
   */
  readonly restedDone: (id: HostId, threadId: ThreadId, generation: number) => void;
  /** Runs `effect` as something that waits on the machine to be started. */
  readonly wanting: <A, E, R>(id: HostId, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** Whether anything waits on the machine to be started now. */
  readonly wanted: (id: HostId) => boolean;
  /** Since when something has waited on the machine to be started, while anything does. */
  readonly wantedSince: (id: HostId) => number | undefined;
  /** The machine was removed: nothing is remembered of it. */
  readonly forget: (id: HostId) => void;
}

const folder = (threadId: ThreadId, cwd: string) => `${threadId}\0${cwd}`;

const tidy = (record: MachineMarks): MachineMarks | undefined => {
  const value: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(record)) {
    if (field === undefined) continue;
    if (Array.isArray(field) && field.length === 0) continue;
    if (typeof field === "object" && !Array.isArray(field) && Object.keys(field).length === 0)
      continue;
    value[key] = field;
  }
  return Object.keys(value).length === 0 ? undefined : value;
};

export const makeStopMarks = (
  now: () => number = Date.now,
  holdMs: number = STOP_HOLD_MS,
  onWanted: (id: HostId) => void = () => {},
  stallMs: number = RESUME_STALL_MS,
  persisted?: {
    readonly initial: MachineMarksByHost;
    /** Throws when the records couldn't be kept. */
    readonly save: (all: MachineMarksByHost) => void;
    readonly failed?: (error: unknown) => void;
  },
): StopMarks => {
  const records = new Map<HostId, MachineMarks>();
  const running = new Map<HostId, Map<number, number>>();
  const savedDiffs = new Map<HostId, Map<string, SavedDiff>>();
  const waiting = new Map<HostId, number>();
  const waitingSince = new Map<HostId, number>();
  const readied = new Map<HostId, number>();
  const cancels = new Map<HostId, number>();
  const refused = new Map<HostId, string>();
  const threadsAwaiting = new Map<HostId, Set<ThreadId>>();
  const readyListeners = new Set<(id: HostId) => void>();
  const changesListeners = new Set<(heard: HeardChanges) => void>();
  const unsavedListeners = new Set<(work: UnsavedFolder) => void>();
  const ready = (id: HostId) => {
    for (const listener of readyListeners) {
      try {
        listener(id);
      } catch (_aListenersFailureIsItsOwn) {}
    }
  };
  for (const [key, value] of Object.entries(persisted?.initial ?? {})) {
    records.set(
      HostId.make(key),
      value.owed === undefined ? value : { ...value, owed: { ...value.owed, progress: now() } },
    );
  }

  const get = (id: HostId): MachineMarks => records.get(id) ?? {};
  const put = (into: Map<HostId, MachineMarks>, id: HostId, next: MachineMarks) => {
    const value = tidy(next);
    if (value === undefined) into.delete(id);
    else into.set(id, value);
  };
  let written = new Map(records);
  const save = (id: HostId, next: MachineMarks) => {
    if (persisted === undefined) return;
    const all = new Map(records);
    put(all, id, next);
    try {
      persisted.save(Object.fromEntries(all));
      written = all;
    } catch (error) {
      const unwritten = [...all.keys(), ...written.keys()].some(
        (key) => key !== id && all.get(key) !== written.get(key),
      );
      if (!unwritten) throw error;
      const others = new Map(written);
      put(others, id, next);
      persisted.save(Object.fromEntries(others));
      written = others;
    }
  };
  const commit = (id: HostId, next: MachineMarks) => {
    try {
      save(id, next);
    } catch (error) {
      persisted?.failed?.(error);
      throw new MarksNotKept(error);
    }
    put(records, id, next);
  };
  const note = (id: HostId, next: MachineMarks) => {
    put(records, id, next);
    try {
      save(id, get(id));
    } catch (error) {
      persisted?.failed?.(error);
    }
  };

  const forgetNothing = (id: HostId, dropped: (key: string) => boolean) => {
    const record = get(id);
    const next = withoutNothing(record, dropped);
    if (next !== record) note(id, next);
  };

  const stopOf = (record: MachineMarks) => {
    const stop = record.stop;
    return stop === undefined || stop.left || now() - stop.at < holdMs ? stop : undefined;
  };
  const stopLapsed = (record: MachineMarks): boolean =>
    record.stop !== undefined && stopOf(record) === undefined;
  const restedIn = (record: MachineMarks): ReadonlyArray<ThreadId> =>
    stopLapsed(record) ? [] : (record.rested ?? []);
  const generationOf = (record: MachineMarks) => record.owed?.generation ?? record.generation ?? 0;
  const current = (id: HostId, generation: number | undefined) =>
    generation === undefined || generationOf(get(id)) === generation;
  const owe = (record: MachineMarks): MachineMarks => {
    const generation = (record.generation ?? 0) + 1;
    const { back: _, stalled: __, continuing: ___, ...rest } = record;
    return { ...rest, generation, owed: { progress: now(), generation } };
  };
  const oweOnOtherDisk = (record: MachineMarks): MachineMarks => {
    const owing = owe(record);
    return { ...owing, owed: { ...owing.owed!, replaced: true } };
  };
  const backOf = (record: MachineMarks): MachineMarks => {
    const told = record.expected;
    const { stop: _, expected: __, ...rest } = record;
    const owes =
      record.owed === undefined &&
      (stopOf(record)?.left === true || (told !== undefined && now() - told < EXPECT_FOR_MS));
    const { cut, ...plain } = rest;
    const kept = {
      ...plain,
      rested: restedIn(record),
      ...(record.owed?.replaced === true && cut !== undefined && !stopLapsed(record)
        ? { cut }
        : {}),
    };
    return owes ? owe(kept) : kept;
  };

  const stopMarks: StopMarks = {
    arrive: (id, said) => {
      let record = get(id);
      let verdict: DiskVerdict = { kind: "unknown" };
      if (said.diskId !== undefined) {
        const known = record.disk;
        const letIn =
          record.readmit?.disk === said.diskId && now() - record.readmit.at < EXPECT_FOR_MS;
        if (record.retired?.includes(said.diskId) === true) {
          if (!letIn) {
            refused.set(id, said.diskId);
            return { kind: "fenced", why: "replaced" };
          }
          const { readmit: _, ...rest } = record;
          record = {
            ...rest,
            retired: (rest.retired ?? []).filter((each) => each !== said.diskId),
          };
        }
        const told = record.expected;
        if (known?.id === said.diskId && told !== undefined && now() - told < EXPECT_FOR_MS) {
          refused.set(id, said.diskId);
          return { kind: "fenced", why: "expected" };
        }
        record = {
          ...record,
          disk: {
            id: said.diskId,
            ...(said.bootId === undefined ? {} : { boot: said.bootId }),
            at: now(),
          },
        };
        if (known === undefined) verdict = { kind: "first" };
        else if (known.id !== said.diskId) {
          const { expected: _, ...rest } = record;
          record = oweOnOtherDisk({
            ...rest,
            retired: [...(rest.retired ?? []).filter((disk) => disk !== known.id), known.id].slice(
              -RETIRED_DISKS_KEPT,
            ),
          });
          verdict = { kind: "replaced", was: known.id };
        } else
          verdict =
            known.boot !== undefined && known.boot === said.bootId
              ? { kind: "redial" }
              : { kind: "restarted" };
        if (said.diskUnknown === true && verdict.kind !== "redial" && record.owed === undefined)
          record = oweOnOtherDisk(record);
      }
      const stop = stopOf(record);
      commit(
        id,
        verdict.kind === "redial" && stop !== undefined
          ? { ...record, stop: { ...stop, left: false } }
          : backOf(record),
      );
      return verdict;
    },
    disk: (id) => get(id).disk?.id,
    keep: (id, threadId, cwd, record) => {
      const key = folder(threadId, cwd);
      const { saved, ...bare } = record;
      const diffs = savedDiffs.get(id) ?? new Map<string, SavedDiff>();
      if (saved === undefined) diffs.delete(key);
      else diffs.set(key, saved);
      savedDiffs.set(id, diffs);
      const entries = Object.entries(get(id).kept ?? {}).filter(([each]) => each !== key);
      entries.push([key, bare]);
      note(id, {
        ...get(id),
        kept: Object.fromEntries(entries.slice(-KEPT_FOLDERS_MAX)),
      });
      stopMarks.lookAgain(threadId);
    },
    keptOf: (id, threadId, cwd) => {
      const key = folder(threadId, cwd);
      const bare = get(id).kept?.[key];
      if (bare === undefined) return undefined;
      const saved = savedDiffs.get(id)?.get(key);
      return saved === undefined ? bare : { ...bare, saved };
    },
    foundNothing: (id, threadId, cwd, looked, generation) => {
      const record = get(id);
      const key = folder(threadId, cwd);
      if (!current(id, generation) || record.kept?.[key] !== undefined) return;
      note(id, { ...record, nothing: withNothing(record.nothing, key, looked, now()) });
    },
    knownNothing: (id, threadId, cwd, looked) => {
      const record = get(id);
      const key = folder(threadId, cwd);
      return record.kept?.[key] === undefined && holdsFor(record.nothing?.[key], looked, now());
    },
    askAgain: (id, cwd) => forgetNothing(id, ofFolder(cwd)),
    lookAgain: (threadId) => {
      for (const id of records.keys()) forgetNothing(id, ofThread(threadId));
    },
    stopped: (id, threads, cut = [], unsaved = [], turns = {}) => {
      const record = get(id);
      const standing = stopOf(record) === undefined ? {} : record;
      note(id, {
        ...record,
        stop: { at: now(), left: false },
        last: now(),
        continuing: [],
        cutTurns: { ...standing.cutTurns, ...turns },
        rested: [...new Set([...(standing.rested ?? []), ...threads])],
        cut: [...new Set([...(standing.cut ?? []), ...cut])].filter(
          (threadId) => !unsaved.includes(threadId),
        ),
      });
    },
    stoppedAt: (id) => stopOf(get(id))?.at,
    holding: (id) => stopOf(get(id))?.left === false || (readied.get(id) ?? 0) > 0,
    readying: (id) => {
      readied.set(id, (readied.get(id) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = (readied.get(id) ?? 1) - 1;
        if (left > 0) readied.set(id, left);
        else readied.delete(id);
      };
    },
    recently: (id) => {
      const at = get(id).last;
      return at !== undefined && now() - at < holdMs + STOPPED_RECENTLY_MS;
    },
    away: (id) => {
      const record = get(id);
      const stop = stopOf(record);
      note(id, {
        ...record,
        left: now(),
        ...(stop !== undefined && !stop.left ? { stop: { ...stop, left: true } } : {}),
      });
    },
    lastThere: (id) => {
      const record = get(id);
      const times = [record.left, record.stop?.at, record.last, record.disk?.at].filter(
        (at): at is number => at !== undefined,
      );
      return times.length === 0 ? undefined : Math.max(...times);
    },
    back: (id) => note(id, backOf(get(id))),
    expect: (id) => commit(id, { ...get(id), expected: now() }),
    readmit: (id) => {
      const disk = refused.get(id);
      if (disk === undefined) return undefined;
      const record = get(id);
      const { expected: _, ...rest } = record;
      commit(id, { ...(record.disk?.id === disk ? rest : record), readmit: { disk, at: now() } });
      return disk;
    },
    refusedDisk: (id) => refused.get(id),
    resuming: (id) => {
      const record = get(id);
      if (record.owed === undefined) return false;
      if (record.stalled === undefined && now() - record.owed.progress >= stallMs)
        note(id, { ...record, stalled: now() });
      return true;
    },
    owes: (id) => get(id).owed !== undefined,
    resumeRunning: (id) => (running.get(id)?.get(generationOf(get(id))) ?? 0) > 0,
    settle: (id, generation, continuing = []) => {
      const record = get(id);
      if (record.owed === undefined || !current(id, generation)) return;
      const { owed: _, back: __, stalled: ___, cut: ____, ...rest } = record;
      commit(id, {
        ...rest,
        continuing,
        cutTurns: continuing.length ? (record.cutTurns ?? {}) : {},
      });
      threadsAwaiting.delete(id);
      ready(id);
    },
    generation: (id) => generationOf(get(id)),
    continuing: (id) => get(id).continuing ?? [],
    cutTurn: (id, threadId) => get(id).cutTurns?.[threadId],
    continued: (id, threadId, generation) => {
      if (!current(id, generation)) return;
      const record = get(id);
      if (!record.continuing?.includes(threadId)) return;
      const continuing = record.continuing.filter((each) => each !== threadId);
      commit(id, {
        ...record,
        continuing,
        cutTurns: continuing.length ? (record.cutTurns ?? {}) : {},
      });
    },
    anyBlocked: (id) => Object.keys(get(id).blocks ?? {}).length > 0,
    onOtherDisk: (id) => {
      const owed = get(id).owed;
      return owed?.replaced === true || owed?.unknown === true;
    },
    isCurrent: (id, generation) => current(id, generation),
    stalled: (id) => (get(id).owed === undefined ? undefined : get(id).stalled),
    resumeStarted: (id) => {
      const record = get(id);
      const generation = generationOf(record);
      const runs = running.get(id) ?? new Map<number, number>();
      runs.set(generation, (runs.get(generation) ?? 0) + 1);
      running.set(id, runs);
      if (record.owed !== undefined) {
        const { stalled: _, ...rest } = record;
        note(id, { ...rest, owed: { ...record.owed, progress: now() } });
      }
      return generation;
    },
    progress: (id, generation) => {
      const record = get(id);
      if (record.owed !== undefined && current(id, generation))
        note(id, { ...record, owed: { ...record.owed, progress: now() } });
    },
    resumed: (id, generation, completed = true) => {
      const runs = running.get(id);
      const of = generation ?? generationOf(get(id));
      const count = (runs?.get(of) ?? 1) - 1;
      if (runs !== undefined) {
        if (count > 0) runs.set(of, count);
        else runs.delete(of);
        if (runs.size === 0) running.delete(id);
      }
      if (!completed) return;
      try {
        if (generation !== undefined) stopMarks.settle(id, generation);
        else stopMarks.settle(id, of);
      } catch (_notWrittenSoStillOwedTheNextResumeSettles) {}
    },
    threadBack: (id, threadId, generation) => {
      if (!current(id, generation)) return;
      const record = get(id);
      const before = record.back?.includes(threadId) === true;
      const { [threadId]: _, ...blocks } = record.blocks ?? {};
      commit(id, {
        ...record,
        blocks,
        back: before ? record.back : [...(record.back ?? []), threadId],
      });
      if (!before) ready(id);
    },
    block: (id, threadId, reason, generation) => {
      if (!current(id, generation)) return;
      const record = get(id);
      note(id, {
        ...record,
        back: (record.back ?? []).filter((each) => each !== threadId),
        blocks: { ...record.blocks, [threadId]: cutHostText(reason, BLOCK_REASON_MAX_CHARS) },
      });
    },
    blocked: (id, threadId) => get(id).blocks?.[threadId],
    blocks: (id) => get(id).blocks ?? {},
    onReady: (listener) => {
      readyListeners.add(listener);
      return () => void readyListeners.delete(listener);
    },
    changesHeard: (heard) => {
      for (const listener of changesListeners) listener(heard);
    },
    onChanges: (listener) => {
      changesListeners.add(listener);
      return () => void changesListeners.delete(listener);
    },
    unsaved: (id, work) => {
      const key = `${folder(work.threadId, work.cwd)}\0${work.cause}`;
      const told = get(id).toldUnsaved ?? [];
      if (unsavedListeners.size === 0 || told.includes(key)) return;
      note(id, { ...get(id), toldUnsaved: [...told, key].slice(-KEPT_FOLDERS_MAX) });
      for (const listener of unsavedListeners) listener(work);
    },
    savedAgain: (id, threadId, cwd) => {
      const told = get(id).toldUnsaved ?? [];
      const left = told.filter((key) => !key.startsWith(`${folder(threadId, cwd)}\0`));
      if (left.length < told.length) note(id, { ...get(id), toldUnsaved: left });
    },
    onUnsaved: (listener) => {
      unsavedListeners.add(listener);
      return () => void unsavedListeners.delete(listener);
    },
    isThreadBack: (id, threadId) => get(id).back?.includes(threadId) === true,
    folderOwed: (id, cwd, generation) => {
      if (!current(id, generation)) throw new MarksNotKept("The machine is owed afresh.");
      const record = get(id);
      if (record.owedFolders?.includes(cwd) === true) return;
      commit(id, { ...record, owedFolders: [...(record.owedFolders ?? []), cwd] });
    },
    folderDone: (id, cwd, generation) => {
      if (!current(id, generation)) return;
      const was = get(id);
      const record = withoutNothing(was, ofFolder(cwd));
      const owedThere = record.owedFolders?.includes(cwd) === true;
      const owed = record.owed;
      const confirm = owed !== undefined && owed.confirmed?.includes(cwd) !== true;
      if (!owedThere && !confirm && record === was) return;
      commit(id, {
        ...record,
        ...(owedThere
          ? { owedFolders: (record.owedFolders ?? []).filter((each) => each !== cwd) }
          : {}),
        ...(confirm && record.owed !== undefined
          ? { owed: { ...record.owed, confirmed: [...(record.owed.confirmed ?? []), cwd] } }
          : {}),
      });
    },
    isFolderOwed: (id, cwd) => get(id).owedFolders?.includes(cwd) === true,
    isFolderConfirmed: (id, cwd) => get(id).owed?.confirmed?.includes(cwd) === true,
    awaiting: (id, threadId) => {
      const set = threadsAwaiting.get(id) ?? new Set<ThreadId>();
      set.delete(threadId);
      set.add(threadId);
      threadsAwaiting.set(id, set);
    },
    awaited: (id) => threadsAwaiting.get(id) ?? new Set(),
    cancel: (id) => {
      const { stop: _, expected: __, rested: ___, last: ____, cut: _____, ...rest } = get(id);
      cancels.set(id, (cancels.get(id) ?? 0) + 1);
      commit(id, rest);
    },
    cancels: (id) => cancels.get(id) ?? 0,
    restedOf: (id) => restedIn(get(id)),
    cutOf: (id) => {
      const record = get(id);
      return record.owed?.replaced === true ? (record.cut ?? []) : [];
    },
    restedDone: (id, threadId, generation) => {
      if (!current(id, generation)) throw new MarksNotKept("The machine is owed afresh.");
      const record = get(id);
      commit(id, { ...record, rested: restedIn(record).filter((each) => each !== threadId) });
    },
    wanting: (id, effect) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const before = waiting.get(id) ?? 0;
          waiting.set(id, before + 1);
          if (before > 0) return;
          waitingSince.set(id, now());
          onWanted(id);
        }),
        () => effect,
        () =>
          Effect.sync(() => {
            const left = (waiting.get(id) ?? 1) - 1;
            if (left > 0) return void waiting.set(id, left);
            waiting.delete(id);
            waitingSince.delete(id);
            onWanted(id);
          }),
      ),
    wanted: (id) => (waiting.get(id) ?? 0) > 0,
    wantedSince: (id) => waitingSince.get(id),
    forget: (id) => {
      cancels.delete(id);
      refused.delete(id);
      running.delete(id);
      savedDiffs.delete(id);
      threadsAwaiting.delete(id);
      note(id, {});
    },
  };
  return stopMarks;
};
