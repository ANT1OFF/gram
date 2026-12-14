import * as fs from "node:fs";
import * as nodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import type { ProcError } from "./errors.ts";
import { git, tryRepoRoots, type RepoRoots } from "./exec.ts";
import { tryRealPathSync } from "./paths.ts";
import { Proc } from "./proc.ts";
import { originTrackingRef } from "./ref-format.ts";

/** How long a kept root or URL answers before it is asked again, unchanged files or not. */
export const REPO_FACTS_TTL_MS = 5 * 60_000;

interface Kept<A> {
  readonly value: A;
  readonly at: number;
}

interface Facts {
  readonly roots: Map<string, Kept<RepoRoots> & { readonly identity: string }>;
  readonly origins: Map<string, Kept<string | undefined> & { readonly stamp: string }>;
  readonly originTips: Map<string, Kept<ReadonlyMap<string, string>> & { readonly stamp: string }>;
  readonly originHeads: Map<string, Kept<string | undefined> & { readonly stamp: string }>;
  readonly heads: Map<string, Kept<CheckoutHead> & { readonly stamp: string }>;
  readonly upstreams: Map<string, string>;
  readonly locks: Map<string, { readonly lock: Semaphore.Semaphore; users: number }>;
}

const byProc = new WeakMap<Proc["Service"], Facts>();

const factsOf = (proc: Proc["Service"]): Facts => {
  const existing = byProc.get(proc);
  if (existing !== undefined) return existing;
  const created: Facts = {
    roots: new Map(),
    origins: new Map(),
    originTips: new Map(),
    originHeads: new Map(),
    heads: new Map(),
    upstreams: new Map(),
    locks: new Map(),
  };
  byProc.set(proc, created);
  return created;
};

const withFactLock = <A, E, R>(
  facts: Facts,
  key: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      let entry = facts.locks.get(key);
      if (entry === undefined) {
        entry = { lock: Semaphore.makeUnsafe(1), users: 0 };
        facts.locks.set(key, entry);
      }
      entry.users++;
      return entry;
    }),
    (entry) => entry.lock.withPermits(1)(effect),
    (entry) =>
      Effect.sync(() => {
        entry.users--;
        if (entry.users === 0 && facts.locks.get(key) === entry) facts.locks.delete(key);
      }),
  );

const present = (path: string): boolean => {
  try {
    return fs.existsSync(path);
  } catch {
    return false;
  }
};

const fileStamp = (path: string): string | undefined => {
  try {
    const stat = fs.statSync(path, { throwIfNoEntry: false });
    return stat === undefined ? "-" : `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return undefined;
  }
};

const rootsIdentity = (cwd: string, roots: RepoRoots): string | undefined => {
  const real = tryRealPathSync(cwd);
  if (real === undefined) return undefined;
  try {
    const dotGit = fs.statSync(nodePath.join(roots.top, ".git"), {
      bigint: true,
      throwIfNoEntry: false,
    });
    if (dotGit === undefined) return undefined;
    const own = present(nodePath.join(cwd, ".git"));
    const born = dotGit.birthtimeNs === 0n ? `c${dotGit.ctimeNs}` : `${dotGit.birthtimeNs}`;
    return `${real}|${own}|${dotGit.dev}:${dotGit.ino}:${born}`;
  } catch {
    return undefined;
  }
};

const configStamp = (roots: RepoRoots): string | undefined => {
  const shared = fileStamp(nodePath.join(roots.common, "config"));
  const own = fileStamp(nodePath.join(roots.gitDir, "config.worktree"));
  return shared === undefined || own === undefined ? undefined : `${roots.common}|${shared}|${own}`;
};

const validRoots = (facts: Facts, cwd: string): RepoRoots | undefined => {
  const kept = facts.roots.get(cwd);
  if (
    kept !== undefined &&
    Date.now() - kept.at < REPO_FACTS_TTL_MS &&
    present(kept.value.gitDir) &&
    rootsIdentity(cwd, kept.value) === kept.identity
  ) {
    return kept.value;
  }
  return undefined;
};

/** `tryRepoRoots`, kept per checkout while its folders stand and are still that repo's. */
export const cachedRepoRoots = (
  cwd: string,
): Effect.Effect<RepoRoots | undefined, ProcError, Proc> =>
  Effect.gen(function* () {
    const facts = factsOf(yield* Proc);
    const fast = validRoots(facts, cwd);
    if (fast !== undefined) return fast;
    return yield* withFactLock(
      facts,
      `roots\0${cwd}`,
      Effect.gen(function* () {
        const hit = validRoots(facts, cwd);
        if (hit !== undefined) return hit;
        facts.roots.delete(cwd);
        const at = Date.now();
        const roots = yield* tryRepoRoots(cwd);
        const identity = roots === undefined ? undefined : rootsIdentity(cwd, roots);
        if (roots !== undefined && identity !== undefined) {
          facts.roots.set(cwd, { value: roots, at, identity });
        }
        return roots;
      }),
    );
  });

/** The work-tree toplevel for `cwd`, cached via {@link cachedRepoRoots}, or `undefined` outside a repo. */
export const cachedRepoTop = (cwd: string): Effect.Effect<string | undefined, ProcError, Proc> =>
  Effect.map(cachedRepoRoots(cwd), (roots) => roots?.top);

const readOriginUrl = (cwd: string) =>
  git(cwd, ["config", "--get", "remote.origin.url"]).pipe(
    Effect.map((out) => ({
      known: out.status === 0 || out.status === 1,
      url: out.status === 0 ? out.stdout.trim() || undefined : undefined,
    })),
  );

/**
 * `remote.origin.url` of `cwd`'s repo, `undefined` without one; kept per checkout while the repo's
 * config files are unchanged. Fails as the `git config` run does.
 */
export const cachedOriginUrl = (cwd: string): Effect.Effect<string | undefined, ProcError, Proc> =>
  Effect.gen(function* () {
    if (!present(cwd)) return (yield* readOriginUrl(cwd)).url;
    const facts = factsOf(yield* Proc);
    const lookup = () =>
      Effect.gen(function* () {
        const roots = yield* cachedRepoRoots(cwd).pipe(Effect.orElseSucceed(() => undefined));
        const stamp = roots === undefined ? undefined : configStamp(roots);
        const kept = facts.origins.get(cwd);
        return {
          stamp,
          hit:
            kept !== undefined &&
            stamp !== undefined &&
            kept.stamp === stamp &&
            Date.now() - kept.at < REPO_FACTS_TTL_MS
              ? kept
              : undefined,
        };
      });
    const fast = yield* lookup();
    if (fast.hit !== undefined) return fast.hit.value;
    return yield* withFactLock(
      facts,
      `origin\0${cwd}`,
      Effect.gen(function* () {
        const again = yield* lookup();
        if (again.hit !== undefined) return again.hit.value;
        facts.origins.delete(cwd);
        const at = Date.now();
        const read = yield* readOriginUrl(cwd);
        if (read.known && again.stamp !== undefined) {
          facts.origins.set(cwd, { value: read.url, stamp: again.stamp, at });
        }
        return read.url;
      }),
    );
  });

const readOriginHead = (cwd: string) =>
  git(cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).pipe(
    Effect.map((out) => (out.status === 0 ? originTrackingRef(out.stdout.trim()) : undefined)),
  );

/**
 * What `refs/remotes/origin/HEAD` points at (such as `origin/main`), `undefined` without one or
 * when it isn't a valid `origin/<branch>` (the repository writes that file); kept
 * per checkout while that ref's file is unchanged. A symbolic ref is never packed, so `git remote
 * set-head`, a clone or its removal all show in the file's stamp. Fails as the `git` run does.
 */
export const cachedOriginHead = (cwd: string): Effect.Effect<string | undefined, ProcError, Proc> =>
  Effect.gen(function* () {
    if (!present(cwd)) return yield* readOriginHead(cwd);
    const facts = factsOf(yield* Proc);
    const lookup = () =>
      Effect.gen(function* () {
        const roots = yield* cachedRepoRoots(cwd).pipe(Effect.orElseSucceed(() => undefined));
        const ref =
          roots === undefined
            ? undefined
            : fileStamp(nodePath.join(roots.common, "refs", "remotes", "origin", "HEAD"));
        const stamp =
          roots === undefined || ref === undefined ? undefined : `${roots.common}|${ref}`;
        const kept = facts.originHeads.get(cwd);
        return {
          stamp,
          hit:
            kept !== undefined &&
            stamp !== undefined &&
            kept.stamp === stamp &&
            Date.now() - kept.at < REPO_FACTS_TTL_MS
              ? kept
              : undefined,
        };
      });
    const fast = yield* lookup();
    if (fast.hit !== undefined) return fast.hit.value;
    return yield* withFactLock(
      facts,
      `originHead\0${cwd}`,
      Effect.gen(function* () {
        const again = yield* lookup();
        if (again.hit !== undefined) return again.hit.value;
        facts.originHeads.delete(cwd);
        const at = Date.now();
        const head = yield* readOriginHead(cwd);
        if (again.stamp !== undefined)
          facts.originHeads.set(cwd, { value: head, stamp: again.stamp, at });
        return head;
      }),
    );
  });

const tipsStamp = (roots: RepoRoots, names: ReadonlyArray<string>): string | undefined => {
  if (fileStamp(nodePath.join(roots.common, "reftable")) !== "-") return undefined;
  const files = [
    nodePath.join(roots.common, "packed-refs"),
    ...names.map((name) => nodePath.join(roots.common, "refs", "remotes", "origin", name)),
  ];
  const stamps = files.map(fileStamp);
  return stamps.includes(undefined) ? undefined : `${roots.common}|${stamps.join("|")}`;
};

/**
 * `read`'s tips of `origin/<name>` for `names`, kept per checkout and name list while those refs'
 * files are unchanged: the sweep asks them of every checkout on every pass, and they move only on a
 * fetch, a push or a prune. Fails as `read` does, and a failure is never kept.
 */
export const cachedOriginTips = <E>(
  cwd: string,
  names: ReadonlyArray<string>,
  read: Effect.Effect<Map<string, string>, E, Proc>,
): Effect.Effect<Map<string, string>, E, Proc> =>
  Effect.gen(function* () {
    if (!present(cwd)) return yield* read;
    const facts = factsOf(yield* Proc);
    const key = `${cwd}\0${names.join("\0")}`;
    const lookup = () =>
      Effect.gen(function* () {
        const roots = yield* cachedRepoRoots(cwd).pipe(Effect.orElseSucceed(() => undefined));
        const stamp = roots === undefined ? undefined : tipsStamp(roots, names);
        const kept = facts.originTips.get(key);
        return {
          stamp,
          hit:
            kept !== undefined &&
            stamp !== undefined &&
            kept.stamp === stamp &&
            Date.now() - kept.at < REPO_FACTS_TTL_MS
              ? kept
              : undefined,
        };
      });
    const fast = yield* lookup();
    if (fast.hit !== undefined) return new Map(fast.hit.value);
    return yield* withFactLock(
      facts,
      `originTips\0${key}`,
      Effect.gen(function* () {
        const again = yield* lookup();
        if (again.hit !== undefined) return new Map(again.hit.value);
        facts.originTips.delete(key);
        const at = Date.now();
        const tips = yield* read;
        if (again.stamp !== undefined)
          facts.originTips.set(key, { value: new Map(tips), stamp: again.stamp, at });
        return tips;
      }),
    );
  });

/** What the PR lookup reads of a checkout's HEAD: one `rev-parse`, two off a tracked branch. */
export interface CheckoutHead {
  /** `--show-toplevel`; `""` outside a repo. */
  readonly top: string;
  /** HEAD's commit; `""` when unborn. */
  readonly localTip: string;
  /** `@{upstream}`'s commit; `""` without an upstream. */
  readonly upstreamTip: string;
  /** `@{upstream}` by its short name, such as `origin/feat`; `""` without one. */
  readonly upstream: string;
  /** The branch checked out; `"HEAD"` or `""` when detached. */
  readonly branch: string;
}

const headStamp = (roots: RepoRoots, upstream: string | undefined): string | undefined => {
  if (fileStamp(nodePath.join(roots.common, "reftable")) !== "-") return undefined;
  const headFile = nodePath.join(roots.gitDir, "HEAD");
  let head: string;
  try {
    head = fs.readFileSync(headFile, "utf8").trim();
  } catch {
    return undefined;
  }
  const config = configStamp(roots);
  if (config === undefined) return undefined;
  const named = /^ref: (refs\/.+)$/.exec(head)?.[1];
  const files = [
    headFile,
    nodePath.join(roots.common, "packed-refs"),
    ...(named === undefined ? [] : [nodePath.join(roots.common, named)]),
    ...(upstream === undefined || upstream === ""
      ? []
      : [
          nodePath.join(roots.common, "refs", "remotes", upstream),
          nodePath.join(roots.common, "refs", "heads", upstream),
        ]),
  ];
  const stamps = files.map(fileStamp);
  return stamps.includes(undefined)
    ? undefined
    : `${roots.top}|${head}|${config}|${upstream ?? ""}|${stamps.join("|")}`;
};

/**
 * `read`'s HEAD of `cwd`, kept per checkout while the files behind it are unchanged: the sweep asks
 * it of every checkout on every pass, and it moves only on a commit, a checkout, a fetch or a push.
 * An answer naming another upstream than its stamp guessed isn't kept, so the next read guesses
 * right. Fails as `read` does, and a failure is never kept.
 */
export const cachedCheckoutHead = <E>(
  cwd: string,
  read: Effect.Effect<CheckoutHead, E, Proc>,
): Effect.Effect<CheckoutHead, E, Proc> =>
  Effect.gen(function* () {
    if (!present(cwd)) return yield* read;
    const facts = factsOf(yield* Proc);
    const lookup = () =>
      Effect.gen(function* () {
        const roots = yield* cachedRepoRoots(cwd).pipe(Effect.orElseSucceed(() => undefined));
        const guess = facts.upstreams.get(cwd);
        const stamp = roots === undefined ? undefined : headStamp(roots, guess);
        const kept = facts.heads.get(cwd);
        return {
          guess,
          stamp,
          hit:
            kept !== undefined &&
            stamp !== undefined &&
            kept.stamp === stamp &&
            Date.now() - kept.at < REPO_FACTS_TTL_MS
              ? kept
              : undefined,
        };
      });
    const fast = yield* lookup();
    if (fast.hit !== undefined) return fast.hit.value;
    return yield* withFactLock(
      facts,
      `head\0${cwd}`,
      Effect.gen(function* () {
        const again = yield* lookup();
        if (again.hit !== undefined) return again.hit.value;
        facts.heads.delete(cwd);
        const at = Date.now();
        const head = yield* read;
        facts.upstreams.set(cwd, head.upstream);
        if (again.stamp !== undefined && head.upstream === (again.guess ?? "")) {
          facts.heads.set(cwd, { value: head, stamp: again.stamp, at });
        }
        return head;
      }),
    );
  });
