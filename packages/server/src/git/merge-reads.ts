import type { BoundPr } from "@gram/contracts";
import type { PendingMerge } from "../persistence/merge-fence.ts";
import { branchInPath, type ProcError, type ProcOutput } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const MergeState = Schema.Struct({ state: Schema.String, headRefOid: Schema.String });

const Landed = Schema.Struct({ mergeCommit: Schema.Struct({ oid: Schema.NonEmptyString }) });
const HOLDS_IT: Readonly<Record<string, boolean>> = {
  ahead: true,
  identical: true,
  behind: false,
  diverged: false,
};

/** What a merge reads from GitHub itself, each with `run`, which runs one `gh`. */
export const makeMergeReads = (
  run: (cwd: string, args: ReadonlyArray<string>) => Effect.Effect<ProcOutput, ProcError>,
) => {
  const readBase = (cwd: string, repo: string, branch: string) =>
    run(cwd, ["api", `repos/${repo}/branches/${branchInPath(branch)}`]).pipe(
      Effect.flatMap((out) =>
        Effect.try({
          try: () =>
            out.status === 0 && !out.truncated
              ? Schema.decodeUnknownSync(
                  Schema.Struct({ commit: Schema.Struct({ sha: Schema.NonEmptyString }) }),
                )(JSON.parse(out.stdout)).commit.sha
              : undefined,
          catch: () => undefined,
        }),
      ),
      Effect.orElseSucceed(() => undefined),
    );

  const stateOf = (cwd: string, pr: Pick<BoundPr, "repo" | "number">) =>
    run(cwd, [
      "pr",
      "view",
      String(pr.number),
      "--repo",
      pr.repo,
      "--json",
      "state,headRefOid",
    ]).pipe(
      Effect.flatMap((out) =>
        Effect.try(() =>
          out.status === 0
            ? Schema.decodeUnknownSync(MergeState)(JSON.parse(out.stdout))
            : undefined,
        ),
      ),
      Effect.orElseSucceed(() => undefined),
    );

  const unmerged = (cwd: string, after: ReadonlyArray<Pick<BoundPr, "repo" | "number">>) =>
    Effect.filter(after, (pr) =>
      run(cwd, [
        "pr",
        "view",
        String(pr.number),
        "--repo",
        pr.repo,
        "--json",
        "state",
        "--jq",
        ".state",
      ]).pipe(
        Effect.map((out) => out.status !== 0 || out.stdout.trim() !== "MERGED"),
        Effect.orElseSucceed(() => true),
      ),
    );

  const holdsTheMerge = (cwd: string, pr: PendingMerge["pr"], tip: string) =>
    Effect.gen(function* () {
      const view = ["pr", "view", String(pr.number), "--repo", pr.repo, "--json", "mergeCommit"];
      const landed = yield* run(cwd, view);
      if (landed.status !== 0) return undefined;
      const { mergeCommit } = yield* Effect.try(() =>
        Schema.decodeUnknownSync(Landed)(JSON.parse(landed.stdout)),
      );
      const range = `repos/${pr.repo}/compare/${mergeCommit.oid}...${tip}`;
      const compared = yield* run(cwd, ["api", range, "--jq", ".status"]);
      return compared.status === 0 ? HOLDS_IT[compared.stdout.trim()] : undefined;
    }).pipe(Effect.orElseSucceed(() => undefined));

  const tipMovedOnFrom = (cwd: string, merge: PendingMerge) =>
    merge.tip === undefined || merge.triedBefore !== true
      ? Effect.succeed({ tip: merge.tip })
      : holdsTheMerge(cwd, merge.pr, merge.tip).pipe(
          Effect.map((holds) =>
            holds === undefined ? undefined : { tip: holds ? undefined : merge.tip },
          ),
        );

  return { readBase, stateOf, tipMovedOnFrom, unmerged };
};
