import type { MergeIntent, Thread } from "@gram/contracts";
import { prHead } from "@gram/git";
import * as Effect from "effect/Effect";
import { ghFolderOf } from "../fs/folders.ts";

/**
 * The head and base a person's merge approval covers, read from GitHub now: `undefined` when the
 * pull request can't be read, or is in another repository than `pr` names.
 */
export const approvalScopeOf = (
  thread: Thread,
  pr: { readonly repo: string; readonly number: number },
) =>
  Effect.gen(function* () {
    const cwd = yield* ghFolderOf(thread.checkout);
    const head = yield* prHead(cwd, pr.number, pr.repo).pipe(
      Effect.catchCause(() => Effect.succeed(undefined)),
    );
    if (
      head === undefined ||
      head.headRefOid === undefined ||
      head.baseRef === undefined ||
      head.repo.toLowerCase() !== pr.repo.toLowerCase()
    )
      return undefined;
    return {
      head: head.headRefOid,
      baseRef: head.baseRef,
      fork: head.fork,
      ...(head.headRepo === undefined ? {} : { headRepo: head.headRepo }),
    } satisfies NonNullable<MergeIntent["approved"]>;
  }).pipe(Effect.catchCause(() => Effect.succeed(undefined)));
