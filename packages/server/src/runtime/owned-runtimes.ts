import {
  hostOf,
  InvalidState,
  type RequestAnswer,
  type ThreadId,
  ThreadNotFound,
  workerModeWithin,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import {
  admitThread,
  keepsOwner,
  answerAdmission,
  currentCaller,
  asAMembersAnswer,
  mayPlaceAwaited,
  mayReachThread,
  MOVE_CHANGES_OWNER,
  sameOwner,
  NOT_YOUR_MACHINE,
  type OwnerOf,
} from "../host/ownership.ts";
import {
  mayActOnThread,
  NOT_YOUR_WORKSPACE,
  type ThreadsAndWorkspaces,
} from "../host/workspace-owner.ts";
import { ActingPerson } from "../embedding/person.ts";
import type { ThreadRuntimesShape } from "./thread-runtimes-shape.ts";

const orAbsent = (threadId: ThreadId) => (ok: boolean) =>
  ok ? Effect.void : Effect.fail(new ThreadNotFound({ threadId }));

export const ownedRuntimes = (
  runtimes: ThreadRuntimesShape,
  store: ThreadsAndWorkspaces,
  ownerOf: OwnerOf,
): ThreadRuntimesShape => {
  const { getThread } = store;
  const mayAct = (threadId: ThreadId) => mayActOnThread(store, threadId);
  const admit = (threadId: ThreadId) =>
    Effect.andThen(
      admitThread(getThread, ownerOf, threadId),
      Effect.flatMap(mayAct(threadId), (ok) =>
        ok ? Effect.void : Effect.fail(new InvalidState({ message: NOT_YOUR_WORKSPACE, threadId })),
      ),
    );
  const stoppable = (threadId: ThreadId) =>
    Effect.flatMap(mayReachThread(getThread, ownerOf, threadId), orAbsent(threadId));
  const admitOrAbsent = (threadId: ThreadId) =>
    Effect.andThen(stoppable(threadId), Effect.flatMap(mayAct(threadId), orAbsent(threadId)));
  const admission = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const how = yield* answerAdmission(getThread, ownerOf, threadId);
      if (how !== "owner" || (yield* mayAct(threadId))) return how;
      return (yield* ActingPerson) === undefined ? undefined : "member";
    });
  const sharedOfWorker = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const thread = yield* getThread(threadId);
      if (thread.spawnedBy === undefined || thread.workspaceId === undefined) return undefined;
      return (yield* store.getWorkspace(thread.workspaceId)).shared;
    }).pipe(Effect.orElseSucceed(() => undefined));
  const asTaken = (threadId: ThreadId, how: "owner" | "member", given: RequestAnswer) =>
    Effect.gen(function* () {
      const answer = how === "member" ? asAMembersAnswer(given) : given;
      if (answer.kind !== "plan" || answer.decision !== "approve") return answer;
      const limit = (yield* sharedOfWorker(threadId))?.limits.workerMode;
      return limit === undefined
        ? answer
        : { ...answer, mode: workerModeWithin(answer.mode ?? "acceptEdits", limit) };
    });
  return {
    ...runtimes,
    sideChats: {
      ...runtimes.sideChats,
      ask: (threadId, question) =>
        Effect.andThen(admit(threadId), runtimes.sideChats.ask(threadId, question)),
      stop: (threadId) =>
        Effect.andThen(admitOrAbsent(threadId), runtimes.sideChats.stop(threadId)),
      clear: (threadId) =>
        Effect.andThen(admitOrAbsent(threadId), runtimes.sideChats.clear(threadId)),
    },
    send: (threadId, ...rest) => Effect.andThen(admit(threadId), runtimes.send(threadId, ...rest)),
    sendOrJoin: (threadId, ...rest) =>
      Effect.andThen(admit(threadId), runtimes.sendOrJoin(threadId, ...rest)),
    steer: (threadId, ...rest) =>
      Effect.andThen(admit(threadId), runtimes.steer(threadId, ...rest)),
    sendNotice: (threadId, ...rest) =>
      Effect.andThen(admit(threadId), runtimes.sendNotice(threadId, ...rest)),
    requestSystemDelivery: (threadId, ...rest) =>
      Effect.andThen(admitOrAbsent(threadId), runtimes.requestSystemDelivery(threadId, ...rest)),
    moveCheckout: (threadId, checkout) =>
      Effect.gen(function* () {
        yield* admitOrAbsent(threadId);
        const thread = yield* getThread(threadId).pipe(Effect.orElseSucceed(() => undefined));
        if (thread !== undefined && !keepsOwner(ownerOf, thread, checkout))
          return yield* Effect.die(new InvalidState({ message: MOVE_CHANGES_OWNER, threadId }));
        return yield* runtimes.moveCheckout(threadId, checkout);
      }),
    relocate: (threadId, plan) =>
      Effect.gen(function* () {
        yield* admitOrAbsent(threadId);
        const thread = yield* getThread(threadId).pipe(Effect.orElseSucceed(() => undefined));
        const keeps = (checkout: typeof plan.from) =>
          thread?.awaitingMachine === undefined
            ? sameOwner(ownerOf, plan.from, checkout)
            : mayPlaceAwaited(ownerOf, thread, hostOf(checkout));
        return yield* runtimes.relocate(threadId, {
          ...plan,
          prepare: Effect.flatMap(plan.prepare, (checkout) =>
            keeps(checkout)
              ? Effect.succeed(checkout)
              : Effect.die(new InvalidState({ message: MOVE_CHANGES_OWNER, threadId })),
          ),
        });
      }),
    branchPoint: (threadId, ...rest) =>
      Effect.andThen(admit(threadId), runtimes.branchPoint(threadId, ...rest)),
    branch: (point, options) =>
      Effect.andThen(admit(point.thread.id), runtimes.branch(point, options)),
    rewindPoint: (threadId, messageId) =>
      Effect.andThen(admit(threadId), runtimes.rewindPoint(threadId, messageId)),
    rewindTo: (point, files) =>
      Effect.andThen(admit(point.thread.id), runtimes.rewindTo(point, files)),
    updateThread: (threadId, ...rest) =>
      Effect.andThen(admitOrAbsent(threadId), runtimes.updateThread(threadId, ...rest)),
    addDirectories: (threadId, ...rest) =>
      Effect.andThen(admitOrAbsent(threadId), runtimes.addDirectories(threadId, ...rest)),
    reloadSession: (threadId) =>
      Effect.andThen(admitOrAbsent(threadId), runtimes.reloadSession(threadId)),
    setCurrentCheckout: (threadId, ...rest) =>
      Effect.andThen(admitOrAbsent(threadId), runtimes.setCurrentCheckout(threadId, ...rest)),
    editQueued: (threadId, ...rest) =>
      Effect.andThen(admitOrAbsent(threadId), runtimes.editQueued(threadId, ...rest)),
    removeQueued: (threadId, ...rest) =>
      Effect.andThen(admitOrAbsent(threadId), runtimes.removeQueued(threadId, ...rest)),
    withdrawUnsent: (threadId, ...rest) =>
      Effect.andThen(admitOrAbsent(threadId), runtimes.withdrawUnsent(threadId, ...rest)),
    markCompleted: (threadId, ...rest) =>
      Effect.andThen(admitOrAbsent(threadId), runtimes.markCompleted(threadId, ...rest)),
    interrupt: (threadId, options) =>
      Effect.andThen(stoppable(threadId), runtimes.interrupt(threadId, options)),
    stopAtToolBoundary: (threadId) =>
      Effect.andThen(admitOrAbsent(threadId), runtimes.stopAtToolBoundary(threadId)),
    respond: (threadId, requestId, answer, shown) =>
      Effect.flatMap(admission(threadId), (how) =>
        how === undefined
          ? Effect.fail(new InvalidState({ message: NOT_YOUR_MACHINE, threadId }))
          : Effect.flatMap(asTaken(threadId, how, answer), (taken) =>
              runtimes.respond(threadId, requestId, taken, shown),
            ),
      ),
    respondMany: (answers) =>
      Effect.gen(function* () {
        const reachable: Array<boolean> = [];
        const taken: Array<(typeof answers)[number]> = [];
        for (const each of answers) {
          const how = yield* admission(each.threadId);
          reachable.push(how !== undefined);
          if (how !== undefined)
            taken.push({ ...each, answer: yield* asTaken(each.threadId, how, each.answer) });
        }
        const given = taken.length === 0 ? [] : yield* runtimes.respondMany(taken);
        let next = 0;
        return answers.map((each, index) =>
          reachable[index]
            ? (given[next++] ?? { threadId: each.threadId, requestId: each.requestId, ok: false })
            : {
                threadId: each.threadId,
                requestId: each.requestId,
                ok: false,
                error: NOT_YOUR_MACHINE,
              },
        );
      }),
    stopTask: (threadId, ...rest) =>
      Effect.andThen(admit(threadId), runtimes.stopTask(threadId, ...rest)),
    setMode: (threadId, mode) =>
      Effect.gen(function* () {
        yield* admit(threadId);
        const shared =
          (yield* currentCaller) === undefined ? undefined : yield* sharedOfWorker(threadId);
        if (shared !== undefined && workerModeWithin(mode, shared.limits.workerMode) !== mode)
          return yield* new InvalidState({
            message: `The shared project “${shared.name}” limits the mode workers run in here, and that one goes past it.`,
            threadId,
          });
        return yield* runtimes.setMode(threadId, mode);
      }),
    setModel: (threadId, ...rest) =>
      Effect.andThen(admit(threadId), runtimes.setModel(threadId, ...rest)),
    close: (threadId, ...rest) =>
      Effect.andThen(admit(threadId), runtimes.close(threadId, ...rest)),
    reorderQueue: (threadId, ...rest) =>
      Effect.andThen(admit(threadId), runtimes.reorderQueue(threadId, ...rest)),
    steerQueued: (threadId, ...rest) =>
      Effect.andThen(admit(threadId), runtimes.steerQueued(threadId, ...rest)),
    rewind: (threadId, ...rest) =>
      Effect.andThen(admit(threadId), runtimes.rewind(threadId, ...rest)),
    fork: (plan, options) => Effect.andThen(admit(plan.source.id), runtimes.fork(plan, options)),
    tryLimitWait: (threadId) =>
      Effect.andThen(admitOrAbsent(threadId), runtimes.tryLimitWait(threadId)),
    resumeLimitWait: (threadId) =>
      Effect.andThen(admitOrAbsent(threadId), runtimes.resumeLimitWait(threadId)),
    restartSession: (threadId, ...rest) =>
      Effect.andThen(admit(threadId), runtimes.restartSession(threadId, ...rest)),
    startSession: (threadId) => Effect.andThen(admit(threadId), runtimes.startSession(threadId)),
    switchAgent: (threadId, ...rest) =>
      Effect.andThen(admit(threadId), runtimes.switchAgent(threadId, ...rest)),
    startFreshOn: (threadId, ...rest) =>
      Effect.andThen(admit(threadId), runtimes.startFreshOn(threadId, ...rest)),
  };
};
