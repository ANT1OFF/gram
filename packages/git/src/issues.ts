import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { gh, ghApi, gitFailMsg } from "./exec.ts";
import type { Proc } from "./proc.ts";

/** `gh` couldn't read the issue or the search: signed out, not found, rate limited or network. */
export class IssueReadError extends Data.TaggedError("IssueReadError")<{
  readonly message: string;
  /** GitHub said there is no such issue or PR (or it can't be seen with this login). */
  readonly notFound: boolean;
}> {}

/** An issue or a PR as Start from lists it. */
export interface IssueOrPr {
  readonly kind: "issue" | "pr";
  /** `owner/name`. */
  readonly repo: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  /** `open`, `closed` or `merged`. */
  readonly state: string;
  /** Empty for a search hit, which doesn't carry it. */
  readonly body: string;
}

export interface AssignedIssueHit {
  readonly repo: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly updatedAt: string;
}

const OWNER_REPO = /^[\w.-]+\/[\w.-]+$/;

const record = (value: unknown): Record<string, unknown> | undefined =>
  Predicate.isObject(value) ? value : undefined;
const text = (value: unknown): string => (typeof value === "string" ? value : "");

const parseJson = (stdout: string): unknown => {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
};

const ownerRepoOfIssueUrl = (url: string): string | undefined => {
  const match =
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/\d+/i.exec(url) ??
    /^https:\/\/api\.github\.com\/repos\/([\w.-]+\/[\w.-]+)$/i.exec(url);
  return match?.[1];
};

/**
 * `gh api repos/<repo>/issues/<n>` output, which answers for an issue and a PR alike (GitHub numbers
 * them in one sequence) and says which by `pull_request`; `undefined` when it isn't one.
 */
export const parseIssueOrPr = (stdout: string): IssueOrPr | undefined => {
  const body = record(parseJson(stdout));
  const number = body?.["number"];
  if (body === undefined || typeof number !== "number" || !Number.isSafeInteger(number)) {
    return undefined;
  }
  const url = text(body["html_url"]);
  const repo = ownerRepoOfIssueUrl(url) ?? ownerRepoOfIssueUrl(text(body["repository_url"]));
  if (repo === undefined) return undefined;
  const pull = record(body["pull_request"]);
  const state = text(body["state"]).toLowerCase();
  return {
    kind: pull === undefined ? "issue" : "pr",
    repo,
    number,
    title: text(body["title"]),
    url,
    state: pull !== undefined && text(pull["merged_at"]) !== "" ? "merged" : state || "open",
    body: text(body["body"]),
  };
};

/** One issue or PR by number; `repo` is `owner/name`. */
export const issueOrPr = (
  cwd: string,
  repo: string,
  number: number,
): Effect.Effect<IssueOrPr, IssueReadError, Proc> =>
  Effect.gen(function* () {
    if (!OWNER_REPO.test(repo) || !Number.isSafeInteger(number) || number <= 0) {
      return yield* new IssueReadError({
        message: `invalid reference ${repo}#${number}`,
        notFound: true,
      });
    }
    const out = yield* ghApi(cwd, [`repos/${repo}/issues/${number}`], { timeoutMs: 15_000 }).pipe(
      Effect.mapError((e) => new IssueReadError({ message: e.message, notFound: false })),
    );
    if (out.status !== 0) {
      const message = gitFailMsg(out, "gh api failed");
      return yield* new IssueReadError({ message, notFound: /\b(404|Not Found)\b/.test(message) });
    }
    const found = parseIssueOrPr(out.stdout);
    if (found === undefined) {
      return yield* new IssueReadError({
        message: `gh didn't describe ${repo}#${number}`,
        notFound: false,
      });
    }
    return found;
  });

/**
 * `gh search issues` arguments for Start from's text search in one repository, PRs included.
 * The words go after `--`, each its own argument, so one starting with `-` stays a word.
 */
export const startFromSearchArgs = (repo: string, words: string): ReadonlyArray<string> => [
  "search",
  "issues",
  "--repo",
  repo,
  "--include-prs",
  "--json",
  "number,title,url,state,isPullRequest,repository",
  "--limit",
  "8",
  "--",
  ...words.split(/\s+/).filter((word) => word !== ""),
];

/** `gh search issues --json …` output as Start from items; `undefined` when it isn't an array. */
export const parseIssueSearch = (stdout: string): ReadonlyArray<IssueOrPr> | undefined => {
  const body = parseJson(stdout);
  if (!Array.isArray(body)) return undefined;
  return body.flatMap((entry): Array<IssueOrPr> => {
    const hit = record(entry);
    const number = hit?.["number"];
    const url = text(hit?.["url"]);
    const repo = text(record(hit?.["repository"])?.["nameWithOwner"]) || ownerRepoOfIssueUrl(url);
    if (hit === undefined || typeof number !== "number" || !Number.isSafeInteger(number) || !repo) {
      return [];
    }
    return [
      {
        kind: hit["isPullRequest"] === true ? "pr" : "issue",
        repo,
        number,
        title: text(hit["title"]),
        url,
        state: text(hit["state"]).toLowerCase() || "open",
        body: "",
      },
    ];
  });
};

export const searchIssues = (
  cwd: string,
  repo: string,
  words: string,
): Effect.Effect<ReadonlyArray<IssueOrPr>, IssueReadError, Proc> =>
  Effect.gen(function* () {
    if (!OWNER_REPO.test(repo)) {
      return yield* new IssueReadError({ message: `invalid repository ${repo}`, notFound: true });
    }
    if (words.trim() === "") return [];
    const out = yield* gh(cwd, startFromSearchArgs(repo, words), { timeoutMs: 15_000 }).pipe(
      Effect.mapError((e) => new IssueReadError({ message: e.message, notFound: false })),
    );
    if (out.status !== 0) {
      return yield* new IssueReadError({
        message: gitFailMsg(out, "gh search failed"),
        notFound: false,
      });
    }
    const found = parseIssueSearch(out.stdout);
    if (found === undefined) {
      return yield* new IssueReadError({
        message: "gh search issues printed no list",
        notFound: false,
      });
    }
    return found;
  });

/** `gh search issues` arguments for the signed-in user's open assigned issues, newest first. */
export const assignedIssuesArgs = (): ReadonlyArray<string> => [
  "search",
  "issues",
  "--assignee=@me",
  "--state=open",
  "--json",
  "number,title,url,repository,updatedAt",
  "--sort=updated",
  "--limit",
  "50",
];

/** `gh search issues --json …` output as assigned issues; `undefined` when it isn't an array. */
export const parseAssignedIssues = (
  stdout: string,
): ReadonlyArray<AssignedIssueHit> | undefined => {
  const body = parseJson(stdout);
  if (!Array.isArray(body)) return undefined;
  return body.flatMap((entry): Array<AssignedIssueHit> => {
    const hit = record(entry);
    const number = hit?.["number"];
    const url = text(hit?.["url"]);
    const repo = text(record(hit?.["repository"])?.["nameWithOwner"]) || ownerRepoOfIssueUrl(url);
    if (hit === undefined || typeof number !== "number" || !Number.isSafeInteger(number) || !repo) {
      return [];
    }
    return [{ repo, number, title: text(hit["title"]), url, updatedAt: text(hit["updatedAt"]) }];
  });
};

export const assignedIssues = (
  cwd: string,
): Effect.Effect<ReadonlyArray<AssignedIssueHit>, IssueReadError, Proc> =>
  Effect.gen(function* () {
    const out = yield* gh(cwd, assignedIssuesArgs(), { timeoutMs: 15_000 }).pipe(
      Effect.mapError((e) => new IssueReadError({ message: e.message, notFound: false })),
    );
    if (out.status !== 0) {
      return yield* new IssueReadError({
        message: gitFailMsg(out, "gh search failed"),
        notFound: false,
      });
    }
    const found = parseAssignedIssues(out.stdout);
    if (found === undefined) {
      return yield* new IssueReadError({
        message: "gh search issues printed no list",
        notFound: false,
      });
    }
    return found;
  });
