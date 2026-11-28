import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { branchExists, gh, git, gitFailMsg } from "./exec.ts";
import { remoteGit } from "./remote-git.ts";
import { parseOwnerRepo } from "./pr.ts";
import type { ProcError } from "./errors.ts";
import type { Proc, ProcOutput } from "./proc.ts";
import { repoFromPrUrl } from "./review-actions.ts";
import { isRemoteName, isValidGitRefCharset } from "./ref-format.ts";

/** The repository clone URL from a PR URL, preserving the old suffix replacement semantics. */
export const prCloneUrl = (url: string): string => {
  const from =
    Math.max(...["\n", "\r", "\u2028", "\u2029"].map((mark) => url.lastIndexOf(mark))) + 1;
  const match = /\/pull\/\d/.exec(url.slice(from));
  return match === null ? url : `${url.slice(0, from + match.index)}.git`;
};

/** `gh` couldn't describe the PR, or git couldn't fetch its head. */
export class PrCheckoutError extends Data.TaggedError("PrCheckoutError")<{
  readonly message: string;
}> {}

const fail = (message: string) => new PrCheckoutError({ message });

export interface PrHead {
  /** `owner/name` of the PR's (base) repository. */
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly headRefName: string;
  /** State and head read in the same request as the branch, for merge delegation. */
  readonly state?: string;
  readonly headRefOid?: string;
  /** The head branch lives in another repository. */
  readonly fork: boolean;
  /** `baseRefName`: the branch the PR merges into. */
  readonly baseRef?: string;
  /** `owner/name` of the repository the head branch lives in, when GitHub names it. */
  readonly headRepo?: string;
  /** Who opened it, when GitHub names them; `bot` for an app or bot account. */
  readonly author?: { readonly login: string; readonly bot: boolean };
}

const BOT_LOGIN = /^app\/|\[bot\]$/;

/**
 * The GitHub login `gh` runs as in `cwd` (`gh api user`), the identity Gram's own PRs are opened
 * with; `undefined` when it can't be read.
 */
export const ghViewerLogin = (cwd: string): Effect.Effect<string | undefined, never, Proc> =>
  gh(cwd, ["api", "user", "--jq", ".login"], { timeoutMs: 15_000 }).pipe(
    Effect.map((out) => {
      const login = out.status === 0 ? out.stdout.trim() : "";
      return /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(login) ? login : undefined;
    }),
    Effect.orElseSucceed(() => undefined),
  );

/**
 * The local branch a PR checks out to: a same-repo PR keeps its head's name; a fork's head becomes
 * `pr-<n>-<head>` so it can't take over a local branch of the same name. `pr-<n>` when the head's
 * name can't enter git argv.
 */
export const localPrBranch = (head: Pick<PrHead, "number" | "headRefName" | "fork">): string => {
  const name = head.fork ? `pr-${head.number}-${head.headRefName}` : head.headRefName;
  const safe =
    isValidGitRefCharset(name) &&
    !name.includes("..") &&
    !name.endsWith("/") &&
    !name.endsWith(".lock");
  return safe ? name : `pr-${head.number}`;
};

/** The PR as `gh pr view` describes it; `repo` absent means the checkout's own repository. */
export const prHead = (
  workTree: string,
  number: number,
  repo: string | undefined,
): Effect.Effect<PrHead, PrCheckoutError, Proc> =>
  Effect.gen(function* () {
    if (!Number.isSafeInteger(number) || number <= 0) {
      return yield* fail(`invalid pull request number ${number}`);
    }
    if (repo !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      return yield* fail(`invalid repository ${repo}`);
    }
    const out = yield* gh(
      workTree,
      [
        "pr",
        "view",
        String(number),
        ...(repo === undefined ? [] : ["--repo", repo]),
        "--json",
        "number,url,title,headRefName,isCrossRepository,state,headRefOid,baseRefName,headRepository,headRepositoryOwner,author",
      ],
      { timeoutMs: 15_000 },
    ).pipe(Effect.mapError((e) => fail(e.message)));
    if (out.status !== 0) return yield* fail(gitFailMsg(out, "gh pr view failed"));
    let view: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(out.stdout);
      if (Predicate.isObject(parsed)) view = parsed;
    } catch {
      view = {};
    }
    const text = (key: string) => (typeof view[key] === "string" ? view[key] : "");
    const nwo = repoFromPrUrl(text("url"));
    const nested = (key: string, field: string) => {
      const value = view[key];
      const inner = Predicate.isObject(value) ? value[field] : undefined;
      return typeof inner === "string" && inner !== "" ? inner : undefined;
    };
    const headOwner = nested("headRepositoryOwner", "login");
    const headName = nested("headRepository", "name");
    const authorLogin = nested("author", "login");
    const rawAuthor = view["author"];
    const author =
      authorLogin === undefined
        ? undefined
        : {
            login: authorLogin,
            bot:
              (Predicate.isObject(rawAuthor) && rawAuthor["is_bot"] === true) ||
              BOT_LOGIN.test(authorLogin),
          };
    if (nwo === undefined || text("headRefName") === "") {
      return yield* fail(`gh didn't describe pull request #${number}`);
    }
    return {
      repo: nwo,
      number,
      url: text("url"),
      title: text("title"),
      headRefName: text("headRefName"),
      ...(text("state") === "" ? {} : { state: text("state") }),
      ...(text("headRefOid") === "" ? {} : { headRefOid: text("headRefOid") }),
      fork: view["isCrossRepository"] === true,
      ...(text("baseRefName") === "" ? {} : { baseRef: text("baseRefName") }),
      ...(headOwner === undefined || headName === undefined
        ? {}
        : { headRepo: `${headOwner}/${headName}` }),
      ...(author === undefined ? {} : { author }),
    };
  });

const remoteFor = (repoTop: string, repo: string) =>
  git(repoTop, ["config", "--get-regexp", "^remote\\..*\\.url$"]).pipe(
    Effect.map((out) =>
      out.status !== 0
        ? undefined
        : out.stdout.split("\n").flatMap((line) => {
            const [key = "", url = ""] = line.trim().split(/\s+/);
            const name = /^remote\.(.+)\.url$/.exec(key)?.[1];
            return name !== undefined &&
              isRemoteName(name) &&
              parseOwnerRepo(url)?.toLowerCase() === repo.toLowerCase()
              ? [name]
              : [];
          })[0],
    ),
    Effect.orElseSucceed(() => undefined),
  );

const ran = (verb: string, out: Effect.Effect<ProcOutput, ProcError, Proc>) =>
  out.pipe(
    Effect.mapError((e) => fail(e.message)),
    Effect.flatMap((done) =>
      done.status === 0 ? Effect.void : Effect.fail(fail(gitFailMsg(done, `git ${verb} failed`))),
    ),
  );

/**
 * Makes the PR's head a local branch and returns its name. An existing local branch is used as it
 * is, never moved. A same-repo head tracks `<remote>/<head>`; a fork's head, or a repository with no
 * matching remote, is fetched from `refs/pull/<n>/head`.
 */
export const fetchPrHead = (
  repoTop: string,
  head: PrHead,
): Effect.Effect<string, PrCheckoutError, Proc> =>
  Effect.gen(function* () {
    const branch = localPrBranch(head);
    if (yield* branchExists(repoTop, `refs/heads/${branch}`)) return branch;
    const run = (args: ReadonlyArray<string>) => ran(args[0] ?? "", git(repoTop, args));
    const fetch = (from: string, refspec: string) =>
      ran(
        "fetch",
        remoteGit(repoTop, ["fetch", "--quiet", "--end-of-options", from, refspec], {
          tier: "network",
        }),
      );
    const remote = yield* remoteFor(repoTop, head.repo);
    if (!head.fork && remote !== undefined && branch === head.headRefName) {
      const tracking = `refs/remotes/${remote}/${head.headRefName}`;
      yield* fetch(remote, `+refs/heads/${head.headRefName}:${tracking}`);
      yield* run([
        "branch",
        "--track",
        "--end-of-options",
        branch,
        `${remote}/${head.headRefName}`,
      ]);
      return branch;
    }
    const source = remote ?? prCloneUrl(head.url);
    const ref = `refs/gram/pr-checkout/pr-${head.number}-${process.pid}-${Date.now()}`;
    yield* Effect.gen(function* () {
      yield* fetch(source, `+refs/pull/${head.number}/head:${ref}`);
      const resolved = yield* git(repoTop, [
        "rev-parse",
        "--verify",
        "--quiet",
        `${ref}^{commit}`,
      ]).pipe(Effect.mapError((e) => fail(e.message)));
      const oid = resolved.stdout.trim();
      if (resolved.status !== 0 || oid === "") {
        return yield* Effect.fail(fail(`couldn't read the fetched head of PR #${head.number}`));
      }
      if (head.headRefOid !== undefined && head.headRefOid !== "" && oid !== head.headRefOid) {
        return yield* Effect.fail(
          fail(`PR #${head.number}'s head moved while it was fetched; try again`),
        );
      }
      yield* run(["branch", "--end-of-options", branch, oid]);
    }).pipe(Effect.ensuring(Effect.ignore(git(repoTop, ["update-ref", "-d", ref]))));
    return branch;
  });
