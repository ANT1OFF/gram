import {
  type CarriedFile,
  type CarriedSessionRef,
  type Checkout,
  type HostId,
  hostOf,
  hostServes,
  InvalidState,
  isLocalHost,
  type MovedSession,
  SESSION_CARRY_PART_BYTES,
  type Thread,
  type ThreadId,
  type ThreadRelocated,
  type WorkerPlacement,
} from "@gram/contracts";
import { randomWorktreeName } from "@gram/git";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as nodePath from "node:path";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import type { HostConnection } from "./protocol.ts";
import type { RemoteHostsShape } from "./remote-hosts.ts";
import { cloneUrlOf } from "./repos.ts";
import { keepThreadWork } from "./stop-resume.ts";
import { FOLDER_THERE } from "./stop.ts";

const refuse = (message: string, threadId?: ThreadId) =>
  new InvalidState({ message, ...(threadId === undefined ? {} : { threadId }) });

const KEEP_WITHIN = "3 minutes";
const CLONE_WITHIN = "10 minutes";
const RESTORE_WITHIN = "10 minutes";
const CARRY_WITHIN = "5 minutes";
const TIDY_WITHIN = "2 minutes";
/** How long a wedged machine is given to keep the work before it is taken as gone. */
export const WEDGED_SOURCE_WAIT = "45 seconds";

/** The place a move takes on the machine it goes to, by whoever decides placements. */
export interface MovePlace {
  /** The placement the thread is recorded with there; none on a machine that isn't workers'. */
  readonly placement?: WorkerPlacement | undefined;
  /**
   * Runs last before the switch: whatever must change hands with the worker outside this Gram
   * (a provider's seat, the right to push its branches). A failure abandons the move.
   */
  readonly handOver?: (
    branches: ReadonlyArray<{ readonly identity: string; readonly branch: string }>,
  ) => Effect.Effect<void, InvalidState>;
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
  readonly hosts: Pick<RemoteHostsShape, "connection" | "machines" | "stops" | "list">;
  readonly store: Pick<ThreadStore["Service"], "getThread">;
  readonly runtimes: Pick<ThreadRuntimesShape, "relocate" | "startSession">;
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
  if (isLocalHost({ hostId: from }) || isLocalHost({ hostId: to }))
    return "Moving a thread to or from this computer isn't built yet: it moves between other machines.";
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
  deps.hosts.list().find((machine) => machine.id === id)?.name ?? id;

const carriedRefOf = (thread: Thread): CarriedSessionRef | string => {
  const agent = thread.model.agent;
  if (agent !== "claude" && agent !== "codex")
    return "its agent's conversation isn't one Gram carries between machines";
  if (thread.agentSessionId === undefined || thread.agentSessionUnused === true)
    return "it had no conversation yet";
  if (thread.model.profileId !== undefined)
    return "a gateway profile's conversations stay on the machine they ran on";
  if (agent === "codex" && thread.codexHome === "gateway")
    return "a gateway profile's conversations stay on the machine they ran on";
  return {
    agent,
    sessionId: thread.agentSessionId,
    cwd: thread.checkout.path,
    ...(agent === "codex" && thread.codexHome !== undefined ? { home: thread.codexHome } : {}),
  };
};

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

const makeFolder = (connection: HostConnection, threadId: ThreadId, kept: KeptFolder) =>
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
    let cwd = paths.join(
      repoPath,
      ".worktrees",
      joinFor(kept.folder.path).basename(kept.folder.path),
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
    const { worktreeSetup: _setup, ...rest } = kept.folder;
    const checkout: Checkout = {
      ...rest,
      path: cwd,
      hostId: connection.hello.hostId,
      repoRoot: repoPath,
      ...(kept.branch === undefined ? {} : { branch: kept.branch }),
    };
    return { checkout, commit: answer.commit, remove };
  });

const copyFile = (
  reader: NonNullable<HostConnection["sessionCarry"]>,
  writer: NonNullable<HostConnection["sessionCarry"]>,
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

const carry = (
  source: HostConnection,
  target: HostConnection,
  threadId: ThreadId,
  from: CarriedSessionRef,
  to: CarriedSessionRef,
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const reader = source.sessionCarry;
    const writer = target.sessionCarry;
    if (reader === undefined)
      return "the machine it left runs a Gram that doesn't carry conversations";
    if (writer === undefined)
      return "the machine it moved to runs a Gram that doesn't carry conversations";
    const { files } = yield* reader.list(from);
    if (files.length === 0) return "its conversation's file wasn't on the machine it left";
    for (const file of files) yield* copyFile(reader, writer, threadId, from, to, file);
    const placed = yield* writer.place({ ...to, threadId, files });
    return placed.placed ? undefined : (placed.note ?? "the machine it moved to didn't take it");
  }).pipe(
    Effect.timeoutOrElse({
      duration: CARRY_WITHIN,
      orElse: () => Effect.succeed<string | undefined>("its conversation took too long to copy"),
    }),
    Effect.catch((error) => Effect.succeed<string | undefined>(cut(error.message))),
  );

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
 */
export const makeWorkerMove = (deps: WorkerMoveDeps) => {
  const connectionTo = (id: HostId, what: string) =>
    deps.hosts
      .connection(id)
      .pipe(Effect.mapError((error) => refuse(`${what}: ${cut(error.message)}`)));

  const keepNow = (thread: Thread, from: HostId) =>
    Effect.gen(function* () {
      const kept = yield* keepThreadWork(deps, from, thread).pipe(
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
        const branch = work.branch ?? folder.branch;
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
      const thread = yield* deps.store
        .getThread(threadId)
        .pipe(Effect.mapError(() => refuse("There is no such thread.", threadId)));
      const toName = nameOf(deps, to);
      const before = thread.relocated;
      if (input.key !== undefined && before?.key === input.key && hostOf(thread.checkout) === to)
        return {
          thread,
          moved: false,
          from: before.from,
          to: before.to,
          folders: [],
          session: before.session,
          ...(before.sessionNote === undefined ? {} : { sessionNote: before.sessionNote }),
          omitted: before.omitted ?? [],
        };
      const refusal = moveRefusal(thread, to);
      if (refusal !== undefined) return yield* refuse(refusal, threadId);
      const from = hostOf(thread.checkout);
      const fromName = nameOf(deps, from);
      const target = yield* connectionTo(to, `${toName} can't be reached`);
      if (target.stop.restore === undefined || !hostServes(target.hello, "wip-restore-ref"))
        return yield* refuse(
          `${toName} runs an older Gram that can't take a thread's work from another machine. Update it, then move it again.`,
          threadId,
        );
      const source = gone
        ? undefined
        : yield* connectionTo(from, `${fromName}, the machine it runs on, can't be reached`);
      if (source !== undefined && source.stop.keep === undefined)
        return yield* refuse(
          `${fromName} runs an older Gram that can't keep a thread's work for a move. Update it, then move it again.`,
          threadId,
        );

      const made: Array<Effect.Effect<void>> = [];
      let switched = false;
      let abandoned = false;
      const abandon = Effect.suspend(() => {
        if (switched || abandoned) return Effect.void;
        abandoned = true;
        return Effect.forEach(made.toReversed(), (undo) => undo, { discard: true });
      }).pipe(Effect.uninterruptible);

      let folders: ReadonlyArray<MovedFolder> = [];
      let rewrite: ((placed: Thread) => Thread) | undefined;
      let session: MovedSession = "rebuilt";
      let sessionNote: string | undefined;
      let omitted: ReadonlyArray<string> = [];

      const prepare = Effect.gen(function* () {
        const place = input.place === undefined ? undefined : yield* input.place;
        if (place !== undefined) made.push(place.giveUp);
        const kept = source === undefined ? lastKept(thread, from) : yield* keepNow(thread, from);
        const built: Array<{
          readonly kept: KeptFolder;
          readonly checkout: Checkout;
          readonly commit: string;
        }> = [];
        for (const each of kept) {
          const folder = yield* makeFolder(target, threadId, each);
          made.push(folder.remove);
          built.push({ kept: each, checkout: folder.checkout, commit: folder.commit });
        }
        const main = built[0]!;
        const ref = carriedRefOf(thread);
        if (typeof ref === "string") sessionNote = ref;
        else if (source === undefined)
          sessionNote = "the machine it ran on was gone, and its conversation's file with it";
        else {
          const there: CarriedSessionRef = { ...ref, cwd: main.checkout.path };
          made.push(
            target.sessionCarry?.drop({ ...there, threadId }).pipe(Effect.ignore) ?? Effect.void,
          );
          sessionNote = yield* carry(source, target, threadId, ref, there);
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
          "Files git ignores (installs, build output, local settings) and stashes stayed behind.",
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
                    owned.hostId === from && pathTo.has(owned.path)
                      ? { ...owned, path: pathTo.get(owned.path)!, hostId: to }
                      : owned,
                  ),
                }),
            ...(session === "rebuilt" && rest.agentSessionId !== undefined
              ? { agentSessionUnused: true }
              : {}),
            relocated,
          };
        };
        if (place?.handOver !== undefined)
          yield* place.handOver(
            built.flatMap((each) =>
              each.kept.branch === undefined
                ? []
                : [{ identity: each.kept.folder.cloneIdentity!, branch: each.kept.branch }],
            ),
          );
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
          Effect.tap(() =>
            Effect.sync(() => {
              switched = true;
            }),
          ),
          Effect.mapError((error) =>
            error instanceof InvalidState
              ? error.message === "the thread is at work"
                ? refuse(
                    "It is in the middle of a turn. Move it once the turn has ended.",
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
      const sourceKept =
        source === undefined
          ? `${fromName} couldn't be reached, so what it holds of the thread is still there.`
          : yield* release(placed, source, thread, from);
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

  const release = (
    placed: Thread,
    source: HostConnection,
    was: Thread,
    from: HostId,
  ): Effect.Effect<string | undefined> =>
    Effect.gen(function* () {
      const opened = yield* deps.runtimes.startSession(placed.id).pipe(
        Effect.as(undefined),
        Effect.catch((error) =>
          Effect.succeed(
            error instanceof InvalidState && /waits to be sent|archived/.test(error.message)
              ? undefined
              : cut(error.message),
          ),
        ),
      );
      if (opened !== undefined)
        return `Its session didn't open on the new machine (${opened}), so ${nameOf(deps, from)} still holds its folders.`;
      const left: Array<string> = [];
      for (const folder of foldersOf(was)) {
        if (folder.repoRoot === undefined) continue;
        yield* source.worktrees
          .remove({
            repoPath: folder.repoRoot,
            worktreeDir: folder.path,
            force: true,
            openCheckouts: [],
          })
          .pipe(
            Effect.timeout(TIDY_WITHIN),
            Effect.catch(() => Effect.sync(() => void left.push(folder.path))),
          );
      }
      const ref = carriedRefOf(was);
      if (typeof ref !== "string" && placed.relocated?.session === "carried")
        yield* (
          source.sessionCarry
            ?.drop({ ...ref, threadId: was.id })
            .pipe(Effect.timeout(TIDY_WITHIN), Effect.ignore) ?? Effect.void
        );
      return left.length === 0
        ? undefined
        : `${nameOf(deps, from)} still holds ${left.join(", ")}: it couldn't be removed there.`;
    }).pipe(Effect.catchCause(() => Effect.succeed<string | undefined>(undefined)));

  return { move };
};

export type WorkerMove = ReturnType<typeof makeWorkerMove>;
