import { prName } from "./check-texts.ts";
import { ASK_AGAIN, approvalBlocker } from "./merge-blockers.ts";
import { explainOwnershipBlocker, workerPrBlocker, OWNERSHIP_BLOCKERS } from "./worker-pr.ts";
import {
  type Checkout,
  type BoundPr,
  type MergeIntent,
  currentBaseOf,
  isLocalHost,
  mergeReviewPolicyOf,
  type PrStatus,
  type ProjectId,
  reviewBotsOf,
  type Thread,
} from "@gram/contracts";
import { Proc, samePath } from "@gram/git";
import * as Effect from "effect/Effect";
import { folderExists } from "../fs/folders.ts";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import { type CheckSite, checkSiteOf } from "./check-site.ts";
import { isMainPr, type PrRef } from "./extra-prs.ts";
import type { LocalChecksShape } from "./local-checks.ts";
import { pausedFor } from "./merge-pauses.ts";
import { projectRepo, repoOfIdentity } from "./repo-reach.ts";

/** A checkout of a thread, with the project it is a worktree of. */
export interface RepoCheckout {
  readonly checkout: Checkout;
  readonly projectId: ProjectId | undefined;
}

/**
 * The first of `thread`'s checkouts (`checkout`, then `extraCheckouts`) that is in `repo`, by the
 * clone identity Gram recorded for it or else its project's recorded origin, with that project:
 * the one at its folder, else, as on a joined machine whose clone is elsewhere, the one project
 * whose recorded origin is that repo;
 * `undefined` when none is.
 */
export const checkoutForRepo = (
  store: Pick<ThreadStoreShape, "listProjects">,
  thread: Thread,
  repo: string,
): Effect.Effect<RepoCheckout | undefined> =>
  Effect.gen(function* () {
    const projects = yield* store.listProjects;
    const checkouts = [thread.checkout, ...(thread.extraCheckouts ?? [])];
    for (const [index, checkout] of checkouts.entries()) {
      const project =
        index === 0
          ? projects.find((each) => each.id === thread.projectId)
          : projects.find((each) => samePath(each.root, checkout.repoRoot ?? checkout.path));
      const named =
        checkout.cloneIdentity === undefined
          ? project === undefined
            ? undefined
            : projectRepo(project)
          : repoOfIdentity(checkout.cloneIdentity);
      if (named?.toLowerCase() !== repo.toLowerCase()) continue;
      if (index === 0) return { checkout, projectId: thread.projectId };
      const ofRepo = projects.filter(
        (each) => projectRepo(each)?.toLowerCase() === repo.toLowerCase(),
      );
      const only = ofRepo.length === 1 ? ofRepo[0] : undefined;
      return { checkout, projectId: (project ?? only)?.id };
    }
    return undefined;
  });

/**
 * Where Gram checks `pr` for `thread`: the checkout `checkoutForRepo` finds in that PR's repo, main
 * or not, so a main PR in an attached repo checks there; a main PR in none falls back to the
 * thread's own checkout and project, as before it followed others.
 */
export const checkoutForPr = (
  store: Pick<ThreadStoreShape, "listProjects">,
  thread: Thread,
  pr: PrRef,
): Effect.Effect<RepoCheckout | undefined> =>
  checkoutForRepo(store, thread, pr.repo).pipe(
    Effect.map((found) =>
      found === undefined && isMainPr(thread, pr)
        ? { checkout: thread.checkout, projectId: thread.projectId }
        : found,
    ),
  );

/** The refusal for a PR with no checkout of its thread in its repo. */
export const noCheckoutIn = (repo: string) =>
  `no checkout of this thread is in ${repo}, so Gram has nowhere to run its own check of it, and under solo its merge waits for one`;

/** `checkout`'s folder when it is there, else the repository it was made from. */
export const repoDirOf = (checkout: Checkout) =>
  Effect.gen(function* () {
    const cwd = checkout.path;
    return (yield* folderExists(cwd)) || checkout.repoRoot === undefined ? cwd : checkout.repoRoot;
  });

/** Where `checkout`'s check runs: `here` on this machine, the checkout itself on a joined one. */
export const checkSiteFor = (
  checkout: Checkout,
  here: Effect.Effect<string>,
): Effect.Effect<CheckSite> =>
  isLocalHost(checkout) ? here : Effect.succeed(checkSiteOf(checkout, checkout.path));

/**
 * What a merge of a PR a thread binds is held to besides GitHub's state: where Gram checks it
 * (`siteOf`), whether its base declares the only CI that counts, Gram's own passing check of it
 * since `cutoff` (an explicit fence reconciliation's), and the workspace's policy and pauses.
 */
export const makeMergeChecks = (
  store: ThreadStoreShape,
  localChecks: LocalChecksShape | undefined,
  cutoff: (repo: string, baseRef: string | undefined) => number | undefined,
) => {
  const siteOf = (thread: Thread, pr: PrRef) => checkoutForPr(store, thread, pr);

  const declaredCiOnlyFor = (thread: Thread, pr: PrRef) =>
    Effect.gen(function* () {
      const site = yield* siteOf(thread, pr);
      if (site === undefined || isLocalHost(site.checkout) || localChecks === undefined)
        return false;
      const found = yield* localChecks.configuration(
        checkSiteOf(site.checkout, site.checkout.path),
        site.projectId,
      );
      return found.declaredCiOnly === true;
    });

  const localCheckFor = (thread: Thread, pr: PrRef, badge: PrStatus) =>
    Effect.gen(function* () {
      const site = yield* siteOf(thread, pr);
      if (localChecks === undefined || site === undefined) return undefined;
      const found = yield* localChecks.lookup(
        yield* checkSiteFor(site.checkout, repoDirOf(site.checkout)),
        badge.headRefOid,
        currentBaseOf(badge),
        site.projectId,
      );
      const after = cutoff(pr.repo, badge.baseRef);
      return found?.status === "passed" && (after === undefined || found.startedAt > after)
        ? found
        : undefined;
    });

  const policyFor = (thread: Thread, repo: string) =>
    Effect.gen(function* () {
      const workspace =
        thread.workspaceId === undefined
          ? undefined
          : yield* store
              .getWorkspace(thread.workspaceId)
              .pipe(Effect.orElseSucceed(() => undefined));
      const bots = reviewBotsOf(yield* store.getSettings);
      return {
        paused: pausedFor(workspace, thread),
        policy: mergeReviewPolicyOf(workspace?.charter, repo, bots),
        bots,
      };
    });

  const laneDirFor = (thread: Thread, pr: PrRef) =>
    Effect.gen(function* () {
      const site = yield* siteOf(thread, pr);
      if (site === undefined || isLocalHost(site.checkout)) return undefined;
      const project = (yield* store.listProjects).find((each) => each.id === site.projectId);
      if (project === undefined) return undefined;
      const dir = project.repoRoot ?? project.root;
      return (yield* folderExists(dir)) ? dir : undefined;
    });

  return { siteOf, declaredCiOnlyFor, laneDirFor, localCheckFor, policyFor };
};

export const checkProvenanceFor =
  (store: ThreadStoreShape, proc: Proc["Service"]) =>
  (
    thread: Thread,
    bound: BoundPr,
    badge: PrStatus,
    head: string,
    intent: MergeIntent | undefined,
  ): Effect.Effect<string | undefined> =>
    Effect.gen(function* () {
      if (
        intent?.allowedBy === "user" &&
        intent.approved?.head === head &&
        approvalBlocker(intent, badge) === undefined
      )
        return undefined;
      return yield* workerPrBlocker(thread, bound.repo, bound.number, head).pipe(
        Effect.provideService(ThreadStore, store),
        Effect.provideService(Proc, proc),
        Effect.orElseSucceed(() => OWNERSHIP_BLOCKERS.unverified),
      );
    });

export const checkOwnershipWait = (bound: PrRef, head: string, provenance: string) =>
  `Gram doesn't run its own check of ${head.slice(0, 7)} on this machine, since ${prName(bound)} isn't this thread's own (${explainOwnershipBlocker(provenance).reason}) and the user didn't approve merging this head; CI on the head can still satisfy the merge, or ${ASK_AGAIN}`;
