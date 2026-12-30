import * as Effect from "effect/Effect";
import { githubRelayed, MERGE_NOT_MADE } from "../embedding/github-relay.ts";
import type { PendingMerge } from "../persistence/merge-fence.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";
import { refusedAt } from "./merge-texts.ts";

/** A merge answered with one of the few answers known to come before any merge. */
export interface MergeRefusal {
  /**
   * `host`: the host's route said that it sent GitHub nothing. `gh`: it failed on a read it makes
   * before the merge, and sent none. `github`: GitHub's own words, which free the base only once the
   * pull request is read again, still open at that head.
   */
  readonly by: "host" | "gh" | "github";
  /** A person was asked to approve this very merge, which goes through once after their yes. */
  readonly waitsForApproval: boolean;
}

/** What a host's route says in `code` once it asked a person; `MERGE_NOT_MADE` says no more. */
export const MERGE_WAITS_FOR_APPROVAL = "merge_waits_for_approval";

const HTTP_ANSWER = /^non-200 OK status code: (\d{3})\b[^\n"]*?(?: body: ("[^\n]*"?))?$/;
const A_READ_BEFORE_THE_MERGE = /^HTTP \d{3}\b/;
const GRAPHQL_ANSWER = /^GraphQL: ([^]*) \(mergePullRequest\)$/;

const HOLDS_THE_MERGE = [
  String.raw`Required status check "[^"\n]*" is [a-z ]+\.`,
  String.raw`\d+ of \d+ required status checks (?:is|are|has|have) [a-z ]+\.`,
  String.raw`At least \d+ approving reviews? (?:is|are) required by reviewers with write access\.`,
  String.raw`New changes require approval from someone other than the last pusher\.`,
].join("|");
const BEFORE_ANY_MERGE = new RegExp(
  `^(?:${[
    String.raw`Pull Request is not mergeable`,
    String.raw`Pull Request is still a draft`,
    String.raw`Head branch was modified\. Review and try (?:the merge )?again\.`,
    String.raw`Resource not accessible by (?:integration|personal access token)`,
    String.raw`(?:Repository rule violations found\s+)?(?:${HOLDS_THE_MERGE})(?:\s+(?:${HOLDS_THE_MERGE}))*`,
  ].join("|")})$`,
);

const bodyOf = (quoted: string | undefined): { code?: unknown; message?: unknown } => {
  if (quoted === undefined) return {};
  try {
    const printed: unknown = JSON.parse(quoted);
    const body: unknown = typeof printed === "string" ? JSON.parse(printed) : undefined;
    return typeof body === "object" && body !== null ? body : {};
  } catch {
    return {};
  }
};

const inGitHubsWords = (message: unknown): MergeRefusal | undefined =>
  typeof message === "string" && BEFORE_ANY_MERGE.test(message.trim())
    ? { by: "github", waitsForApproval: false }
    : undefined;

/**
 * What the merge `gh` was asked for was refused with, where that is on a short list of answers known
 * to come before any merge: the two codes of a host's route, and GitHub's own words for one that
 * isn't mergeable, a draft, a moved head, missing checks or reviews, or a missing permission. So is
 * a failure `gh` words as `HTTP <status>`: that is its read of the pull request before the merge. It
 * never words the merge so (`merge-gh-wording.test.ts`).
 * Undefined for everything else, known or not: GitHub also fails a merge it has begun ("Merge
 * already in progress"), and then it lands.
 */
export const refusalOf = (stderr: string): MergeRefusal | undefined => {
  const said = stderr.trim();
  const onTheMerge = GRAPHQL_ANSWER.exec(said);
  if (onTheMerge !== null) return inGitHubsWords(onTheMerge[1]);
  if (A_READ_BEFORE_THE_MERGE.test(said)) return { by: "gh", waitsForApproval: false };
  const [, status, quoted] = HTTP_ANSWER.exec(said) ?? [];
  const { code, message } = bodyOf(quoted);
  if (code === MERGE_WAITS_FOR_APPROVAL) return { by: "host", waitsForApproval: true };
  if (code === MERGE_NOT_MADE) return { by: "host", waitsForApproval: false };
  return status?.startsWith("4") === true ? inGitHubsWords(message) : undefined;
};

/** What a fence keeps of `refusal`. */
export const markOf = (
  refusal: MergeRefusal,
): Pick<PendingMerge, "neverSent" | "confirmedFailure"> =>
  refusal.by === "github" ? { confirmedFailure: true } : { neverSent: true };

/**
 * What became of a launched merge, by the pull request as GitHub shows it now. One GitHub refused is
 * free only while it is still open at that head; one that was never sent is free wherever it is, also
 * where GitHub can't be read (`now` undefined), and merged by somebody else at any head.
 */
export const afterRefusal = (
  merge: PendingMerge,
  now: { readonly state: string; readonly headRefOid: string } | undefined,
): "merged" | "free" | "unknown" => {
  if (now === undefined)
    return merge.neverSent === true && merge.triedBefore !== true ? "free" : "unknown";
  const atThatHead = now.headRefOid === merge.head;
  if (merge.triedBefore === true)
    return now.state === "MERGED" && atThatHead ? "merged" : "unknown";
  const neverSent = merge.neverSent === true;
  if (now.state === "MERGED" && (atThatHead || neverSent)) return "merged";
  const stillOpen = now.state === "OPEN" && atThatHead;
  return neverSent || (merge.confirmedFailure === true && stillOpen) ? "free" : "unknown";
};

const A_HOSTS_OWN_NO = /^non-200 OK status code: 403\b/;

/**
 * Whether `text` is Gram's own notice (`refusedText`) that this very merge was refused before any
 * was made. A host's route (`relayed`) from before it had codes answered the merge itself with a 403
 * only for its own refusals: it passed GitHub's on as GraphQL errors.
 */
export const toldRefused = (text: string, pending: PendingMerge, relayed: boolean): boolean => {
  const start = refusedAt(pending.pr, pending.head);
  return text.split("\n").some((line) => {
    if (!line.startsWith(start)) return false;
    const said = line.slice(start.length).split(". It tries again once the head moves")[0]!;
    return refusalOf(said) !== undefined || (relayed && A_HOSTS_OWN_NO.test(said));
  });
};

/** Whether Gram itself told the merge's thread, since it was launched, that it was refused. */
export const refusedEarlier = (
  store: Pick<ThreadStore["Service"], "listMessages">,
  pending: PendingMerge,
) =>
  store
    .listMessages(pending.threadId)
    .pipe(
      Effect.map((messages) =>
        messages.some(
          (message) =>
            message.role === "user" &&
            message.metadata?.author === "server" &&
            (message.metadata.createdAt ?? 0) >= pending.at &&
            message.parts.some(
              (part) => part.type === "text" && toldRefused(part.text, pending, githubRelayed()),
            ),
        ),
      ),
    );
