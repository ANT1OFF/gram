import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { gh } from "./exec.ts";
import type { Proc } from "./proc.ts";

/** Who opened a pull request, where its head lives, and who `gh` runs as, in one GitHub read. */
export interface PrProvenance {
  /** The login `gh` runs as. */
  readonly viewer: string;
  /**
   * Who opened it, by GitHub's own type for the actor: `User`, `Bot`, or `other` (a mannequin, a
   * deleted account, an enterprise account), which is never taken as either.
   */
  readonly author: { readonly login: string; readonly kind: "User" | "Bot" | "other" };
  /** GitHub says plainly that its head branch is in the PR's own repository. */
  readonly sameRepo: boolean;
}

export const PR_PROVENANCE_QUERY =
  "query($owner:String!,$name:String!,$number:Int!){viewer{login} repository(owner:$owner,name:$name){pullRequest(number:$number){isCrossRepository headRepository{nameWithOwner} author{__typename login}}}}";

const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

const field = (value: unknown, ...path: ReadonlyArray<string>): unknown =>
  path.reduce<unknown>((at, key) => (Predicate.isObject(at) ? at[key] : undefined), value);

/**
 * `repo`#`number`'s provenance (`PrProvenance`), read with `gh api graphql` in `cwd`; `undefined`
 * when any part of it can't be read plainly, so a caller that needs it fails closed.
 */
export const prProvenance = (
  cwd: string,
  repo: string,
  number: number,
): Effect.Effect<PrProvenance | undefined, never, Proc> =>
  Effect.gen(function* () {
    const [owner = "", name = ""] = repo.split("/");
    if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(name) || !Number.isSafeInteger(number))
      return undefined;
    const out = yield* gh(
      cwd,
      [
        "api",
        "graphql",
        "-f",
        `query=${PR_PROVENANCE_QUERY}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
        "-F",
        `number=${number}`,
      ],
      { timeoutMs: 15_000 },
    );
    if (out.status !== 0) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(out.stdout);
    } catch {
      return undefined;
    }
    const viewer = field(parsed, "data", "viewer", "login");
    const pr = field(parsed, "data", "repository", "pullRequest");
    const login = field(pr, "author", "login");
    const type = field(pr, "author", "__typename");
    const headRepo = field(pr, "headRepository", "nameWithOwner");
    if (typeof viewer !== "string" || !LOGIN.test(viewer)) return undefined;
    if (typeof login !== "string" || login === "") return undefined;
    const kind: PrProvenance["author"]["kind"] = type === "User" || type === "Bot" ? type : "other";
    return {
      viewer,
      author: { login, kind },
      sameRepo:
        field(pr, "isCrossRepository") === false &&
        typeof headRepo === "string" &&
        headRepo.toLowerCase() === repo.toLowerCase(),
    };
  }).pipe(Effect.orElseSucceed(() => undefined));
