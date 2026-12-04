import type { ThreadId } from "@gram/contracts";
import { gh, gitFailMsg, Proc, type ProcShape } from "@gram/git";
import * as Effect from "effect/Effect";
import type { OrchestrationShape } from "../orchestration/service/shape.ts";
import { ghFolderOf } from "../fs/folders.ts";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import type { MergeFreezesShape } from "./merge-freezes.ts";
import { workerOwnsPr } from "./worker-pr.ts";

/**
 * Turns GitHub's own auto-merge of `repo`#`number` off, running gh in `cwd`: why it couldn't, or
 * `undefined` once it is off. A state gh can't read is turned off all the same.
 */
export const gitHubAutoMergeOff = (
  cwd: string,
  pr: { readonly repo: string; readonly number: number },
): Effect.Effect<string | undefined, never, Proc> =>
  Effect.gen(function* () {
    const number = String(pr.number);
    const read = yield* gh(cwd, [
      "pr",
      "view",
      number,
      "--repo",
      pr.repo,
      "--json",
      "autoMergeRequest",
      "--jq",
      ".autoMergeRequest != null",
    ]);
    const armed = read.status === 0 ? read.stdout.trim() : "";
    if (armed === "false") return undefined;
    const off = yield* gh(cwd, ["pr", "merge", number, "--disable-auto", "--repo", pr.repo]);
    if (off.status === 0) return undefined;
    return `${armed === "true" ? "" : "its state couldn't be read, and "}gh couldn't turn it off: ${gitFailMsg(off, "gh pr merge --disable-auto failed")}`;
  }).pipe(
    Effect.orElseSucceed(
      () => `Gram couldn't read or turn off GitHub's auto-merge of ${pr.repo}#${pr.number}`,
    ),
  );

/**
 * `MergeWhenReady`'s `stopGitHubAutoMerge` (`gitHubAutoMergeOff` for a gate only Gram knows of,
 * inside the repo's freeze fence, its freeze record forgotten) and `mayChangeAutoMerge`
 * (`fullAutoMayChangeAutoMerge` with the server's own gh).
 */
export const autoMergeControls = (deps: {
  readonly store: ThreadStoreShape;
  readonly proc: ProcShape;
  readonly freezes: MergeFreezesShape;
  readonly orchestration: OrchestrationShape | undefined;
}) => ({
  stopGitHubAutoMerge: (
    threadId: ThreadId,
    pr: { readonly repo: string; readonly number: number },
  ) =>
    deps.freezes.fence(
      pr.repo,
      deps.freezes.forget(pr.repo, pr.number).pipe(
        Effect.andThen(deps.store.getThread(threadId)),
        Effect.flatMap((thread) => ghFolderOf(thread.checkout)),
        Effect.flatMap((cwd) =>
          gitHubAutoMergeOff(cwd, pr).pipe(Effect.provideService(Proc, deps.proc)),
        ),
        Effect.orElseSucceed(
          () => `Gram couldn't read or turn off GitHub's auto-merge of ${pr.repo}#${pr.number}`,
        ),
      ),
    ),
  mayChangeAutoMerge: (callerId: ThreadId, targetId: ThreadId) =>
    fullAutoMayChangeAutoMerge(deps.orchestration, callerId, targetId).pipe(
      Effect.provideService(ThreadStore, deps.store),
      Effect.provideService(Proc, deps.proc),
    ),
});

/**
 * Whether `callerId` may turn GitHub's auto-merge of `targetId`'s bound PR off with no card: as for
 * a hold, only under `full` autonomy's delegation and on a PR that is the workspace's own
 * (`workerOwnsPr`). Any doubt is a no.
 */
export const fullAutoMayChangeAutoMerge = (
  orchestration: OrchestrationShape | undefined,
  callerId: ThreadId,
  targetId: ThreadId,
): Effect.Effect<boolean, never, ThreadStore | Proc> =>
  Effect.gen(function* () {
    if (orchestration === undefined) return false;
    const delegated =
      targetId === callerId
        ? yield* orchestration.workerMergesOwn(callerId)
        : yield* orchestration.fullAutonomyAllows(callerId, targetId);
    if (!delegated) return false;
    const thread = yield* (yield* ThreadStore).getThread(targetId);
    const bound = thread.boundPr;
    return bound !== undefined && (yield* workerOwnsPr(thread, bound.repo, bound.number));
  }).pipe(Effect.catchCause(() => Effect.succeed(false)));
