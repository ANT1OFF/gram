import {
  type CarriedFile,
  type CarriedSessionRef,
  type Checkout,
  EARLIER_HELD_MAX,
  type HostId,
  hostOf,
  InvalidState,
  isLocalHost,
  type MovedSession,
  SESSION_CARRY_MAX_BYTES,
  SESSION_CARRY_PART_BYTES,
  type Thread,
  type ThreadId,
  type ThreadRelocated,
  type WorkerPlacement,
} from "@gram/contracts";
import { hostServes } from "@gram/contracts/host";
import { randomWorktreeName } from "@gram/git";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as nodePath from "node:path";
import type { ThreadStore } from "../persistence/thread-store.ts";
import { BACKGROUND_WORK } from "../runtime/runtime-state.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import { type MoveEnd, moveEndsOf, withOrigins } from "./move-end.ts";
import { carriedRefOf, heldOf, PLAIN_FOLDER } from "./moved-folders.ts";
import type { RemoteHostsShape } from "./remote-hosts.ts";
import { cloneUrlOf, repositoryOfIdentity } from "./repos.ts";
import { keepThreadWork, keptOf } from "./stop-resume.ts";
import { FOLDER_THERE } from "./stop.ts";
import { makeMoveOwed } from "./worker-move-owed.ts";
import { makeMoveSource } from "./worker-move-source.ts";

const refuse = (message: string, threadId?: ThreadId) =>
  new InvalidState({ message, ...(threadId === undefined ? {} : { threadId }) });

/** Why a worker placed on an exclusive machine moves nowhere but to another exclusive one. */
export const EXCLUSIVE_STAYS =
  'It was placed on an exclusive machine, so that nothing else reads its files and it reads nobody\'s. It moves only to another exclusive machine of its own (sandbox: {"own": true, "exclusive": true}). Any other place for it is the user\'s own to choose.';

const KEEP_WITHIN = "3 minutes";
const CLONE_WITHIN = "10 minutes";
const RESTORE_WITHIN = "10 minutes";
const CARRY_WITHIN = "5 minutes";
const TIDY_WITHIN = "2 minutes";
/** The place a move takes on the machine it goes to, by whoever decides placements. */
export interface MovePlace {
  /** The placement the thread is recorded with there; none on a machine that isn't workers'. */
  readonly placement?: WorkerPlacement | undefined;
  /**
   * Where the worker came from, for a provider that is told of moves: recorded on the thread
   * with the switch as owed (`ThreadRelocated.handOver`), with the branches this Gram made the
   * worker's folders on, and settled after it (`WorkerMoveInput.settle`).
   */
  readonly movedFrom?: { readonly machine: string; readonly seat?: string | undefined } | undefined;
  /** Takes the place back: the move was abandoned. Run at most once, never after the switch. */
  readonly giveUp: Effect.Effect<void>;
}

export interface WorkerMoveInput {
  readonly threadId: ThreadId;
  readonly to: HostId;
  /**
   * `gone`: the machine it leaves is lost or can't be asked, so nothing is asked of it. Its work
   * is as last kept at the remote, its session isn't carried, and a turn it was in ends.
   */
  readonly source?: "live" | "gone";
  /** The caller's own key: the same key for a thread already moved by it changes nothing. */
  readonly key?: string;
  /**
   * Takes the thread's place on the machine it moves to. Run once the thread is claimed and its
   * session has stopped, before anything is made there.
   */
  readonly place?: Effect.Effect<MovePlace, InvalidState>;
  /**
   * Settles what the thread owes outside this Gram once it is switched (`relocated.handOver`).
   * Never fails the move: what it couldn't settle stays owed on the thread, and is asked again.
   */
  readonly settle?: (thread: Thread) => Effect.Effect<void>;
}

/** One folder as it came to the new machine. */
export interface MovedFolder {
  readonly from: string;
  readonly to: string;
  readonly commit: string;
  /** `now`: kept by this move. `lastKeep`: as the machine last kept it before it was lost. */
  readonly kept: "now" | "lastKeep" | "branch";
  /** Epoch ms of that keep, where it is known. */
  readonly savedAt?: number;
}

export interface WorkerMoved {
  readonly thread: Thread;
  /** False when the thread was moved by this key before: nothing was done again. */
  readonly moved: boolean;
  readonly from: string;
  readonly to: string;
  readonly folders: ReadonlyArray<MovedFolder>;
  readonly session: MovedSession;
  readonly sessionNote?: string;
  /** What didn't come with it, in Gram's words. */
  readonly omitted: ReadonlyArray<string>;
  /** What the machine it left still holds of it, with why it wasn't removed. */
  readonly sourceKept?: string;
}

export interface WorkerMoveDeps {
  readonly hosts: Pick<RemoteHostsShape, "connection" | "machines" | "stops" | "list" | "states">;
  readonly store: Pick<ThreadStore["Service"], "getThread" | "listThreads" | "listProjects">;
  /** This computer as a move's end (`localMoveEnd`); none on a Gram that runs no work here. */
  readonly local?: MoveEnd | undefined;
  readonly runtimes: Pick<
    ThreadRuntimesShape,
    "relocate" | "startSession" | "status" | "updateThread"
  >;
  /**
   * How long a machine must have been without a connection before `source: "gone"` is taken
   * (`GONE_AFTER_MS`, past the time its host keeps its sessions without one). Tests shorten it.
   */
  readonly goneAfterMs?: number;
  /**
   * When this Gram started, epoch ms: a machine is counted without a connection from then at the
   * earliest, as nothing says it didn't dial in while this Gram was down. This process's start
   * unless given.
   */
  readonly startedAt?: number;
  /** How long a live move waits for a stopped machine it leaves to be started (`WAKE_WAIT_MS`). */
  readonly wakeWithinMs?: number;
}

const cut = (text: string, max = 400) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const joinFor = (path: string) =>
  path.includes("\\") && !path.includes("/") ? nodePath.win32 : nodePath.posix;

const foldersOf = (thread: Thread): ReadonlyArray<Checkout> => [
  thread.checkout,
  ...(thread.extraCheckouts ?? []),
];

/**
 * Why `thread` can't be moved as it is, or nothing. Reads only; what `move` asks first.
 * `to` is where it would go.
 */
export const moveRefusal = (thread: Thread, to: HostId): string | undefined => {
  const from = hostOf(thread.checkout);
  if (from === to) return "It runs on that machine already.";
  if (thread.profile !== undefined || thread.awaitingMachine !== undefined)
    return "A thread started from a profile is moved by whoever started it.";
  if (thread.role !== undefined)
    return "Only a worker or a plain thread is moved, never an orchestrator or a memory update.";
  if (thread.currentCheckout !== undefined)
    return "It is working in another worktree than its own just now. Move it once it is back in its own.";
  const folders = foldersOf(thread);
  const elsewhere = folders.find((folder) => hostOf(folder) !== from);
  if (elsewhere !== undefined)
    return `Its folder ${elsewhere.path} is on another machine than its main one, so it can't move as one.`;
  const unmade = folders.find(
    (folder) =>
      folder.kind !== "worktree" ||
      folder.cloneIdentity === undefined ||
      cloneUrlOf(folder.cloneIdentity) === undefined,
  );
  if (unmade !== undefined)
    return `Its folder ${unmade.path} wasn't made by Gram from a clone, so another machine can't make it again.`;
  const paths = new Set(folders.map((folder) => folder.path));
  const granted = (thread.additionalDirectories ?? []).filter((path) => !paths.has(path));
  if (granted.length > 0)
    return `It was given folders that are only on the machine it runs on (${cut(granted.join(", "), 300)}). Take them away first: they can't move with it.`;
  return undefined;
};

const nameOf = (deps: WorkerMoveDeps, id: HostId): string =>
  isLocalHost({ hostId: id })
    ? "this computer"
    : (deps.hosts.list().find((machine) => machine.id === id)?.name ?? id);

interface KeptFolder {
  readonly folder: Checkout;
  readonly url: string;
  readonly commit?: string;
  readonly ref?: string;
  readonly caughtUp: boolean;
  readonly branch?: string;
  readonly kept: MovedFolder["kept"];
  readonly savedAt?: number;
}

const makeFolder = (connection: MoveEnd, threadId: ThreadId, kept: KeptFolder) =>
  Effect.gen(function* () {
    const restore = connection.stop.restore!;
    const { path: repoPath } = yield* connection.repos.ensure(kept.url).pipe(
      Effect.mapError((error) =>
        refuse(`That machine couldn't clone the repository: ${cut(error.message)}`),
      ),
      Effect.timeoutOrElse({
        duration: CLONE_WITHIN,
        orElse: () => Effect.fail(refuse("That machine took too long to clone the repository.")),
      }),
    );
    const paths = joinFor(repoPath);
    const restoreAt = (cwd: string) =>
      restore({
        threadId,
        cwd,
        url: kept.url,
        ...(kept.branch === undefined ? {} : { branch: kept.branch }),
        ...(kept.commit === undefined ? {} : { commit: kept.commit }),
        ...(kept.ref !== undefined
          ? { ref: kept.ref }
          : kept.commit === undefined
            ? {}
            : { caughtUp: true }),
      }).pipe(
        Effect.timeoutOrElse({
          duration: RESTORE_WITHIN,
          orElse: () => Effect.fail(refuse("That machine took too long to make its folder.")),
        }),
        Effect.mapError((error) =>
          error instanceof InvalidState
            ? error
            : refuse(`Its folder couldn't be made on that machine: ${cut(error.message)}`),
        ),
      );
    const named = joinFor(kept.folder.path).basename(kept.folder.path);
    let cwd = paths.join(
      repoPath,
      ".worktrees",
      PLAIN_FOLDER.test(named) ? named : randomWorktreeName(),
    );
    let answer = yield* restoreAt(cwd);
    if (!answer.restored && (answer.there === true || answer.note === FOLDER_THERE)) {
      cwd = paths.join(repoPath, ".worktrees", randomWorktreeName());
      answer = yield* restoreAt(cwd);
    }
    const remove = connection.worktrees
      .remove({ repoPath, worktreeDir: cwd, force: true, openCheckouts: [] })
      .pipe(Effect.timeout(TIDY_WITHIN), Effect.ignore);
    if (!answer.restored)
      return yield* refuse(
        `Its folder couldn't be made on that machine${answer.note === undefined ? "." : `: ${cut(answer.note)}`}`,
      );
    if (
      answer.commit === undefined ||
      (kept.commit !== undefined && answer.commit !== kept.commit)
    ) {
      yield* remove;
      return yield* refuse(
        "Its work at the remote changed while it moved, so the folder made there wasn't what was kept. Move it again.",
      );
    }
    const { worktreeSetup: _setup, hostId: _was, ...rest } = kept.folder;
    const checkout: Checkout = {
      ...rest,
      path: cwd,
      ...(isLocalHost(connection.hello)
        ? { untrusted: true as const }
        : { hostId: connection.hello.hostId }),
      repoRoot: repoPath,
    };
    return { checkout, commit: answer.commit, remove };
  });

const copyFile = (
  reader: NonNullable<MoveEnd["sessionCarry"]>,
  writer: NonNullable<MoveEnd["sessionCarry"]>,
  threadId: ThreadId,
  from: CarriedSessionRef,
  to: CarriedSessionRef,
  file: CarriedFile,
) =>
  Effect.gen(function* () {
    let offset = 0;
    do {
      const length = Math.max(1, Math.min(SESSION_CARRY_PART_BYTES, file.size - offset));
      const { data } = yield* reader.read({ ...from, name: file.name, offset, length });
      const { written } = yield* writer.write({ ...to, threadId, name: file.name, offset, data });
      if (written === 0 && offset < file.size)
        return yield* refuse(`${file.name} changed while it was read.`);
      offset += written;
    } while (offset < file.size);
  });

type Carried =
  | { readonly installed: ReadonlyArray<string>; readonly main?: CarriedFile | undefined }
  | { readonly note: string };

const carry = (
  source: MoveEnd,
  target: MoveEnd,
  threadId: ThreadId,
  from: CarriedSessionRef,
  to: CarriedSessionRef,
): Effect.Effect<Carried> => {
  const reader = source.sessionCarry;
  const writer = target.sessionCarry;
  if (reader === undefined)
    return Effect.succeed({
      note: "the machine it left runs a Gram that doesn't carry conversations",
    });
  if (writer === undefined)
    return Effect.succeed({
      note: "the machine it moved to runs a Gram that doesn't carry conversations",
    });
  const unstage = writer.drop({ ...to, threadId, only: [] }).pipe(Effect.ignore);
  return Effect.gen(function* () {
    const { files } = yield* reader.list(from);
    if (files.length === 0)
      return { note: "its conversation's file wasn't on the machine it left" };
    if (files.reduce((sum, file) => sum + file.size, 0) > SESSION_CARRY_MAX_BYTES)
      return { note: `its conversation is over ${SESSION_CARRY_MAX_BYTES / 2 ** 20} MB` };
    for (const file of files) yield* copyFile(reader, writer, threadId, from, to, file);
    const placed = yield* writer.place({ ...to, threadId, files });
    return placed.placed
      ? {
          installed: placed.installed ?? files.map((file) => file.name),
          main: files.find((file) => !file.name.includes("/")),
        }
      : { note: placed.note ?? "the machine it moved to didn't take it" };
  }).pipe(
    Effect.timeoutOrElse({
      duration: CARRY_WITHIN,
      orElse: () => Effect.succeed<Carried>({ note: "its conversation took too long to copy" }),
    }),
    Effect.catch((error) => Effect.succeed<Carried>({ note: cut(error.message) })),
    Effect.tap((carried) => ("note" in carried ? unstage : Effect.void)),
  );
};

const owesHandOver = (thread: Thread) =>
  thread.relocated?.handOver !== undefined && thread.relocated.handOver.failed === undefined;

/**
 * Moving a thread's work from one machine to another (docs/design/move-a-worker.md): its folders,
 * with what wasn't committed, and its agent's own conversation, so it carries on there as the same
 * thread. The thread's record never moves; where its folders are is one field of it, and writing
 * that is the switch.
 *
 * It is `ThreadRuntimes.relocate` with a `prepare` that does the work: the thread is claimed, so
 * nothing of it starts anywhere; its session stops; the machine it leaves keeps each folder on its
 * hidden ref at the remote and gives the session's files; the machine it moves to makes each
 * folder again from that ref, held to the commit kept, and places the session's files, each held
 * to its digest; then the checkout is written, once, if nothing started meanwhile. Until that
 * write the machine it leaves is as it was and everything made on the other is removed again, so
 * a move can be abandoned at any step. After it, what the thread left behind is removed.
 *
 * What the thread's last move still owes is settled first: a hand-over its provider hasn't
 * confirmed refuses another move, as its branches may still be on the machine before that; the
 * folders the machines it left still hold are released where they can be, and carried on the
 * record (`ThreadRelocated.earlierHeld`) where they can't yet.
 */
export const makeWorkerMove = (deps: WorkerMoveDeps) => {
  const endOf = moveEndsOf(deps.hosts, deps.local);
  const owed = makeMoveOwed({ ...deps, endOf });
  const { asleep, notGone, wake } = makeMoveSource(deps);
  const connectionTo = (id: HostId, what: string) =>
    endOf(id).pipe(Effect.mapError((error) => refuse(`${what}: ${cut(error.message)}`)));
  const withOriginsNow = (thread: Thread) =>
    deps.store.listProjects.pipe(
      Effect.map((projects) => withOrigins(thread, projects)),
      Effect.orElseSucceed(() => thread),
    );
  const keptWork = (source: MoveEnd, from: HostId, thread: Thread) => {
    if (!isLocalHost({ hostId: from })) return keepThreadWork(deps, from, thread);
    const asked = foldersOf(thread).map((folder) => ({ threadId: thread.id, cwd: folder.path }));
    return source.stop.keep!({ checkouts: asked }).pipe(Effect.map((said) => keptOf(asked, said)));
  };

  const settledBefore = (first: Thread, input: WorkerMoveInput) =>
    Effect.gen(function* () {
      const again = deps.store
        .getThread(first.id)
        .pipe(Effect.mapError(() => refuse("There is no such thread.", first.id)));
      let thread = first;
      if (owesHandOver(thread) && input.settle !== undefined) {
        yield* input.settle(thread);
        thread = yield* again;
      }
      if (owesHandOver(thread))
        return yield* refuse(
          `Its last move isn't settled yet: its machines' provider hasn't confirmed that its branches went with it to ${thread.relocated!.to}. That is asked again every few minutes; move it once it is.`,
          thread.id,
        );
      if (heldOf(thread).length > 0) {
        yield* owed.release(thread.id);
        thread = yield* again;
      }
      const held = heldOf(thread);
      if (held.length > EARLIER_HELD_MAX)
        return yield* refuse(
          `It has moved ${held.length} times without a session opening where it went, and the machines it left still hold its folders. Let a session of it open where it is before moving it again.`,
          thread.id,
        );
      return { thread, held };
    });

  const keepNow = (source: MoveEnd, thread: Thread, from: HostId, to: HostId) =>
    Effect.gen(function* () {
      const kept = yield* keptWork(source, from, thread).pipe(
        Effect.timeoutOrElse({
          duration: KEEP_WITHIN,
          orElse: () =>
            Effect.fail(refuse("The machine it runs on took too long to keep its work.")),
        }),
        Effect.mapError((error) =>
          error instanceof InvalidState
            ? error
            : refuse(`Its work couldn't be kept: ${cut(error.message)}`),
        ),
      );
      const at = yield* Clock.currentTimeMillis;
      const folders: Array<KeptFolder> = [];
      for (const folder of foldersOf(thread)) {
        const work = kept.find((each) => each.cwd === folder.path);
        if (work === undefined || !work.pushed || work.commit === undefined)
          return yield* refuse(
            `Its work in ${folder.path} couldn't be kept${work?.note === undefined ? "." : `: ${cut(work.note)}`}`,
          );
        const down = isLocalHost({ hostId: to });
        if (down && folder.branch === undefined)
          return yield* refuse(
            `Gram recorded no branch for its folder ${folder.path}, so it isn't brought to this computer: a branch here would be the other machine's word.`,
          );
        if (down && work.branch !== undefined && work.branch !== folder.branch)
          return yield* refuse(
            `Its folder ${folder.path} is on ${work.branch} there, not on ${folder.branch}, the branch Gram gave it, so it isn't brought to this computer. Switch it back to ${folder.branch} first.`,
          );
        const branch = down ? folder.branch : (work.branch ?? folder.branch);
        folders.push({
          folder,
          url: cloneUrlOf(folder.cloneIdentity!)!,
          commit: work.commit,
          caughtUp: work.caughtUp === true || work.ref === undefined,
          ...(work.caughtUp === true || work.ref === undefined ? {} : { ref: work.ref }),
          ...(branch === undefined ? {} : { branch }),
          kept: "now",
          savedAt: at,
        });
      }
      return folders;
    });

  const lastKept = (thread: Thread, from: HostId): ReadonlyArray<KeptFolder> =>
    foldersOf(thread).map((folder) => {
      const record = deps.hosts.stops.keptOf(from, thread.id, folder.path);
      const url = cloneUrlOf(folder.cloneIdentity!)!;
      const branch = record?.branch ?? folder.branch;
      if (record === undefined || (!record.caughtUp && record.ref === undefined))
        return {
          folder,
          url,
          caughtUp: true,
          ...(branch === undefined ? {} : { branch }),
          kept: "branch" as const,
        };
      return {
        folder,
        url,
        commit: record.commit,
        caughtUp: record.caughtUp,
        ...(record.ref === undefined || record.caughtUp ? {} : { ref: record.ref }),
        ...(branch === undefined ? {} : { branch }),
        kept: "lastKeep" as const,
        ...(record.at === undefined ? {} : { savedAt: record.at }),
      };
    });

  const move = (input: WorkerMoveInput): Effect.Effect<WorkerMoved, InvalidState> =>
    Effect.gen(function* () {
      const { threadId, to } = input;
      const gone = input.source === "gone";
      const asked = yield* deps.store.getThread(threadId).pipe(
        Effect.mapError(() => refuse("There is no such thread.", threadId)),
        Effect.flatMap(withOriginsNow),
      );
      const toName = nameOf(deps, to);
      const before = asked.relocated;
      if (input.key !== undefined && before?.key === input.key && hostOf(asked.checkout) === to)
        return {
          thread: asked,
          moved: false,
          from: before.from,
          to: before.to,
          folders: [],
          session: before.session,
          ...(before.sessionNote === undefined ? {} : { sessionNote: before.sessionNote }),
          omitted: before.omitted ?? [],
        };
      const first = moveRefusal(asked, to);
      if (first !== undefined) return yield* refuse(first, threadId);
      const settled = yield* settledBefore(asked, input);
      const thread = yield* withOriginsNow(settled.thread);
      const earlierHeld = settled.held;
      let stillHeld = earlierHeld;
      const refusal = moveRefusal(thread, to);
      if (refusal !== undefined) return yield* refuse(refusal, threadId);
      const from = hostOf(thread.checkout);
      const fromName = nameOf(deps, from);
      const reached = yield* connectionTo(to, `${toName} can't be reached`);
      const target = reached.forThread?.(thread) ?? reached;
      if (target.stop.restore === undefined || !hostServes(target.hello, "wip-restore-ref"))
        return yield* refuse(
          `${toName} runs an older Gram that can't take a thread's work from another machine. Update it, then move it again.`,
          threadId,
        );
      const there = yield* endOf(from).pipe(Effect.option);
      if (gone && isLocalHost({ hostId: from }))
        return yield* refuse(
          "It runs on this computer, the one Gram runs on, so it isn't lost: move it without lost.",
          threadId,
        );
      if (gone) {
        const refused = yield* notGone(from, fromName, there._tag === "Some");
        if (refused !== undefined) return yield* refuse(refused, threadId);
      }
      const source = gone
        ? undefined
        : there._tag === "Some"
          ? there.value
          : asleep(from)
            ? yield* wake(from, fromName)
            : yield* connectionTo(from, `${fromName}, the machine it runs on, can't be reached`);
      if (source !== undefined && source.stop.keep === undefined)
        return yield* refuse(
          `${fromName} runs an older Gram that can't keep a thread's work for a move. Update it, then move it again.`,
          threadId,
        );

      const made: Array<Effect.Effect<void>> = [];
      const landed = deps.store.getThread(threadId).pipe(
        Effect.map((now) => hostOf(now.checkout) === to),
        Effect.orElseSucceed(() => false),
      );
      const abandon = Effect.gen(function* () {
        if (yield* landed) return;
        yield* Effect.forEach(made.splice(0).toReversed(), (undo) => undo, { discard: true });
      });

      let folders: ReadonlyArray<MovedFolder> = [];
      let rewrite: ((placed: Thread) => Thread) | undefined;
      let session: MovedSession = "rebuilt";
      let sessionNote: string | undefined;
      let leftHere: ThreadRelocated["leftHere"];
      let omitted: ReadonlyArray<string> = [];

      const prepare = Effect.gen(function* () {
        const place = input.place === undefined ? undefined : yield* input.place;
        if (place !== undefined) made.push(place.giveUp);
        const had = thread.spawnedBy?.placement;
        if (had?.packing === "exclusive" && place?.placement?.packing !== "exclusive")
          return yield* refuse(EXCLUSIVE_STAYS, threadId);
        const kept =
          source === undefined ? lastKept(thread, from) : yield* keepNow(source, thread, from, to);
        if (!isLocalHost({ hostId: to }) && earlierHeld.some((held) => held.fromHost === to)) {
          yield* owed.reclaim(threadId, to);
          stillHeld = heldOf(
            yield* deps.store.getThread(threadId).pipe(Effect.orElseSucceed(() => thread)),
          );
        }
        const built: Array<{
          readonly kept: KeptFolder;
          readonly checkout: Checkout;
          readonly commit: string;
        }> = [];
        for (const each of kept) {
          const folder = yield* makeFolder(target, threadId, each);
          made.push(folder.remove);
          yield* target.markUntrusted?.(folder.checkout.path) ?? Effect.void;
          built.push({ kept: each, checkout: folder.checkout, commit: folder.commit });
        }
        const main = built[0]!;
        const ref = carriedRefOf(thread, thread.checkout.path);
        if (typeof ref === "string") sessionNote = ref;
        else if (source === undefined)
          sessionNote = "the machine it ran on was gone, and its conversation's file with it";
        else {
          const landing: CarriedSessionRef = { ...ref, cwd: main.checkout.path };
          const carried = yield* carry(source, target, threadId, ref, landing);
          if ("note" in carried) sessionNote = carried.note;
          else if (isLocalHost({ hostId: from }) && carried.main !== undefined)
            leftHere = { name: carried.main.name, sha256: carried.main.sha256 };
          if (!("note" in carried))
            made.push(
              target.sessionCarry
                ?.drop({ ...landing, threadId, only: carried.installed })
                .pipe(Effect.timeout(TIDY_WITHIN), Effect.ignore) ?? Effect.void,
            );
        }
        session = sessionNote === undefined ? "carried" : "rebuilt";
        const now = yield* Clock.currentTimeMillis;
        folders = built.map((each) => ({
          from: each.kept.folder.path,
          to: each.checkout.path,
          commit: each.commit,
          kept: each.kept.kept,
          ...(each.kept.savedAt === undefined ? {} : { savedAt: each.kept.savedAt }),
        }));
        const left = [
          ...(session === "carried"
            ? []
            : [`Its agent's own conversation didn't come with it: ${sessionNote}.`]),
          ...built
            .filter((each) => each.kept.kept === "branch")
            .map(
              (each) =>
                `Nothing was kept of ${each.kept.folder.path} but its branch at the remote: what wasn't pushed there is gone.`,
            ),
          gone
            ? "Files git ignores (installs, build output, local settings) and stashes didn't come."
            : "Files git ignores (installs, build output, local settings) and stashes didn't come, and go with its old folder.",
          "Anything that ran with it (terminals, background tasks, previews) didn't move.",
        ];
        omitted = left;
        const pathTo = new Map(built.map((each) => [each.kept.folder.path, each.checkout.path]));
        const savedAt = built
          .map((each) => each.kept.savedAt)
          .filter((at) => at !== undefined)
          .reduce<number | undefined>(
            (least, at) => (least === undefined ? at : Math.min(least, at)),
            undefined,
          );
        const relocated: ThreadRelocated = {
          from: cut(fromName, 200),
          fromHost: from,
          fromPath: thread.checkout.path,
          to: cut(toName, 200),
          at: now,
          session,
          ...(sessionNote === undefined ? {} : { sessionNote: cut(sessionNote) }),
          ...(gone ? { sourceGone: true as const } : {}),
          ...(gone && savedAt !== undefined ? { workSavedAt: savedAt } : {}),
          omitted: left.map((line) => cut(line)).slice(0, 16),
          ...(input.key === undefined ? {} : { key: input.key }),
          ...(leftHere === undefined ? {} : { leftHere }),
          ...(stillHeld.length === 0
            ? {}
            : {
                earlierHeld: stillHeld.map((each) => ({
                  ...each,
                  folders: each.folders.slice(0, 16),
                })),
              }),
          ...(gone
            ? {}
            : {
                sourceHeld: kept.slice(0, 16).flatMap(({ folder, commit }) =>
                  folder.repoRoot === undefined
                    ? []
                    : [
                        {
                          cwd: folder.path,
                          repoRoot: folder.repoRoot,
                          ...(commit === undefined ? {} : { commit }),
                        },
                      ],
                ),
              }),
          ...(place?.movedFrom === undefined
            ? {}
            : {
                handOver: {
                  machine: place.movedFrom.machine,
                  ...(place.movedFrom.seat === undefined ? {} : { seat: place.movedFrom.seat }),
                  branches: kept.slice(0, 16).flatMap(({ folder }) => {
                    const repository =
                      folder.cloneIdentity === undefined
                        ? undefined
                        : repositoryOfIdentity(folder.cloneIdentity);
                    return repository === undefined || folder.branch === undefined
                      ? []
                      : [{ repository, branch: folder.branch }];
                  }),
                },
              }),
        };
        rewrite = (placed) => {
          const {
            machineIncident: _incident,
            machineMove: _moving,
            savedWork: _saved,
            relocated: _before,
            ...rest
          } = placed;
          const placement = place?.placement;
          const spawnedBy =
            rest.spawnedBy === undefined
              ? undefined
              : (() => {
                  const { placement: _old, ...by } = rest.spawnedBy;
                  return placement === undefined ? by : { ...by, placement };
                })();
          return {
            ...rest,
            ...(spawnedBy === undefined ? {} : { spawnedBy }),
            ...(built.length > 1
              ? { extraCheckouts: built.slice(1).map((each) => each.checkout) }
              : {}),
            ...(rest.additionalDirectories === undefined
              ? {}
              : {
                  additionalDirectories: rest.additionalDirectories.map(
                    (path) => pathTo.get(path) ?? path,
                  ),
                }),
            ...(rest.ownedBranches === undefined
              ? {}
              : {
                  ownedBranches: rest.ownedBranches.map((owned) =>
                    hostOf(owned) === from && pathTo.has(owned.path)
                      ? (({ hostId: _was, ...was }) => ({
                          ...was,
                          path: pathTo.get(owned.path)!,
                          ...(isLocalHost({ hostId: to }) ? {} : { hostId: to }),
                        }))(owned)
                      : owned,
                  ),
                }),
            ...(session === "rebuilt" && rest.agentSessionId !== undefined
              ? { agentSessionUnused: true }
              : {}),
            relocated,
          };
        };
        return main.checkout;
      });

      const placed = yield* deps.runtimes
        .relocate(threadId, {
          from: thread.checkout,
          prepare,
          rewrite: (now) => rewrite?.(now) ?? now,
          ...(gone ? { endWork: true } : {}),
        })
        .pipe(
          Effect.mapError((error) =>
            error instanceof InvalidState
              ? error.message === "the thread is at work"
                ? refuse(
                    "It is in the middle of a turn. Move it once the turn has ended.",
                    threadId,
                  )
                : error.message === BACKGROUND_WORK
                  ? refuse(
                      "Its agent has work running in the background (a shell or a subagent), which ends where it runs. Move it once that has ended.",
                      threadId,
                    )
                  : error
              : refuse("The thread is gone.", threadId),
          ),
          Effect.onExit((exit) => (exit._tag === "Success" ? Effect.void : abandon)),
        );
      yield* Effect.logInfo("a thread was moved to another machine with its work").pipe(
        Effect.annotateLogs({ threadId, from, to, session, folders: folders.length, gone }),
      );
      if (input.settle !== undefined) yield* input.settle(placed);
      const sourceKept =
        source === undefined
          ? `${fromName} wasn't asked for anything, so what its disk holds of the thread is still there.`
          : yield* owed.releaseAfterOpening(placed.id);
      return {
        thread: placed,
        moved: true,
        from: fromName,
        to: toName,
        folders,
        session,
        ...(sessionNote === undefined ? {} : { sessionNote }),
        omitted,
        ...(sourceKept === undefined ? {} : { sourceKept }),
      };
    });

  return { move, release: owed.release };
};

export type WorkerMove = ReturnType<typeof makeWorkerMove>;
