import { currentBaseOf, type GitState, type PrStatus } from "@gram/contracts";
import * as fs from "node:fs";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { ProcError } from "./errors.ts";
import { carryRebaseTier, fetchRedundant, localGitState, withPr } from "./git-state.ts";
import { originOwnerRepo, Pr, prLookupReason } from "./pr.ts";
import { samePathKey } from "./paths.ts";
import { Proc } from "./proc.ts";
import { isBranchName } from "./ref-format.ts";
import { localBaseRef, originTips } from "./refs.ts";
import { remoteGit } from "./remote-git.ts";
import { cachedRepoRoots } from "./repo-facts.ts";
import { gitDirStamp, watchGitState, type GitStateChange, type WatchOptions } from "./watch.ts";
import { workElsewhere } from "./work-elsewhere.ts";

/** A repo is eligible for the background fetch at most this often. */
export const FETCH_THROTTLE_MS = 45_000;

/** Records "now" and returns true when `key` had no fetch within `throttleMs`. */
export const fetchDue = (
  lastFetch: Map<string, number>,
  key: string,
  now: number,
  throttleMs: number,
): boolean => {
  const last = lastFetch.get(key);
  if (last !== undefined && now - last < throttleMs) return false;
  lastFetch.set(key, now);
  return true;
};

export interface SnapshotOptions {
  /** Also refresh the network tier: PR lookup and the throttled fetch. */
  readonly remote: boolean;
  /** The last published state; its PR and rebase tier are carried when a refresh can't complete. */
  readonly previous?: GitState | undefined;
  /**
   * Measure the rebase tier (behind / ahead, merge-tree, upstream) and fetch for it. `false` carries
   * `previous`'s tier instead, for a checkout no one can see; without `previous` it's measured anyway.
   */
  readonly rebase?: boolean;
  /**
   * Scan the other worktrees for uncommitted work, a `git status` in each; defaults to `remote`.
   * Otherwise the last answer is carried while this checkout stays clean on the same branch.
   */
  readonly scanElsewhere?: boolean;
  /** How many of those `git status` calls a scan runs at a time. */
  readonly scanConcurrency?: number;
  /**
   * Nothing has changed the checkout since its last local read (its watcher saw nothing), so that
   * read stands in for the three `git` runs of a new one. Read anyway when there is none to reuse.
   */
  readonly reuseLocal?: boolean;
  /**
   * The checkout's local read, made elsewhere (by the machine's host), to build on in place of
   * reading it here. `reuseLocal` is then moot.
   */
  readonly local?: GitState | undefined;
}

export class GitStateRuntime extends Context.Service<
  GitStateRuntime,
  {
    readonly local: (cwd: string) => Effect.Effect<GitState, ProcError>;
    readonly snapshot: (
      cwd: string,
      options: SnapshotOptions,
    ) => Effect.Effect<GitState, ProcError>;
    readonly watch: (
      paths: ReadonlyArray<string>,
      options?: WatchOptions,
    ) => Stream.Stream<GitStateChange>;
    /**
     * Whether the checkout's folder is there: false only when it is definitely gone, so a folder
     * that can't be read counts as present and its git says why.
     */
    readonly present: (cwd: string) => Effect.Effect<boolean>;
  }
>()("@gram/git/GitStateRuntime") {}

/**
 * Whether the checkout's folder is there: false only when it is definitely gone, so a folder that
 * can't be read counts as present and its git says why.
 */
export const checkoutPresent = (cwd: string): Effect.Effect<boolean> =>
  Effect.sync(() => {
    try {
      return fs.statSync(cwd, { throwIfNoEntry: false }) !== undefined;
    } catch {
      return true;
    }
  });

const maybeFetch = (
  cwd: string,
  branch: string | undefined,
  pr: PrStatus | undefined,
  lastFetch: Map<string, number>,
) =>
  Effect.gen(function* () {
    if (branch === undefined || !isBranchName(branch)) return false;
    const roots = yield* cachedRepoRoots(cwd);
    if (roots === undefined) return false;
    const last = lastFetch.get(roots.common);
    if (last !== undefined && Date.now() - last < FETCH_THROTTLE_MS) return false;
    const remoteBase = pr === undefined ? undefined : currentBaseOf(pr);
    if (pr?.baseRef !== undefined && remoteBase !== undefined) {
      const tips = yield* originTips(
        cwd,
        pr.headRefOid === undefined ? [pr.baseRef] : [pr.baseRef, branch],
      );
      if (fetchRedundant(tips.get(pr.baseRef), remoteBase, tips.get(branch), pr.headRefOid))
        return false;
    }
    if (!fetchDue(lastFetch, roots.common, Date.now(), FETCH_THROTTLE_MS)) return false;
    const base = pr?.baseRef ?? (yield* localBaseRef(cwd))?.replace(/^origin\//, "");
    const refs =
      base === undefined || base === branch || !isBranchName(base) ? [branch] : [branch, base];
    yield* remoteGit(
      cwd,
      [
        "-c",
        "credential.interactive=false",
        "fetch",
        "--quiet",
        "--end-of-options",
        "origin",
        ...refs.map((name) => `refs/heads/${name}`),
      ],
      {
        tier: "network",
      },
    );
    return true;
  }).pipe(Effect.orElseSucceed(() => false));

interface LocalCacheEntry {
  readonly state: GitState;
  readonly stamp: string | undefined;
  readonly dirty: boolean;
}

const currentStamp = (cwd: string) =>
  cachedRepoRoots(cwd).pipe(
    Effect.orElseSucceed(() => undefined),
    Effect.map((roots) => (roots === undefined ? undefined : gitDirStamp(roots))),
  );

export const GitStateRuntimeLive = Layer.effect(
  GitStateRuntime,
  Effect.gen(function* () {
    const proc = yield* Proc;
    const pr = yield* Pr;
    const provide = Effect.provideService(Proc, proc);
    const lastFetch = new Map<string, number>();
    const lastLocal = new Map<string, LocalCacheEntry>();
    const inFlightLocal = new Map<string, Deferred.Deferred<GitState, ProcError>>();

    const recordLocal = (cwd: string, state: GitState) =>
      currentStamp(cwd).pipe(
        Effect.tap((stamp) =>
          Effect.sync(() => {
            lastLocal.set(samePathKey(cwd), { state, stamp, dirty: false });
          }),
        ),
        Effect.as(state),
      );

    const invalidateLocal = (cwd: string) => {
      const key = samePathKey(cwd);
      inFlightLocal.delete(key);
      const existing = lastLocal.get(key);
      if (existing !== undefined && !existing.dirty) {
        lastLocal.set(key, { ...existing, dirty: true });
      }
    };

    const reusableLocal = (cwd: string) =>
      Effect.gen(function* () {
        const entry = lastLocal.get(samePathKey(cwd));
        if (entry === undefined || entry.dirty) return undefined;
        if (entry.stamp !== undefined) {
          const stamp = yield* currentStamp(cwd);
          if (stamp !== entry.stamp) return undefined;
        }
        return entry.state;
      });

    const readLocal = (cwd: string): Effect.Effect<GitState, ProcError, Proc> =>
      Effect.suspend(() => {
        const key = samePathKey(cwd);
        const existing = inFlightLocal.get(key);
        if (existing !== undefined) return Deferred.await(existing);
        const deferred = Deferred.makeUnsafe<GitState, ProcError>();
        inFlightLocal.set(key, deferred);
        return Effect.uninterruptibleMask((restore) =>
          restore(
            localGitState(cwd).pipe(
              Effect.flatMap((state) =>
                inFlightLocal.get(key) === deferred
                  ? recordLocal(cwd, state)
                  : Effect.succeed(state),
              ),
            ),
          ).pipe(
            Effect.exit,
            Effect.flatMap((exit) =>
              Effect.sync(() => {
                if (inFlightLocal.get(key) === deferred) inFlightLocal.delete(key);
              }).pipe(
                Effect.andThen(Deferred.done(deferred, exit)),
                Effect.andThen(
                  Exit.isSuccess(exit) ? Effect.succeed(exit.value) : Effect.failCause(exit.cause),
                ),
              ),
            ),
          ),
        );
      });

    const snapshot = (cwd: string, options: SnapshotOptions) =>
      provide(
        Effect.gen(function* () {
          const kept =
            options.local ?? (options.reuseLocal === true ? yield* reusableLocal(cwd) : undefined);
          const local = kept ?? (yield* readLocal(cwd));
          if (!local.repo) return local;
          const origin = yield* originOwnerRepo(cwd);
          const state: GitState = origin === undefined ? local : { ...local, origin };
          const carriedPr = options.previous?.pr;
          const nextPr = options.remote
            ? yield* pr.status(cwd, undefined, { branch: local.branch, head: local.head }).pipe(
                Effect.catchTag("PrLookupError", (error) =>
                  Effect.map(Clock.currentTimeMillis, (now): PrStatus | undefined =>
                    carriedPr === undefined
                      ? undefined
                      : {
                          ...carriedPr,
                          stale: {
                            reason: prLookupReason(error.message),
                            since: carriedPr.stale?.since ?? now,
                          },
                        },
                  ),
                ),
              )
            : carriedPr;
          const previous = options.previous;
          const measure = options.rebase !== false || previous === undefined;
          if (options.remote && measure) yield* maybeFetch(cwd, state.branch, nextPr, lastFetch);
          const next = measure
            ? yield* withPr(cwd, state, nextPr, previous)
            : carryRebaseTier(nextPr === undefined ? state : { ...state, pr: nextPr }, previous);
          const badged: GitState =
            next.pr === undefined && previous?.prElsewhere !== undefined
              ? { ...next, prElsewhere: previous.prElsewhere }
              : next;
          const carried = previous?.workElsewhere;
          const elsewhere =
            (options.scanElsewhere ?? options.remote)
              ? yield* workElsewhere(cwd, badged, { concurrency: options.scanConcurrency ?? 1 })
              : carried !== undefined &&
                  badged.changedFiles === 0 &&
                  badged.branch === previous?.branch
                ? carried
                : undefined;
          return elsewhere === undefined ? badged : { ...badged, workElsewhere: elsewhere };
        }),
      );

    return {
      local: (cwd) => provide(readLocal(cwd)),
      snapshot,
      present: checkoutPresent,
      watch: (paths, options) =>
        watchGitState(paths, {
          ...options,
          onInvalidate: (path) => {
            invalidateLocal(path);
            options?.onInvalidate?.(path);
          },
        }).pipe(
          Stream.tap((change) => recordLocal(change.path, change.state)),
          Stream.provideService(Proc, proc),
        ),
    };
  }),
);
