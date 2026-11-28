import { gh, gitFailMsg, type Proc } from "@gram/git";
import * as Effect from "effect/Effect";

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
