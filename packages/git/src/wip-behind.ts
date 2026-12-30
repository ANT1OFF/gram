import * as Effect from "effect/Effect";
import { repoTopOrFail } from "./checkpoint-git.ts";
import { git } from "./exec.ts";
import { fetchBranchTip, type WipSnapshot } from "./wip.ts";
import { fetchKeptCommit, isAncestor, WIP_PUSH_PROTOCOLS, type WipKept } from "./wip-kept.ts";

/**
 * Whether a folder that isn't caught up is held by the remote's branch all the same: its files hold
 * nothing uncommitted, as a snapshot reads them, and its HEAD is among the commits of the remote's
 * branch of its own name, which has moved on since. The branch is fetched when its tip isn't here;
 * nothing is written. Stashes and other local branches aren't looked at, as for no other keep.
 * Anything that can't be told is `false`.
 */
export const wipBehind = (
  repo: string,
  snapshot: Pick<WipSnapshot, "commit" | "uncommitted">,
  remote = "origin",
  protocols: string = WIP_PUSH_PROTOCOLS,
) =>
  Effect.gen(function* () {
    if (snapshot.uncommitted) return false;
    const top = yield* repoTopOrFail(repo);
    const on = yield* git(top, ["symbolic-ref", "--quiet", "HEAD"]);
    const name = on.stdout.trim();
    if (on.status !== 0 || !name.startsWith("refs/heads/")) return false;
    const tip = yield* fetchBranchTip(top, name.slice("refs/heads/".length), remote, protocols);
    return tip !== undefined && (yield* isAncestor(top, snapshot.commit, tip.commit));
  }).pipe(Effect.orElseSucceed(() => false));

/**
 * Whether `tip`, what a folder would be made from, holds the commit a stop kept: is it, has it
 * among its commits, or has the work it carried to the remote (`carryWip`), as no branch ever holds
 * the carrier itself. A carrier is fetched by its id, as its ref may be gone. `false` when it can't
 * be told.
 */
export const holdsKept = (
  repo: string,
  threadId: string,
  expected: string,
  tip: Pick<WipKept, "commit" | "carrier">,
  remote = "origin",
  protocols: string = WIP_PUSH_PROTOCOLS,
) =>
  Effect.gen(function* () {
    if (tip.carrier === expected) return true;
    const top = yield* repoTopOrFail(repo);
    if (yield* isAncestor(top, expected, tip.commit)) return true;
    const kept = yield* fetchKeptCommit(top, threadId, expected, remote, protocols);
    return kept?.carrier !== undefined && (yield* isAncestor(top, kept.commit, tip.commit));
  }).pipe(Effect.orElseSucceed(() => false));
