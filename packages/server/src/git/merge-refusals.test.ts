import { ThreadId } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import { afterRefusal, refusalOf, toldRefused } from "./merge-refusals.ts";
import { refusedText } from "./merge-texts.ts";

/** As gh 2.108.0 prints an answer to a mutation, read from the real program. */
const answered = (status: string, body: object) =>
  `non-200 OK status code: ${status} body: ${JSON.stringify(JSON.stringify(body))}\n`;
const graphql = (message: string) => `GraphQL: ${message} (mergePullRequest)\n`;
const BY_GITHUB = { by: "github", waitsForApproval: false };

describe("a merge GitHub may have begun", () => {
  it.each([
    "Merge already in progress",
    "Something went wrong while executing your query",
    "Something went wrong while executing your query. Please include `A:B` when reporting this issue.",
    "Timeout on validation of query",
    "Base branch was modified. Review and try the merge again.",
    "GitHub answered 502",
    "A sentence nobody has seen",
    "Pull Request is not mergeable. Merge already in progress",
    'Required status check "ci" is expected. Merge already in progress',
    "Repository rule violations found\n\nMerge already in progress",
    "Repository rule violations found",
    "",
  ])("isn't taken for a refusal: %j", (message) => {
    expect(refusalOf(graphql(message))).toBeUndefined();
    for (const status of ["403 Forbidden", "405 Method Not Allowed", "409 Conflict"])
      expect(refusalOf(answered(status, { message }))).toBeUndefined();
  });

  it.each([
    ["any 4xx that isn't on the list", answered("422 Unprocessable Entity", { message: "No" })],
    ["GitHub's rate limit", answered("403 Forbidden", { message: "secondary rate limit" })],
    ["a proxy's page", 'non-200 OK status code: 400 Bad Request body: "<html>bad</html>"'],
    ["a body gh can't show as JSON", 'non-200 OK status code: 403 No body: "\\x00"'],
    ["a request timeout", answered("408 Request Timeout", {})],
    ["GitHub's words on a 5xx", answered("502 Bad", { message: "Pull Request is not mergeable" })],
    ["another code", answered("500 Error", { code: "something_else" })],
    ["a code only in the words", answered("500 Error", { message: "code: merge_not_made" })],
    ["gh's words for a read, inside others", "oops\nHTTP 502: Bad Gateway"],
    [
      "two errors, one of them known",
      "GraphQL: Pull Request is not mergeable (mergePullRequest), Merge already in progress (mergePullRequest)",
    ],
    ["an error that names no mutation", "GraphQL: Pull Request is not mergeable"],
    ["another part's", "GraphQL: Pull Request is not mergeable (repository)"],
    ["a status inside other words", "oops\nnon-200 OK status code: 403 Forbidden"],
    ["no answer", 'Post "https://api.github.com/graphql": EOF'],
    ["nothing said", ""],
  ])("isn't taken for a refusal: %s", (_what, said) => {
    expect(refusalOf(said)).toBeUndefined();
  });
});

describe("an answer known to come before any merge", () => {
  it.each([
    ["not mergeable", "Pull Request is not mergeable"],
    ["a draft", "Pull Request is still a draft"],
    ["a moved head", "Head branch was modified. Review and try the merge again."],
    ["a moved head, as a host says it", "Head branch was modified. Review and try again."],
    ["a check that hasn't run", 'Required status check "ci / test (1)" is expected.'],
    ["a check that failed", 'Required status check "test" is failing.'],
    ["several checks", "4 of 4 required status checks are expected."],
    ["a review", "At least 1 approving review is required by reviewers with write access."],
    ["the last pusher", "New changes require approval from someone other than the last pusher."],
    [
      "a check and a review",
      'Required status check "test" is failing. At least 2 approving reviews are required by reviewers with write access.',
    ],
    [
      "a ruleset's",
      'Repository rule violations found\n\nRequired status check "ci" is expected.\n\n2 of 3 required status checks have failed.\n\n',
    ],
    ["an App's permission", "Resource not accessible by integration"],
    ["a token's permission", "Resource not accessible by personal access token"],
  ])("is told by GitHub's words: %s", (_what, message) => {
    expect(refusalOf(graphql(message))).toEqual(BY_GITHUB);
    expect(refusalOf(answered("403 Forbidden", { message }))).toEqual(BY_GITHUB);
  });

  it("is told by gh's own words for a read it makes before the merge", () => {
    for (const status of [401, 403, 404, 502, 503])
      expect(refusalOf(`HTTP ${status}: No answer (https://api.github.com/graphql)\n`)).toEqual({
        by: "gh",
        waitsForApproval: false,
      });
  });

  it("is told by a host's code, whatever the status and the words", () => {
    for (const status of ["403 Forbidden", "409 Conflict", "503 Away"]) {
      const body = { message: "Merge already in progress", code: "merge_not_made" };
      expect(refusalOf(answered(status, body))).toEqual({ by: "host", waitsForApproval: false });
    }
    const asked = { message: 'Say "yes"\nplease', code: "merge_waits_for_approval" };
    expect(refusalOf(answered("403 Forbidden", asked))).toEqual({
      by: "host",
      waitsForApproval: true,
    });
  });
});

describe("a pull request that can't be read after a launch", () => {
  const merge = { pr: { repo: "a/b", number: 1 }, threadId: ThreadId.make("t"), head: "h", at: 1 };
  it("is free only on word that nothing was sent, in this try or any before", () => {
    expect(afterRefusal({ ...merge, neverSent: true }, undefined)).toBe("free");
    for (const unclear of [
      merge,
      { ...merge, confirmedFailure: true as const },
      { ...merge, neverSent: true as const, triedBefore: true as const },
    ])
      expect(afterRefusal(unclear, undefined)).toBe("unknown");
  });
});

describe("Gram's own notice of a refusal", () => {
  const head = "a".repeat(40);
  const pr = { repo: "acme/app", number: 12 };
  const pending = { pr, head, threadId: ThreadId.make("t"), at: 1 };
  const notice = (said: string, at = head) => refusedText({ ...pr, monitor: true }, at, said);
  const NOT_MERGEABLE = graphql("Pull Request is not mergeable");

  it("is read back in GitHub's words", () => {
    for (const relayed of [true, false]) {
      expect(toldRefused(notice(NOT_MERGEABLE), pending, relayed)).toBe(true);
      expect(toldRefused(`Also:\n${notice(NOT_MERGEABLE)}`, pending, relayed)).toBe(true);
    }
  });

  it("is read back from a host without codes by its 403 alone, also where it was cut short", () => {
    const long = notice(answered("403 Forbidden", { message: "No. ".repeat(200) }));
    expect(toldRefused(long, pending, true)).toBe(true);
    expect(toldRefused(long, pending, false)).toBe(false);
    for (const status of ["400 Bad", "404 Not Found", "408 Timeout", "409 Conflict", "502 Bad"])
      expect(toldRefused(notice(answered(status, { message: "No." })), pending, true)).toBe(false);
    expect(toldRefused(notice("HTTP 502: No answer"), pending, true)).toBe(true);
  });

  it("isn't taken for another merge's, or from an answer that may have merged", () => {
    expect(toldRefused(notice(NOT_MERGEABLE, "b".repeat(40)), pending, true)).toBe(false);
    const other = { ...pending, pr: { ...pr, number: 1 } };
    expect(toldRefused(notice(NOT_MERGEABLE), other, true)).toBe(false);
    expect(toldRefused(`He said ${notice(NOT_MERGEABLE)}`, pending, true)).toBe(false);
    const begun = graphql("Merge already in progress");
    for (const relayed of [true, false])
      expect(toldRefused(notice(begun), pending, relayed)).toBe(false);
  });
});
