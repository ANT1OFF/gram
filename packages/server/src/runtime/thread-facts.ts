import { effectiveCheckout, type GitState, type Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { renderFacts } from "./switch-handoff.ts";

/** What the facts of a thread are read from. */
export interface FactsDeps {
  readonly store: Pick<ThreadStoreShape, "getPlan" | "listWaits" | "listThreadWakes">;
  /** A checkout's branch, HEAD and changes, as git reports them here or on its machine. */
  readonly gitState: (cwd: string) => Effect.Effect<GitState, unknown>;
}

/**
 * What Gram knows of a thread, as another agent's session reads it (`renderFacts`): its plan, open
 * waits, worktree, pull requests and wakes. `opening` is its first request, left out where the
 * reader gets that anyway. Without an answer from git, the branch is the one on the thread.
 */
export const makeFactsOf =
  ({ store, gitState }: FactsDeps) =>
  (thread: Thread, opening?: string) =>
    Effect.gen(function* () {
      const checkout = effectiveCheckout(thread);
      const read = yield* Effect.exit(Effect.suspend(() => gitState(checkout.path)));
      const git = Exit.isSuccess(read) && read.value.repo ? read.value : undefined;
      const plan = (yield* store.getPlan(thread.id)).plan;
      const waits = yield* store.listWaits(thread.id, "open");
      const wakes = (yield* store.listThreadWakes).filter((wake) => wake.threadId === thread.id);
      return renderFacts({
        title: thread.title,
        worker: thread.spawnedBy !== undefined,
        opening,
        plan,
        waits,
        checkout: {
          path: checkout.path,
          branch: git === undefined ? checkout.branch : git.branch,
          ...(git === undefined ? {} : { head: git.head, changedFiles: git.changedFiles }),
        },
        boundPr: thread.boundPr,
        extraPrs: thread.extraPrs ?? [],
        runWatches: thread.runWatches ?? [],
        wakes,
      });
    });
