import {
  AppToolError,
  effectiveCheckout,
  type HostId,
  hostOf,
  InvalidState,
  isLocalHost,
  LOCAL_HOST_ID,
  type Thread,
  ThreadId,
  type WorkerPlacement,
} from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import { defineAppTool } from "../app-tools/definition.ts";
import { OWNERS_DIFFER, type OwnerOf, sameOwner } from "../host/ownership.ts";
import { type MoveEnd, withOrigins } from "../host/move-end.ts";
import {
  handedPullRequestLine,
  type HandedPullRequest,
  handOverExpired,
  shownBranch,
  stillHandedUp,
  upHandOverFor,
} from "../host/move-up-pull-request.ts";
import { heldOf } from "../host/moved-folders.ts";
import { repositoryOfIdentity } from "../host/repos.ts";
import type { RemoteHostsShape } from "../host/remote-hosts.ts";
import {
  EXCLUSIVE_STAYS,
  makeWorkerMove,
  moveRefusal,
  movingRefusal,
  type MovePlace,
  type WorkerMoved,
} from "../host/worker-move.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import { machineNamedIn } from "./service/machine-named.ts";
import type { OrchestrationShape } from "./service/shape.ts";
import { orchestratorsMachine, workerMachine } from "./service/spawning.ts";
import { shownMachine, shownPath, shownRepo } from "./move-card-text.ts";
import { WorkerSandbox } from "./tool-inputs.ts";
import type { MovingPlace, WorkerAdmission } from "./worker-admission.ts";
import { givingBack } from "./worker-sandbox-plan.ts";
import { workerRepositories } from "./worker-repositories.ts";

const TOOL = "move_worker";
const fail = (message: string) => new AppToolError({ tool: TOOL, message });
const asInvalid = (error: AppToolError) => new InvalidState({ message: error.message });

/** Where an orchestrator's move goes, once its `sandbox` is resolved to a machine. */
export interface MoveWorkerTarget {
  readonly threadId: string;
  /** The machine it moves to, by name or id; left out, the orchestrator's own. */
  readonly machine?: string | undefined;
  /** Its place there as `sandbox` resolved it; none for a machine named outright. */
  readonly placement?: WorkerPlacement | undefined;
  /** The machine it runs on is lost or can't be asked: its work is as last kept. */
  readonly lost?: boolean | undefined;
  /** What makes a repeated call the same move. */
  readonly key: string;
  /** Moved though it can't push its pull request's branch from there (`withoutPush`). */
  readonly withoutPush?: true | undefined;
  /** Why it couldn't push its pull request's branch from there (`pushStaysOf`), as decided. */
  readonly stays?: PushStays | undefined;
  /**
   * The pull request's branch it hands over to the machine it moves to (`upHandOverFor`), as the
   * person's card names it: the move hands over only exactly this.
   */
  readonly handsUp?: HandedPullRequest | undefined;
  /** The call as the orchestrator made it, for the card's details of a move that hands nothing over. */
  readonly asked?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * Why a worker couldn't push its pull requests' branches from where it moves, in three voices;
 * decided before any machine is started for the move (`pushStaysOf`). Each pull request it follows
 * (`boundPr` unless merged, and every one of `extraPrs`) is paired with its folder in that
 * repository, and goes to a hosted machine, whose hosting server lets a machine push only the
 * branches it made or was handed. Up from this computer only the main folder's branch is handed,
 * and only when this computer can show it made and alone pushed it (`upHandOverOf`), or GitHub has
 * it as the head of the open pull request it follows (`upHandOverFor`), to a provider
 * that takes it (`sharing.movesUp`); from one of the provider's machines, every folder's branch
 * where the provider is told of moves (`sharing.moves`); from any other machine, none. A pull
 * request in a repository none of its folders is in is never let by.
 */
export interface PushStays {
  /** The orchestrator's: what it refuses, or with `withoutPush` what came of the move. */
  readonly said: string;
  /** The person's, on the move's card. */
  readonly card: string;
  /** The worker's own, in what it reads of the move (`ThreadRelocated.omitted`). */
  readonly note: string;
}

interface ListedMachine {
  readonly id: HostId;
  readonly name: string;
  readonly confirmed?: boolean | undefined;
  readonly kind?: string | undefined;
  readonly owner?: string | undefined;
  readonly onDemand?: "personal" | "thread" | "worker" | undefined;
  readonly via?: string | undefined;
}

/** What the planner of a spawn's `sandbox` gives a move: the machine, and how it is brought up. */
export interface MovePlanner {
  (
    caller: ThreadId,
    input: {
      readonly title: string;
      readonly feature: string;
      readonly project: string;
      readonly clientRequestId?: string | undefined;
      readonly chosen?: Thread["model"] | undefined;
      readonly machine?: string | undefined;
      readonly repositories?: Effect.Effect<ReadonlyArray<string | undefined>> | undefined;
    },
    given: WorkerSandbox | undefined,
  ): Effect.Effect<
    | {
        readonly name: string;
        readonly givesBack: boolean;
        readonly prepare: MovePrepare;
        readonly placement: WorkerPlacement;
      }
    | undefined,
    AppToolError
  >;
  readonly byName: (machine: string | undefined) => { readonly prepare: MovePrepare } | undefined;
  readonly admission: Pick<WorkerAdmission, "moving" | "takes" | "handOver">;
  /** The picks a workers' machine was asked with, by its name; none for any other machine. */
  readonly picksOf: (machine: string) => Readonly<Record<string, string>> | undefined;
}
type MovePrepare = Effect.Effect<
  { readonly abandon?: Effect.Effect<void> | undefined },
  AppToolError,
  Scope.Scope
>;

export interface MoveWorkerDeps {
  readonly orchestration: Pick<OrchestrationShape, "authorityOf" | "isDelegated" | "checkSend">;
  readonly store: Pick<ThreadStore["Service"], "getThread" | "listThreads" | "listProjects">;
  /** This computer as a move's end; left out, a move to or from it is refused. */
  readonly local?: MoveEnd | undefined;
  readonly runtimes: Pick<
    ThreadRuntimesShape,
    "relocate" | "startSession" | "status" | "updateThread" | "sendNotice"
  >;
  readonly joined: () => ReadonlyArray<ListedMachine>;
  readonly ownerOf: OwnerOf;
  readonly headless: boolean;
  readonly planner: MovePlanner;
  /**
   * The wall clock the full rescan of what is owed goes by (`RESCAN_OWED_MS`); `Date.now` unless
   * given. Not the runtime's clock: a test that moves that one on by days would have every
   * thread read hundreds of times in one step.
   */
  readonly now?: () => number;
  /**
   * The joined machines' connections (`RemoteHosts`), taken when the tools are built: a tool call
   * runs with none of the server's services, so it can't look them up. Left out, nothing moves.
   */
  readonly hosts?:
    | Pick<RemoteHostsShape, "connection" | "machines" | "stops" | "list" | "states">
    | undefined;
}

/**
 * The card's details: for a move that hands a pull request's branch over, only values Gram read
 * itself (the worker's id, the repository, the number and the branch), never the call's words;
 * for any other, the call as made.
 */
export const moveCardDetails = (target: MoveWorkerTarget): Readonly<Record<string, unknown>> =>
  target.handsUp === undefined
    ? (target.asked ?? { threadId: target.threadId })
    : {
        worker: target.threadId,
        repository: target.handsUp.repository,
        pullRequest: target.handsUp.pullRequest,
        branch: target.handsUp.branch,
        ...(target.withoutPush === true ? { withoutPush: true } : {}),
      };

/** What the orchestrator reads of a move that went through. */
export const movedResult = (moved: WorkerMoved) => ({
  threadId: moved.thread.id,
  moved: moved.moved,
  from: moved.from,
  to: moved.to,
  session: moved.session,
  ...(moved.sessionNote === undefined ? {} : { sessionNote: moved.sessionNote }),
  folders: moved.folders.map((folder) => ({
    path: folder.to,
    commit: folder.commit,
    kept: folder.kept,
    ...(folder.savedAt === undefined ? {} : { savedAt: new Date(folder.savedAt).toISOString() }),
  })),
  omitted: moved.omitted,
  ...(moved.sourceKept === undefined ? {} : { sourceKept: moved.sourceKept }),
});

const UNTOLD =
  "Its machines' provider isn't told of moves, so its branches stay with the machine it left: a push to them from the new machine may be refused. If it is, have it push a branch of its own and open a pull request from that.";

const FROM_HERE =
  "Its branch was pushed from this computer with the user's own git sign-in, so a hosted machine may be refused a push to it. If it is, have it push a branch of its own and open a pull request from that.";

const READS = "The workers on a machine can read each other's files.";
const heldHere = (thread: Thread) =>
  heldOf(thread)
    .filter((held) => isLocalHost({ hostId: held.fromHost }))
    .flatMap((held) => held.folders.map((folder) => folder.cwd));
const listed = (paths: ReadonlyArray<string>) =>
  paths.length === 1
    ? `Its folder here, ${paths[0]}, is`
    : `Its folders here, ${paths.join(", ")}, are`;
const leavingHere = (paths: ReadonlyArray<string>, to: string) =>
  `Its conversation and the files git doesn't ignore go to ${to}, and to a hidden ref at the repository's remote. ${listed(paths)} removed once its session is open on ${to}, if unchanged since they were kept, and the files git ignores in them go with them. Its conversation file here stays.`;
const heldHereLine = (paths: ReadonlyArray<string>) =>
  `${listed(paths)} what an earlier move left here: kept until its session is open here, then removed with the files git ignores in them, if unchanged since they were kept.`;
const LANDING_HERE =
  "Its folder here is made in its project's own clone, under .worktrees, and works with your own git sign-in. It arrives untrusted until you trust it: its sessions open without the folder's own hooks, allow rules and MCP servers.";

const NO_LOCAL_CHECK =
  "this Gram runs no work on its own computer, so its pull request's branch couldn't be checked again";

const placeFrom = (place: MovingPlace): MovePlace => ({
  placement: place.placement,
  giveUp: place.giveUp,
  ...(place.movedFrom === undefined ? {} : { movedFrom: place.movedFrom }),
  ...(place.movedUp === undefined ? {} : { movedUp: place.movedUp }),
  ...(place.movedUpPullRequests === undefined
    ? {}
    : { movedUpPullRequests: place.movedUpPullRequests }),
});

const pushNote = (thread: Thread): string | undefined => {
  const owed = thread.relocated?.handOver;
  if (thread.relocated?.handedNone === true)
    return "Its machines' provider moved none of its branches to the new machine: a branch it pushed from the old one may be refused from here. If it is, have it push a branch of its own and open a pull request from that.";
  if (owed === undefined) return undefined;
  return owed.failed === undefined
    ? "Its machines' provider hasn't confirmed that its branches went with it. It is asked again every few minutes; until then a push from the new machine may be refused."
    : `Its machines' provider didn't hand its branches to the new machine (${owed.failed}), so a push to them from there is refused: have it push a branch of its own and open a pull request from that.`;
};

/**
 * `move_worker` and what decides it: an orchestrator's own worker, to a machine its spawns could
 * be placed on, by the same placement decision as a spawn (`worker-admission.ts`), moved with its
 * work by `host/worker-move.ts`.
 */
/**
 * How often every thread is read again for what it owes (`settleOwed`). Between two such reads
 * only the threads this server's own moves made owe are looked at; the full read is what finds a
 * debt written any other way (another server on the same store, a record put back).
 */
export const RESCAN_OWED_MS = 30 * 60_000;
/** How often a thread that still owes is looked at again. */
export const SETTLE_OWED_MS = 2 * 60_000;

export const makeMoveWorker = (deps: MoveWorkerDeps) => {
  const { orchestration, store, joined, planner } = deps;
  const confirmed = () => joined().filter((each) => each.confirmed !== false);
  const hosted = (hostId: HostId | undefined) =>
    hostId !== undefined && confirmed().find((each) => each.id === hostId)?.kind === "provisioned";
  const nameOf = (hostId: HostId | undefined) =>
    hostId === undefined
      ? "this computer"
      : (confirmed().find((each) => each.id === hostId)?.name ?? hostId);

  const destination = (caller: Thread, named: string | undefined) =>
    Effect.gen(function* () {
      const own = orchestratorsMachine(caller);
      const found = named === undefined ? undefined : machineNamedIn(confirmed(), named);
      if (found?.kind === "refused") return yield* fail(found.message);
      const record =
        found === undefined
          ? undefined
          : found.kind === "here"
            ? ("here" as const)
            : (confirmed().find((each) => each.id === found.id) ?? { id: found.id });
      const placed = workerMachine(record, {
        own,
        ownOwner: own === undefined ? undefined : deps.ownerOf(own),
        headless: deps.headless,
      });
      if ("error" in placed) return yield* fail(placed.error);
      if (!sameOwner(deps.ownerOf, effectiveCheckout(caller), { hostId: placed.hostId }))
        return yield* fail(OWNERS_DIFFER);
      return placed.hostId;
    });

  const joinedNow = (named: string | undefined) =>
    named === undefined || machineNamedIn(confirmed(), named).kind !== "refused";

  const workerOf = (callerId: ThreadId, threadId: string) =>
    Effect.gen(function* () {
      const authority = yield* orchestration.authorityOf(callerId);
      if (authority === undefined)
        return yield* fail("Only a workspace's orchestrator moves a worker.");
      const worker = yield* store
        .getThread(ThreadId.make(threadId))
        .pipe(Effect.mapError(() => fail(`There is no thread ${threadId}.`)));
      if (worker.id === callerId || !(yield* orchestration.isDelegated(callerId, worker.id)))
        return yield* fail(`${threadId} isn't one of your workers, so it isn't yours to move.`);
      return { caller: authority.thread, worker };
    });

  const targetOf = (callerId: ThreadId, target: MoveWorkerTarget) =>
    Effect.gen(function* () {
      const { caller, worker } = yield* workerOf(callerId, target.threadId);
      return { caller, worker, to: yield* destination(caller, target.machine) };
    });

  const pushStaysOf = (
    callerId: ThreadId,
    worker: Thread,
    to: { readonly hostId?: HostId | undefined; readonly placement?: WorkerPlacement | undefined },
  ): Effect.Effect<{ readonly stays?: PushStays; readonly handsUp?: HandedPullRequest }> =>
    Effect.gen(function* () {
      const prs = [
        ...(worker.boundPr === undefined || worker.completedReason === "prMerged"
          ? []
          : [worker.boundPr]),
        ...(worker.extraPrs ?? []),
      ];
      if (prs.length === 0) return {};
      const there =
        to.hostId === undefined ? undefined : confirmed().find((each) => each.id === to.hostId);
      const workers = to.placement !== undefined || there?.onDemand === "worker";
      if (!workers && there?.kind !== "provisioned") return {};
      const known = withOrigins(
        worker,
        yield* store.listProjects.pipe(Effect.orElseSucceed(() => [])),
      );
      const folders = [known.checkout, ...(known.extraCheckouts ?? [])];
      const folderOf = (repo: string) =>
        folders.find((folder) => {
          const at =
            folder.cloneIdentity === undefined
              ? undefined
              : repositoryOfIdentity(folder.cloneIdentity);
          return at !== undefined && at.endsWith(`/${repo.toLowerCase()}`);
        });
      const owned = prs.map((pr) => ({ pr, folder: folderOf(pr.repo) }));
      const taken = workers
        ? yield* planner.admission.takes(callerId, worker)
        : { up: false, pullRequests: false, from: false };
      const here = isLocalHost(worker.checkout);
      const fromName = here
        ? "this computer"
        : shownMachine(nameOf(hostOf(worker.checkout)), "the machine it is on");
      const main =
        here && taken.up && deps.local !== undefined
          ? yield* upHandOverFor(
              deps.local,
              known,
              known.checkout,
              fromName,
              taken.pullRequests === true,
            )
          : {};
      const mainNamed = main.handOver !== undefined;
      const handsUp = main.pullRequest === undefined ? {} : { handsUp: main.pullRequest };
      const stuck = owned.filter(({ folder }) =>
        here
          ? !(mainNamed && folder?.path === known.checkout.path)
          : !(taken.from && folder !== undefined),
      );
      if (stuck.length === 0) return handsUp;
      const reasonOf = (folder: (typeof folders)[number] | undefined) =>
        folder === undefined
          ? "none of its folders is in that repository, so Gram can't tell which branch it is"
          : here
            ? !taken.up
              ? "its hosting server isn't told which branch a worker brings from this computer"
              : folder.path === known.checkout.path
                ? (main.why ??
                  "this computer couldn't show that it made that branch for this worker and alone pushed it")
                : "only the branch of its main folder goes up with a worker, never one in another repository"
            : hosted(hostOf(worker.checkout))
              ? `its hosting server isn't told of this move, so the branch stays with ${fromName}`
              : `it was pushed from ${fromName} with that machine's own git sign-in`;
      const named = stuck.map(
        ({ pr, folder }) =>
          `${shownBranch(folder?.branch)} (${shownRepo(pr.repo)}#${pr.number}): ${reasonOf(folder)}`,
      );
      const toName = shownMachine(there?.name ?? "", "a hosted machine");
      const list = named.join("; ");
      const stays: PushStays = {
        said: `${main.pullRequest === undefined ? `“${worker.title}”` : `Worker ${worker.id}`} couldn't push its pull requests' branches from ${toName}, as a hosted machine pushes only branches it made or was handed: ${list}. Leave it where it is while it still has to push there, or move it once it doesn't. To move it anyway, give withoutPush: true; from there it can only push a branch of its own and open a new pull request, or be moved back to ${fromName} to push.`,
        card: `It won't be able to push from ${toName}: ${list}.`,
        note: `You can't push these from here, as this machine's hosting server refuses them: ${list}. To push to those pull requests, ask your orchestrator to move you back to ${fromName}; don't look for a way round the refusal.`,
      };
      return { stays, ...handsUp };
    }).pipe(Effect.catchCause(() => Effect.succeed({})));

  const isolationOf = (hostId: HostId | undefined, placement: WorkerPlacement | undefined) =>
    placement?.picks?.["isolation"] ??
    (hostId === undefined ? undefined : planner.picksOf(nameOf(hostId))?.["isolation"]);

  const needsApproval = (callerId: ThreadId, target: MoveWorkerTarget) =>
    targetOf(callerId, target).pipe(
      Effect.map(({ worker, to }) => {
        const from = hostOf(worker.checkout);
        return (
          target.handsUp !== undefined ||
          !(
            hosted(from) &&
            hosted(to) &&
            isolationOf(from, worker.spawnedBy?.placement) === isolationOf(to, target.placement)
          )
        );
      }),
      Effect.catchCause(() => Effect.succeed(true)),
    );

  const describe = (callerId: ThreadId, target: MoveWorkerTarget) =>
    workerOf(callerId, target.threadId).pipe(
      Effect.flatMap(({ caller, worker }) =>
        destination(caller, target.machine).pipe(
          Effect.map((hostId) => ({ to: nameOf(hostId), down: hostId === undefined })),
          Effect.orElseSucceed(() => ({
            to: `a new machine${target.machine === undefined || target.handsUp !== undefined ? "" : ` (${target.machine})`}`,
            down: false,
          })),
          Effect.map(({ to: named, down }) => {
            const { handsUp } = target;
            const to = handsUp === undefined ? named : shownMachine(named, "a new machine");
            const from = nameOf(hostOf(worker.checkout));
            return [
              ...(handsUp === undefined ? [] : [handedPullRequestLine(handsUp, to)]),
              handsUp === undefined
                ? `Move “${worker.title}” from ${from} to ${to}, with its conversation and its uncommitted work.`
                : `Move worker ${worker.id} from ${shownMachine(from, "the machine it is on")} to ${to}, with its conversation and its uncommitted work.`,
              ...(isLocalHost(worker.checkout)
                ? [
                    leavingHere(
                      [worker.checkout, ...(worker.extraCheckouts ?? [])]
                        .filter((folder) => isLocalHost(folder))
                        .map((folder) => shownPath(folder.path)),
                      to,
                    ),
                  ]
                : []),
              ...(down ? [LANDING_HERE] : []),
              ...(down && heldHere(worker).length > 0 ? [heldHereLine(heldHere(worker))] : []),
              ...(target.stays === undefined ? [] : [target.stays.card]),
              READS,
            ].join(" ");
          }),
        ),
      ),
      Effect.catchCause(() => Effect.succeed("Move a worker to another machine")),
    );

  const tellFailed = (thread: Thread, afterMove: boolean) =>
    Effect.gen(function* () {
      const moved = thread.relocated;
      if (moved === undefined) return;
      const branches = (moved.handOver?.branches ?? []).map((each) => shownBranch(each.branch));
      const to = shownMachine(moved.to, "the machine it moved to");
      const from = shownMachine(moved.from, "the machine it came from");
      const what = `${branches.length === 0 ? "Its branches weren't" : `${branches.join(", ")} wasn't`} handed over to ${to}, so a push to it from there is refused.`;
      const key = `move-hand-over-failed:${moved.at}`;
      yield* deps.runtimes
        .sendNotice(thread.id, key, {
          text: `${what} To push it, ask your orchestrator to move you back to ${from}; otherwise push a branch of your own and open a pull request from that. Don't look for a way round the refusal.`,
          author: "server",
          wordsFrom: [],
        })
        .pipe(Effect.ignore);
      const caller = thread.spawnedBy?.threadId;
      if (!afterMove || caller === undefined) return;
      yield* deps.runtimes
        .sendNotice(caller, key, {
          text: `Your worker ${thread.id}: ${what} Move it back to ${from} to push it, or have it push a branch of its own and open a pull request from that.`,
          author: "server",
          wordsFrom: [],
        })
        .pipe(Effect.ignore);
    });

  const settle = (thread: Thread, afterMove = false): Effect.Effect<void> =>
    Effect.gen(function* () {
      const moved = thread.relocated;
      if (moved?.handOver === undefined || moved.handOver.failed !== undefined) return;
      const local = deps.local;
      const clock = (deps.now ?? Date.now)();
      const expired = handOverExpired(moved.handOver, moved.at, clock);
      const outcome =
        expired !== undefined
          ? { refused: expired }
          : yield* planner.admission.handOver(thread, (owed) =>
              local === undefined
                ? Effect.succeed({ refused: NO_LOCAL_CHECK })
                : stillHandedUp(local, owed, moved.at, clock),
            );
      if (outcome === "unknown") return;
      yield* deps.runtimes.updateThread(thread.id, (now) => {
        if (now.relocated?.handOver === undefined || now.relocated.at !== moved.at) return now;
        const { handOver, ...rest } = now.relocated;
        return {
          ...now,
          relocated:
            outcome === "done"
              ? rest
              : outcome === "none"
                ? { ...rest, handedNone: true as const }
                : { ...rest, handOver: { ...handOver, failed: outcome.refused.slice(0, 400) } },
        };
      });
      if (typeof outcome === "object") yield* tellFailed(thread, afterMove);
    }).pipe(Effect.catchCause(() => Effect.void));

  const { hosts, local } = deps;
  const moverOf = Effect.sync(() =>
    hosts === undefined
      ? undefined
      : makeWorkerMove({ hosts, store, runtimes: deps.runtimes, local }),
  );

  const owing = new Set<ThreadId>();
  let scanned: number | undefined;
  const settleOwed: Effect.Effect<void> = Effect.gen(function* () {
    const now = (deps.now ?? Date.now)();
    if (scanned === undefined || now - scanned >= RESCAN_OWED_MS) {
      scanned = now;
      for (const thread of yield* store.listThreads)
        if (thread.relocated?.handOver !== undefined || thread.relocated?.sourceHeld !== undefined)
          owing.add(thread.id);
    }
    if (owing.size === 0) return;
    const mover = yield* moverOf;
    for (const id of owing) {
      const thread = yield* store.getThread(id).pipe(Effect.option);
      if (thread._tag === "None") {
        owing.delete(id);
        continue;
      }
      if (thread.value.relocated?.handOver !== undefined) yield* settle(thread.value, true);
      if (thread.value.relocated?.sourceHeld !== undefined)
        yield* mover?.release(id) ?? Effect.void;
      const after = yield* store.getThread(id).pipe(Effect.option);
      const owes =
        after._tag === "Some" &&
        (after.value.relocated?.sourceHeld !== undefined ||
          (after.value.relocated?.handOver !== undefined &&
            after.value.relocated.handOver.failed === undefined));
      if (!owes) owing.delete(id);
    }
  }).pipe(Effect.catchCause(() => Effect.void));

  let wake = Deferred.makeUnsafe<void>();
  const lookNow = () => {
    Deferred.doneUnsafe(wake, Effect.void);
    wake = Deferred.makeUnsafe<void>();
  };
  const settleLoop: Effect.Effect<never> = Effect.forever(
    Effect.gen(function* () {
      const woken = wake;
      yield* settleOwed;
      yield* Effect.raceFirst(
        Effect.sleep(owing.size > 0 ? SETTLE_OWED_MS : RESCAN_OWED_MS),
        Deferred.await(woken),
      );
    }),
  );

  const readyToMove = (callerId: ThreadId, target: MoveWorkerTarget, landed: boolean) =>
    Effect.gen(function* () {
      const { caller, worker } = yield* workerOf(callerId, target.threadId);
      yield* orchestration.checkSend(callerId, worker.id);
      if (
        worker.spawnedBy?.placement?.packing === "exclusive" &&
        target.placement?.packing !== "exclusive"
      )
        return yield* fail(EXCLUSIVE_STAYS);
      const mover = yield* moverOf;
      if (mover === undefined)
        return yield* fail("This Gram has no other machines, so there is nowhere to move it.");
      const thread = withOrigins(
        worker,
        yield* store.listProjects.pipe(Effect.orElseSucceed(() => [])),
      );
      const to = landed ? yield* destination(caller, target.machine) : undefined;
      const refused = landed ? moveRefusal(thread, to ?? LOCAL_HOST_ID) : movingRefusal(thread);
      if (refused !== undefined) return yield* fail(refused);
      return { caller, worker, to, mover };
    });

  const move = (callerId: ThreadId, target: MoveWorkerTarget) =>
    Effect.gen(function* () {
      const { caller, worker, to, mover } = yield* readyToMove(callerId, target, true);
      const there = to ?? LOCAL_HOST_ID;
      let untold = false;
      let up = false;
      const moved = yield* mover
        .move({
          threadId: worker.id,
          to: there,
          key: target.key,
          ...(target.lost === true ? { source: "gone" as const } : {}),
          ...(target.stays === undefined ? {} : { pushStays: target.stays.note }),
          ...(target.handsUp === undefined ? {} : { approvedUp: target.handsUp }),
          place: planner.admission.moving(caller.id, worker, to, target.placement).pipe(
            Effect.tap((place) =>
              Effect.sync(() => {
                untold = place.untold === true;
                up = place.movedUp === true;
              }),
            ),
            Effect.map(placeFrom),
            Effect.mapError(asInvalid),
          ),
          settle: (thread) => settle(thread),
        })
        .pipe(Effect.mapError((error) => fail(error.message)));
      owing.add(worker.id);
      lookNow();
      const now = yield* store.getThread(worker.id).pipe(Effect.orElseSucceed(() => worker));
      const fromHere =
        isLocalHost(worker.checkout) &&
        hosted(there) &&
        (!up || moved.thread.relocated?.handOver === undefined);
      const push =
        moved.moved && target.stays !== undefined
          ? target.stays.said
          : moved.moved && fromHere
            ? FROM_HERE
            : moved.moved && untold
              ? UNTOLD
              : pushNote(now);
      return { ...moved, ...(push === undefined ? {} : { push }) };
    });

  const plans = new WeakMap<object, MovePrepare>();
  const tool = defineAppTool({
    descriptor: {
      name: TOOL,
      class: "crossThread",
      description:
        "Move your worker to another machine with its conversation, branch, PR, uncommitted work. `machine` names it, or `sandbox` as in spawn_worker. Refused mid-turn or where it couldn't push its PRs unless `withoutPush: true`. `lost: true` if its machine is gone: work as last saved. Its result says what didn't come.",
    },
    audience: ["orchestrator"],
    input: Schema.Struct({
      threadId: Schema.NonEmptyString,
      machine: Schema.optionalKey(Schema.NonEmptyString),
      sandbox: Schema.optionalKey(WorkerSandbox),
      lost: Schema.optionalKey(Schema.Boolean),
      withoutPush: Schema.optionalKey(Schema.Boolean),
      clientRequestId: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(100))),
    }),
    resolve: (caller, { sandbox, clientRequestId, withoutPush, ...asked }) =>
      Effect.gen(function* () {
        if (sandbox !== undefined && asked.machine !== undefined)
          return yield* fail("Give machine or sandbox, not both.");
        if (sandbox === undefined && asked.machine === undefined)
          return yield* fail(
            "Say where it moves to: machine names a machine, sandbox asks for one.",
          );
        const { worker } = yield* workerOf(caller, asked.threadId);
        const key = `move:${worker.id}:${clientRequestId ?? String(worker.relocated?.at ?? 0)}`;
        const placed = yield* planner(
          caller,
          {
            title: worker.title,
            feature: worker.spawnedBy?.feature ?? "",
            project: worker.projectId,
            clientRequestId: key,
            chosen: worker.model,
            machine: asked.machine,
            repositories: Effect.map(store.listProjects, (projects) =>
              workerRepositories(worker, projects),
            ).pipe(Effect.orElseSucceed((): ReadonlyArray<string | undefined> => [])),
          },
          sandbox,
        ).pipe(Effect.mapError((error) => fail(error.message)));
        const named =
          asked.machine !== undefined
            ? yield* targetOf(caller, {
                threadId: asked.threadId,
                machine: asked.machine,
                key,
              }).pipe(
                Effect.map(({ to }) => to),
                Effect.orElseSucceed(() => undefined),
              )
            : undefined;
        const { stays, handsUp } = yield* pushStaysOf(caller, worker, {
          hostId: named,
          placement: placed?.placement,
        });
        if (stays !== undefined && withoutPush !== true) return yield* fail(stays.said);
        const resolved: MoveWorkerTarget = {
          threadId: asked.threadId,
          key,
          ...(asked.lost === true ? { lost: true } : {}),
          ...(placed === undefined
            ? asked.machine === undefined
              ? {}
              : { machine: asked.machine }
            : { machine: placed.name, placement: placed.placement }),
          ...(withoutPush === true ? { withoutPush: true as const } : {}),
          ...(stays === undefined ? {} : { stays }),
          ...(handsUp === undefined ? {} : { handsUp }),
          asked: {
            ...asked,
            ...(sandbox === undefined ? {} : { sandbox }),
            ...(withoutPush === undefined ? {} : { withoutPush }),
            ...(clientRequestId === undefined ? {} : { clientRequestId }),
          },
        };
        if (placed !== undefined) plans.set(resolved, placed.prepare);
        return resolved;
      }),
    needsApproval: (caller, _input, resolved) => needsApproval(caller, resolved),
    describe: (caller, resolved) => describe(caller, resolved),
    cardDetails: moveCardDetails,
    title: () => Effect.succeed("Move this worker to another machine?"),
    handle: (caller, target) =>
      Effect.gen(function* () {
        const prepare = plans.get(target) ?? planner.byName(target.machine)?.prepare;
        plans.delete(target);
        if (prepare !== undefined) yield* readyToMove(caller, target, joinedNow(target.machine));
        const prepared = prepare === undefined ? undefined : yield* prepare;
        const giveBack = (reason: string) => givingBack(prepared, reason);
        return yield* move(caller, target).pipe(
          Effect.map((moved) => ({
            ...movedResult(moved),
            ...(moved.push === undefined ? {} : { push: moved.push }),
          })),
          Effect.tapError((error) => giveBack(`the move failed: ${error.message}`)),
          Effect.onInterrupt(() => giveBack("the move was interrupted")),
        );
      }).pipe(Effect.scoped),
  });

  return { tool, move, needsApproval, describe, settle, settleOwed, settleLoop };
};
