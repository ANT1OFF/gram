import { effectiveCheckout, redactText, type Thread } from "@gram/contracts";
import { Pr, Tools } from "@gram/git";
import * as Effect from "effect/Effect";
import { forThread } from "../embedding/gh-thread.ts";
import { ghFolderOf } from "../fs/folders.ts";
import { redactUrlCredentials } from "../host/remote-url.ts";
import type { PrRef } from "./extra-prs.ts";

const DETAIL_MAX = 300;

/** What a failed read said, as one short line without credentials; `undefined` when it said nothing. */
export const redactedOneLine = (message: string): string | undefined => {
  const line = redactText(redactUrlCredentials(message))
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim()
    .replace(/\.$/, "");
  return line === "" ? undefined : line.slice(0, DETAIL_MAX);
};

export const prUnreadText = (error: { readonly message: string }): string =>
  `its state on GitHub couldn't be read: ${redactedOneLine(error.message) ?? "gh gave no reason"}`;

/** The launch's read of a pull request, or why it couldn't be made. */
export const orUnread = <A, R>(read: Effect.Effect<A, { readonly message: string }, R>) =>
  Effect.match(read, {
    onFailure: (error) => ({ unread: prUnreadText(error) }) as const,
    onSuccess: (badge) => ({ badge }) as const,
  });

/** A launch that can't tell what the merge would land on. */
export const BASE_UNREAD = {
  unread: "its state on GitHub couldn't be read: its base's tip couldn't be confirmed",
} as const;

/**
 * Why `thread` has no state for `ref`, found by asking GitHub as that thread now: what kept the
 * read from working, that GitHub shows it no such pull request, or that its first read isn't in yet.
 */
export const whyPrUnknown = (thread: Thread, ref: PrRef) =>
  Effect.gen(function* () {
    if (!(yield* (yield* Tools).ghReady))
      return prUnreadText({ message: "gh isn't installed, or isn't signed in, where Gram runs" });
    const cwd = yield* ghFolderOf(effectiveCheckout(thread));
    return yield* (yield* Pr).status(cwd, { repo: ref.repo, number: ref.number }).pipe(
      forThread(thread.id),
      Effect.match({
        onFailure: prUnreadText,
        onSuccess: (badge) =>
          badge === undefined
            ? "GitHub shows no such pull request to the account it is read as"
            : "its state isn't known yet: Gram is reading it",
      }),
    );
  });
