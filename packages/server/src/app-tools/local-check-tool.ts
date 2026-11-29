import { AppToolError, type BoundPr, type Thread, type ThreadId } from "@gram/contracts";
import { Proc } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { bindingOf, type PrRef } from "../git/extra-prs.ts";
import { MergeWhenReady, prName } from "../git/merge-when-ready.ts";
import { workerPrBlocker } from "../git/worker-pr.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { defineAppTool, failed, OWN_PR_AUDIENCE, refuseOrchestratorPr } from "./definition.ts";

const LOCAL_CHECK = "local_check";

/** What `local_check` shares with the PR tools beside it. */
export interface LocalCheckToolDeps {
  /** The binding the tool's `pr` names, refused when the thread binds no such PR. */
  readonly boundNamed: (
    tool: string,
    thread: Thread,
    pr: number | string,
  ) => Effect.Effect<BoundPr, AppToolError>;
  readonly mergeDelegated: (caller: ThreadId, thread: Thread) => Effect.Effect<boolean>;
  /** At `full`, why the call is refused to the agent rather than put to the user. */
  readonly refusalForAgent: (
    caller: ThreadId,
    thread: Thread,
    pr: PrRef,
    tool: string,
    merge: boolean,
    localCheck: boolean,
  ) => Effect.Effect<string | undefined>;
}

/** The `local_check` tool: Gram's own check of a PR the thread binds, its main one by default. */
export const makeLocalCheckTool = (deps: LocalCheckToolDeps) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const proc = yield* Proc;
    const mergeWhenReady = Option.getOrUndefined(yield* Effect.serviceOption(MergeWhenReady));
    const checkTarget = (caller: ThreadId, named: PrRef | undefined) =>
      store.getThread(caller).pipe(
        Effect.map((thread) => ({
          thread,
          bound: named === undefined ? thread.boundPr : bindingOf(thread, named),
        })),
      );
    return defineAppTool({
      descriptor: {
        name: LOCAL_CHECK,
        class: "outward",
        description:
          "Under the solo merge review policy, have Gram run its own full check of your bound PR (or `pr`) now: GitHub's head merged onto its base's current tip, in a clean worktree on this machine. It runs the PR's code outside your sandbox, so the user approves the call, except on your own PR with its head checked out in your worktree, at `full`. A pass recorded for that exact head, base and check is reused, and merge_when_ready accepts it in place of CI; a failure is run again unless `rerun: false`, which only reports it. You are told how it ends. A push, a moved base or a changed check needs a new one. With no configured command, or on a provisioned machine, the local gate is OFF; CI and GitHub rules apply. Self-reported checks never count.",
      },
      input: Schema.Struct({
        rerun: Schema.optionalKey(Schema.Boolean),
        cancel: Schema.optionalKey(Schema.Boolean),
        pr: Schema.optionalKey(Schema.Union([Schema.Int, Schema.String])),
      }),
      audience: OWN_PR_AUDIENCE,
      resolve: (caller, input) =>
        Effect.gen(function* () {
          if (input.pr === undefined) return { ...input, named: undefined };
          const thread = yield* store.getThread(caller).pipe(Effect.mapError(failed(LOCAL_CHECK)));
          return { ...input, named: yield* deps.boundNamed(LOCAL_CHECK, thread, input.pr) };
        }),
      delegatedAtFullAutonomy: (caller, _input, { cancel, named }) =>
        Effect.gen(function* () {
          if (cancel === true) return true;
          const { thread, bound } = yield* checkTarget(caller, named);
          if (bound === undefined || !(yield* deps.mergeDelegated(caller, thread))) return false;
          const blocker = yield* workerPrBlocker(thread, bound.repo, bound.number).pipe(
            Effect.provideService(ThreadStore, store),
            Effect.provideService(Proc, proc),
          );
          return blocker === undefined;
        }).pipe(Effect.catchCause(() => Effect.succeed(false))),
      refuseInsteadOfAsking: (caller, { named }) =>
        Effect.gen(function* () {
          const { thread, bound } = yield* checkTarget(caller, named);
          if (bound === undefined) return undefined;
          return yield* deps.refusalForAgent(caller, thread, bound, LOCAL_CHECK, false, true);
        }).pipe(Effect.orElseSucceed(() => undefined)),
      describe: (caller, { cancel, named }) =>
        checkTarget(caller, named).pipe(
          Effect.map(({ bound }) =>
            cancel === true
              ? `Cancel Gram's running local check of ${bound === undefined ? "this thread's pull request" : prName(bound)}`
              : bound === undefined
                ? "Run the project's configured local check of this thread's pull request on this machine"
                : `Run the project's configured local check of ${prName(bound)} (its head merged onto its base) on this machine`,
          ),
          Effect.orElseSucceed(
            () => "Run the project's configured local check of a pull request on this machine",
          ),
        ),
      handle: (caller, { rerun = true, cancel = false, named }) =>
        Effect.gen(function* () {
          const thread = yield* store.getThread(caller);
          yield* refuseOrchestratorPr(LOCAL_CHECK, thread);
          if (mergeWhenReady === undefined)
            return yield* new AppToolError({
              tool: LOCAL_CHECK,
              message: "Gram's local checks aren't available here.",
            });
          const result = yield* mergeWhenReady.runLocalCheck(thread.id, {
            start: rerun,
            cancel,
            pr: named,
          });
          if ("refused" in result)
            return yield* new AppToolError({
              tool: LOCAL_CHECK,
              message: `No local check${cancel ? " cancelled" : ""}: ${result.refused}.`,
            });
          if ("cancelled" in result)
            return {
              status: "cancelled",
              cancelled: result.cancelled.map((check) => ({ head: check.head, base: check.base })),
              next:
                result.cancelled.length === 0
                  ? "No check of this PR was running here."
                  : "Its processes are stopped and nothing of it counts; call local_check to run it again.",
            };
          if (result.check === undefined)
            return {
              status: "none",
              next: "Gram has no check of this head on this base: call local_check to run one.",
            };
          const { check, reused } = result;
          return {
            status: check.status,
            reused,
            head: check.head,
            base: check.base,
            command: check.command,
            ...(check.setup === undefined ? {} : { setup: check.setup }),
            ...(check.timeoutMs === undefined ? {} : { timeoutMs: check.timeoutMs }),
            ...(check.reason === undefined ? {} : { reason: check.reason }),
            ...(check.failure === undefined ? {} : { failure: check.failure }),
            ...(check.log === undefined ? {} : { log: check.log }),
            next:
              check.status === "running"
                ? "Gram tells you when it ends; end your turn rather than wait. cancel: true stops it."
                : check.status === "passed"
                  ? "merge_when_ready uses this pass while the head and base stay."
                  : "It failed for this head and base: see reason, then push a fix or call local_check again.",
          };
        }).pipe(Effect.mapError(failed(LOCAL_CHECK))),
    });
  });
