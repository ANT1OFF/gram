import * as Effect from "effect/Effect";
import { WorktreeError } from "./errors.ts";
import { git, gitFailMsg } from "./exec.ts";
import { remoteGit } from "./remote-git.ts";

const failed = (message: string) => new WorktreeError({ reason: "failed", message, dirty: false });
const toFailed = (error: { readonly message: string }) => failed(error.message);

/**
 * Whether `origin` has `branch` now (`git ls-remote`): `present`, `absent` (and absent with no
 * `origin` at all), or a failure when it couldn't be asked.
 */
export const originBranch = (repoTop: string, branch: string) =>
  Effect.gen(function* () {
    const url = yield* git(repoTop, ["remote", "get-url", "origin"]).pipe(
      Effect.mapError(toFailed),
    );
    if (url.status !== 0) return "absent" as const;
    const out = yield* remoteGit(
      repoTop,
      [
        "-c",
        "credential.interactive=false",
        "ls-remote",
        "--exit-code",
        "--end-of-options",
        "origin",
        `refs/heads/${branch}`,
      ],
      { tier: "network" },
    ).pipe(Effect.mapError(toFailed));
    if (out.status === 0) return "present" as const;
    if (out.status === 2) return "absent" as const;
    return yield* Effect.fail(
      failed(`couldn't ask origin for ${branch}: ${gitFailMsg(out, "git ls-remote failed")}`),
    );
  });
