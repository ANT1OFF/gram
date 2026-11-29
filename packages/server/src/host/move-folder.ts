import { type Checkout, InvalidState, isLocalHost, type ThreadId } from "@gram/contracts";
import { randomWorktreeName } from "@gram/git";
import * as Effect from "effect/Effect";
import * as nodePath from "node:path";
import type { MoveEnd } from "./move-end.ts";
import { PLAIN_FOLDER } from "./moved-folders.ts";
import { FOLDER_THERE } from "./stop.ts";

const CLONE_WITHIN = "10 minutes";
const RESTORE_WITHIN = "10 minutes";
const TIDY_WITHIN = "2 minutes";

const refuse = (message: string) => new InvalidState({ message });
const cut = (text: string, max = 400) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const joinFor = (path: string) =>
  path.includes("\\") && !path.includes("/") ? nodePath.win32 : nodePath.posix;

/** A folder as the machine it leaves kept it for a move, and where it is made again from. */
export interface KeptFolder {
  readonly folder: Checkout;
  readonly url: string;
  readonly commit?: string;
  readonly ref?: string;
  readonly caughtUp: boolean;
  readonly branch?: string;
  readonly kept: "now" | "lastKeep" | "branch";
  readonly savedAt?: number;
}

/**
 * Makes `kept`'s folder on the machine a move goes to, from the work kept at the remote, held to
 * the commit kept: under its clone's `.worktrees`, by the folder's own name when it is plain and
 * free, by a random one otherwise. Its `remove` takes it back. `arrivedHere`: the folder came to
 * this computer by a move and wasn't trusted here, so it leaves without that mark.
 */
export const makeFolder = (
  connection: MoveEnd,
  threadId: ThreadId,
  kept: KeptFolder,
  arrivedHere: boolean,
) =>
  Effect.gen(function* () {
    const restore = connection.stop.restore!;
    const { path: repoPath } = yield* connection.repos.ensure(kept.url).pipe(
      Effect.mapError((error) =>
        refuse(`That machine couldn't clone the repository: ${cut(error.message)}`),
      ),
      Effect.timeoutOrElse({
        duration: CLONE_WITHIN,
        orElse: () => Effect.fail(refuse("That machine took too long to clone the repository.")),
      }),
    );
    const paths = joinFor(repoPath);
    const restoreAt = (cwd: string) =>
      restore({
        threadId,
        cwd,
        url: kept.url,
        ...(kept.branch === undefined ? {} : { branch: kept.branch }),
        ...(kept.commit === undefined ? {} : { commit: kept.commit }),
        ...(kept.ref !== undefined
          ? { ref: kept.ref }
          : kept.commit === undefined
            ? {}
            : { caughtUp: true }),
      }).pipe(
        Effect.timeoutOrElse({
          duration: RESTORE_WITHIN,
          orElse: () => Effect.fail(refuse("That machine took too long to make its folder.")),
        }),
        Effect.mapError((error) =>
          error instanceof InvalidState
            ? error
            : refuse(`Its folder couldn't be made on that machine: ${cut(error.message)}`),
        ),
      );
    const named = joinFor(kept.folder.path).basename(kept.folder.path);
    let cwd = paths.join(
      repoPath,
      ".worktrees",
      PLAIN_FOLDER.test(named) ? named : randomWorktreeName(),
    );
    let answer = yield* restoreAt(cwd);
    if (!answer.restored && (answer.there === true || answer.note === FOLDER_THERE)) {
      cwd = paths.join(repoPath, ".worktrees", randomWorktreeName());
      answer = yield* restoreAt(cwd);
    }
    const remove = connection.worktrees
      .remove({ repoPath, worktreeDir: cwd, force: true, openCheckouts: [] })
      .pipe(Effect.timeout(TIDY_WITHIN), Effect.ignore);
    if (!answer.restored)
      return yield* refuse(
        `Its folder couldn't be made on that machine${answer.note === undefined ? "." : `: ${cut(answer.note)}`}`,
      );
    if (
      answer.commit === undefined ||
      (kept.commit !== undefined && answer.commit !== kept.commit)
    ) {
      yield* remove;
      return yield* refuse(
        "Its work at the remote changed while it moved, so the folder made there wasn't what was kept. Move it again.",
      );
    }
    const { worktreeSetup: _setup, hostId: _was, ...made } = kept.folder;
    const { untrusted: _untilTrusted, ...lifted } = made;
    const rest = arrivedHere ? lifted : made;
    const checkout: Checkout = {
      ...rest,
      path: cwd,
      ...(isLocalHost(connection.hello)
        ? { untrusted: true as const }
        : { hostId: connection.hello.hostId }),
      repoRoot: repoPath,
    };
    return { checkout, commit: answer.commit, remove };
  });
