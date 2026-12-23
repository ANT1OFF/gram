import {
  effectiveCheckout,
  InvalidState,
  type MergeStrategy,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import type { PrActionError } from "@gram/git";
import * as Effect from "effect/Effect";
import {
  decisionTarget,
  hostRefused,
  atStake,
  unrecordedNote,
} from "../../app-tools/merge-decisions.ts";
import { actionGuard } from "../../embedding/guard.ts";
import { toGitError } from "../../git/mapping.ts";
import { GitRefresh } from "../../git/platform.ts";
import { PrActions } from "../../git/pr-actions.ts";
import { ghFolder, ThreadPrLookup } from "../../git/thread-pr.ts";
import { ThreadStore } from "../../persistence/thread-store.ts";
import type { Handlers } from "./common.ts";

interface Target {
  readonly thread: Thread;
  readonly cwd: string;
  readonly repo: string;
  readonly number: number;
}

/** Every `pr.*` RPC that acts on the thread's own pull request on GitHub, and `pr.mergeOptions`. */
export const prHandlers = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const threadPr = yield* ThreadPrLookup;
  const actions = yield* PrActions;
  const refreshes = yield* GitRefresh;
  const guard = yield* actionGuard;
  const decided = (
    threadId: ThreadId,
    action: "pr.merge" | "pr.close",
    { thread, repo, number }: Target,
    more: Readonly<Record<string, unknown>> = {},
  ) => {
    const merging = action === "pr.merge" ? decisionTarget(thread, { repo, number }) : undefined;
    return guard(
      threadId,
      { action, initiator: "person", detail: { repo, number, ...more } },
      Effect.succeed({
        toolName: action,
        displayName: action === "pr.merge" ? "Merge pull request" : "Close pull request",
        description: `${action === "pr.merge" ? "Merge" : "Close"} ${repo}#${number}`,
        input: { repo, number, ...more },
      }),
    ).pipe(
      atStake(merging, "host"),
      Effect.catch((refused) =>
        hostRefused(
          store.recordPrMergeDecision,
          refused,
          merging,
          (note) => new InvalidState({ message: `${refused.message}${note}`, threadId }),
        ),
      ),
    );
  };

  const target = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const thread = yield* store.getThread(threadId);
      const cwd = yield* ghFolder(thread);
      const found = yield* threadPr.target(thread, cwd);
      if (found === undefined) {
        return yield* new InvalidState({ message: "This thread has no pull request" });
      }
      return { thread, cwd, ...found } satisfies Target;
    });

  const write = <A>(
    threadId: ThreadId,
    act: (target: Target) => Effect.Effect<A, PrActionError | InvalidState>,
  ) =>
    Effect.gen(function* () {
      const found = yield* target(threadId);
      return yield* act(found).pipe(
        Effect.catchTag("PrActionError", (e) => Effect.fail(toGitError(e))),
        Effect.ensuring(
          refreshes.request(effectiveCheckout(found.thread).path, true, { expectChange: true }),
        ),
      );
    });

  const merge = (
    { thread, cwd, repo, number }: Target,
    how: { readonly strategy: MergeStrategy; readonly auto: boolean; readonly head?: string },
  ) => {
    const { strategy, auto, head } = how;
    return decided(
      thread.id,
      "pr.merge",
      { thread, cwd, repo, number },
      { method: strategy, auto, ...(head === undefined ? {} : { head }) },
    ).pipe(
      Effect.andThen(
        store
          .recordPrMergeDecision({
            ...decisionTarget(thread, { repo, number }),
            kind: "dispatched",
            actor: "user",
          })
          .pipe(
            Effect.mapError(
              (lost) =>
                new InvalidState({
                  message: `Nothing was sent to GitHub: Gram records a merge before sending it.${unrecordedNote(lost)}`,
                  threadId: thread.id,
                }),
            ),
          ),
      ),
      Effect.andThen(actions.merge(cwd, repo, number, strategy, auto, head)),
    );
  };

  return {
    "pr.mergeOptions": ({ threadId }) =>
      Effect.gen(function* () {
        const found = yield* target(threadId);
        const settings = yield* actions
          .mergeSettings(found.cwd, found.repo)
          .pipe(Effect.mapError(toGitError));
        return { ...settings, babysit: found.thread.babysit !== undefined };
      }),

    "pr.merge": ({ threadId, strategy, auto = false }) =>
      write(threadId, (found) =>
        auto && found.thread.babysit !== undefined
          ? Effect.fail(
              new InvalidState({
                message: "Auto-merge isn't allowed in babysit mode; merge by hand.",
              }),
            )
          : merge(found, { strategy, auto }),
      ),

    "pr.mergeReviewed": ({ threadId, strategy, head }) =>
      write(threadId, (found) =>
        merge(found, { strategy, auto: false, head }).pipe(
          Effect.andThen(
            actions
              .merged(found.cwd, found.repo, found.number)
              .pipe(Effect.catch(() => Effect.succeed(false))),
          ),
          Effect.map((merged) => ({ merged })),
        ),
      ),

    "pr.ready": ({ threadId, draft }) =>
      write(threadId, ({ cwd, repo, number }) => actions.setDraft(cwd, repo, number, draft)),

    "pr.close": ({ threadId }) =>
      write(threadId, (found) =>
        decided(threadId, "pr.close", found).pipe(
          Effect.andThen(actions.close(found.cwd, found.repo, found.number)),
        ),
      ),

    "pr.updateBranch": ({ threadId }) =>
      write(threadId, ({ cwd, repo, number }) => actions.updateBranch(cwd, repo, number)),

    "pr.reopen": ({ threadId }) =>
      write(threadId, ({ cwd, repo, number }) => actions.reopen(cwd, repo, number)),
  } satisfies Partial<Handlers>;
});
