import * as fs from "node:fs";
import { homedir } from "node:os";
import * as nodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { ProcSpawnError, type ProcError } from "./errors.ts";
import { parseKnownKeys, readsKey } from "./git-config-keys.ts";
import type { ProcOutput, RunOptions } from "./proc.ts";
import {
  appendGitConfig,
  benignGuardGlobals,
  type ConfigEntry,
  discoverySignature,
  gitEnvKey,
  gitlinkPaths,
  type Guard,
  guardedReceivePack,
  guardFor,
  includedFiles,
  includesOnCondition,
  leadingOptions,
  localRemotePath,
  nestedCommonDir,
  nestedGitDir,
  outsideRepositories,
  parseConfigList,
  submoduleConfigFiles,
  submoduleGitDirs,
  worktreeConfigFiles,
} from "./repo-config-guard.ts";

/** Runs the executable `exe` with exactly this environment, as `Proc` does once it has guarded it. */
export type RunCommand = (
  exe: string,
  bin: string,
  args: ReadonlyArray<string>,
  options: RunOptions,
  env: Readonly<Record<string, string>>,
) => Effect.Effect<ProcOutput, ProcError>;

/** `env` without the variables `omit` picks: a plain object, which a worker can be sent. */
export const withoutEnv = (
  env: Readonly<Record<string, string>>,
  omit: ((name: string) => boolean) | undefined,
): Readonly<Record<string, string>> =>
  omit === undefined
    ? env
    : Object.fromEntries(Object.entries(env).filter(([name]) => !omit(name)));

const GUARD_CACHE_LIMIT = 512;

const NESTED_LIMIT = 64;

const MAX_INDEX_LISTING_BYTES = 64 * 1024 * 1024;

const FROM_WORKTREE_ROOT = ["--full-name", "--", ":/"];

const NAMES_OUTER_REPOSITORY_PARTS = new Set(["GIT_COMMON_DIR", "GIT_INDEX_FILE"]);

const NAMES_REPOSITORY = new Set([...NAMES_OUTER_REPOSITORY_PARTS, "GIT_DIR", "GIT_WORK_TREE"]);

const withoutFinalLineFeed = (stdout: string): string => stdout.replace(/\n$/, "");

const gitlinkedGitDirs = (
  top: string,
  list: (
    more: ReadonlyArray<string>,
    nested: boolean,
    maxOutputBytes: number,
  ) => Effect.Effect<ProcOutput, ProcError>,
): Effect.Effect<
  { readonly dirs: ReadonlyArray<string>; readonly dotGits: ReadonlyArray<string> } | undefined,
  ProcError
> =>
  Effect.gen(function* () {
    if (top === "") return { dirs: [], dotGits: [] };
    const found: Array<string> = [];
    const dotGits: Array<string> = [];
    let bytesLeftForAllListings = MAX_INDEX_LISTING_BYTES;
    const queue: Array<{ readonly worktree: string; readonly gitDir: string | undefined }> = [
      { worktree: top, gitDir: undefined },
    ];
    while (queue.length > 0) {
      const { worktree, gitDir } = queue.shift()!;
      const listing = yield* list(
        [
          "-c",
          "core.fsmonitor=false",
          "--no-literal-pathspecs",
          ...(gitDir === undefined ? [] : ["--git-dir", gitDir, "--work-tree", worktree]),
          "ls-files",
          "--stage",
          "-z",
          ...FROM_WORKTREE_ROOT,
        ],
        gitDir !== undefined,
        bytesLeftForAllListings,
      );
      if (listing.status !== 0 || listing.truncated)
        return yield* Effect.fail(
          new ProcSpawnError({ bin: "git", message: "couldn't list the repository's files" }),
        );
      bytesLeftForAllListings -= Buffer.byteLength(listing.stdout);
      for (const path of gitlinkPaths(listing.stdout)) {
        const at = nodePath.join(worktree, path);
        dotGits.push(nodePath.join(at, ".git"));
        if (dotGits.length > NESTED_LIMIT * 4) return undefined;
        const dir = nestedGitDir(at);
        if (dir === undefined) continue;
        found.push(dir);
        if (found.length > NESTED_LIMIT) return undefined;
        queue.push({ worktree: at, gitDir: dir });
      }
    }
    return { dirs: found, dotGits };
  });

const unreadableInclude = Effect.fail(
  new ProcSpawnError({
    bin: "git",
    message: "couldn't read every file the repository's git config includes",
  }),
);

type ReadGit = (args: ReadonlyArray<string>) => Effect.Effect<ProcOutput, ProcError>;

const makeConfigFileReader = () => {
  const kept = new Map<
    string,
    { readonly mark: string; readonly entries: ReadonlyArray<ConfigEntry> }
  >();
  return (file: string, read: ReadGit): Effect.Effect<ReadonlyArray<ConfigEntry>, ProcError> =>
    Effect.gen(function* () {
      const st = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
      if (st === undefined) return [];
      const mark = `${st.dev}:${st.ino}:${st.ctimeNs}:${st.size}`;
      const before = kept.get(file);
      if (before?.mark === mark) return before.entries;
      const listing = yield* read(["config", "--file", file, "--list", "--show-scope", "-z"]);
      if (listing.status !== 0 || listing.truncated) return yield* unreadableInclude;
      const entries = parseConfigList(listing.stdout).map((entry) => ({
        ...entry,
        scope: "local",
      }));
      if (kept.size >= GUARD_CACHE_LIMIT) kept.delete(kept.keys().next().value!);
      kept.set(file, { mark, entries });
      return entries;
    });
};

const everyEntryOf = (
  files: ReadonlyArray<string>,
  home: string,
  entriesOf: (file: string) => Effect.Effect<ReadonlyArray<ConfigEntry>, ProcError>,
): Effect.Effect<ReadonlyArray<ConfigEntry>, ProcError> =>
  Effect.gen(function* () {
    const found: Array<ConfigEntry> = [];
    const queue = new Set(files);
    const most = queue.size + NESTED_LIMIT;
    for (const file of queue) {
      const entries = yield* entriesOf(file);
      const included = includedFiles(file, entries, home);
      if (included === undefined) return yield* unreadableInclude;
      found.push(...entries);
      for (const each of included) queue.add(each);
      if (queue.size > most) return yield* unreadableInclude;
    }
    return found;
  });

interface OutsideGuard {
  readonly outside: true;
  readonly guard: Guard;
}

interface CachedGuard {
  readonly outside?: undefined;
  readonly signature: string;
  readonly gitDir: string;
  readonly commonDir: string;
  readonly nestedGitDirs: ReadonlyArray<string>;
  readonly gitlinkDotGits: ReadonlyArray<string>;
  readonly guard: Guard;
}

const namesGitDir = (env: Readonly<Record<string, string>>): boolean =>
  Object.keys(env).some((name) => name.toUpperCase() === "GIT_DIR");

/** Reads, for a git about to start, what to set against its repository's own config, and keeps it. */
export const makeRepoConfigGuard = (run: RunCommand) => {
  const cache = new Map<string, CachedGuard | OutsideGuard>();
  const locks = new Map<string, { readonly lock: Semaphore.Semaphore; users: number }>();
  const readConfigFile = makeConfigFileReader();
  const withKeyLock = <A, E>(key: string, effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        let entry = locks.get(key);
        if (entry === undefined) {
          entry = { lock: Semaphore.makeUnsafe(1), users: 0 };
          locks.set(key, entry);
        }
        entry.users++;
        return entry;
      }),
      (entry) => entry.lock.withPermits(1)(effect),
      (entry) =>
        Effect.sync(() => {
          entry.users--;
          if (entry.users === 0 && locks.get(key) === entry) locks.delete(key);
        }),
    );

  const keep = (key: string, found: CachedGuard | OutsideGuard) => {
    if (cache.size >= GUARD_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    cache.set(key, found);
  };

  const validHit = (key: string, cwd: string): Guard | undefined => {
    const hit = cache.get(key);
    if (hit?.outside === true) return outsideRepositories(cwd) ? hit.guard : undefined;
    if (
      hit !== undefined &&
      discoverySignature(
        cwd,
        hit.gitDir,
        hit.commonDir,
        undefined,
        hit.nestedGitDirs,
        hit.gitlinkDotGits,
      ) === hit.signature
    )
      return hit.guard;
    return undefined;
  };

  const look = (
    exe: string,
    args: ReadonlyArray<string>,
    options: Omit<RunOptions, "omitEnv">,
    env: Readonly<Record<string, string>>,
  ): Effect.Effect<Guard, ProcError> =>
    Effect.suspend(() => {
      const rawGlobals = args.slice(0, leadingOptions(args));
      const cacheable = benignGuardGlobals(rawGlobals);
      const globals = cacheable ? [] : rawGlobals;
      const key = `${options.cwd}\0${globals.join("\0")}\0${gitEnvKey(env)}`;
      if (cacheable) {
        const fast = validHit(key, options.cwd);
        if (fast !== undefined) return Effect.succeed(fast);
      }
      const probe = Effect.gen(function* () {
        if (cacheable) {
          const hit = validHit(key, options.cwd);
          if (hit !== undefined) return hit;
        }
        const listEnv = Object.fromEntries(
          Object.entries(env).filter(([name]) => name.toUpperCase() !== "GIT_CONFIG"),
        );
        const nestedEnv = withoutEnv(listEnv, (name) =>
          NAMES_OUTER_REPOSITORY_PARTS.has(name.toUpperCase()),
        );
        const read = (more: ReadonlyArray<string>, maxOutputBytes?: number, readEnv = listEnv) =>
          run(
            exe,
            "git",
            [...globals, ...more],
            { cwd: options.cwd, tier: "local", maxOutputBytes },
            readEnv,
          );
        const where = (...asked: ReadonlyArray<string>) =>
          read(["rev-parse", "--path-format=absolute", ...asked]).pipe(
            Effect.map((out) => (out.status === 0 ? withoutFinalLineFeed(out.stdout) : "")),
          );
        const lines = (yield* where("--git-dir", "--git-common-dir", "--show-toplevel")).split(
          "\n",
        );
        const onePathPerLine = lines.length === 3;
        const gitDir = onePathPerLine ? lines[0]! : yield* where("--git-dir");
        const inRepository = gitDir !== "";
        const alone = (asked: string) => (inRepository ? where(asked) : Effect.succeed(""));
        const commonDir = onePathPerLine ? lines[1]! : yield* alone("--git-common-dir");
        const top = onePathPerLine ? lines[2]! : yield* alone("--show-toplevel");
        const listing = yield* read(["config", "--list", "--show-scope", "-z"]);
        if (listing.status !== 0 || listing.truncated)
          return yield* Effect.fail(
            new ProcSpawnError({
              bin: "git",
              message: "couldn't read the repository's git config",
            }),
          );
        const entries = parseConfigList(listing.stdout);
        const nested: Array<ConfigEntry> = [];
        const nestedDirs: Array<string> = [];
        let dotGits: ReadonlyArray<string> = [];
        if (commonDir !== "") {
          const modules = submoduleGitDirs(commonDir);
          const linked = yield* gitlinkedGitDirs(top, (more, inNested, maxOutputBytes) =>
            read(more, maxOutputBytes, inNested ? nestedEnv : listEnv),
          );
          if (modules === undefined || linked === undefined)
            return yield* Effect.fail(
              new ProcSpawnError({
                bin: "git",
                message: "the repository has too many submodules",
              }),
            );
          dotGits = linked.dotGits;
          const seen = new Set(modules.map((dir) => nodePath.resolve(dir)));
          for (const dir of linked.dirs)
            if (!seen.has(nodePath.resolve(dir))) {
              seen.add(nodePath.resolve(dir));
              nestedDirs.push(dir);
            }
          const submodules = [...modules, ...nestedDirs];
          if (submodules.length > NESTED_LIMIT)
            return yield* Effect.fail(
              new ProcSpawnError({
                bin: "git",
                message: "the repository has too many submodules",
              }),
            );
          for (const sub of submodules) {
            const own = yield* run(
              exe,
              "git",
              ["--git-dir", sub, "config", "--list", "--show-scope", "-z"],
              { cwd: options.cwd, tier: "local" },
              nestedEnv,
            );
            if (own.status !== 0 || own.truncated)
              return yield* Effect.fail(
                new ProcSpawnError({
                  bin: "git",
                  message: "couldn't read a submodule's git config",
                }),
              );
            for (const entry of parseConfigList(own.stdout))
              if (entry.scope === "local" || entry.scope === "worktree") nested.push(entry);
          }
          const worktrees = worktreeConfigFiles(commonDir);
          if (worktrees.length > 0 || includesOnCondition([...entries, ...nested])) {
            const dirs = [commonDir, gitDir, ...submodules];
            const shared = dirs.flatMap((dir) => nestedCommonDir(dir) ?? []);
            nested.push(
              ...(yield* everyEntryOf(
                [...[...dirs, ...shared].flatMap(submoduleConfigFiles), ...worktrees],
                env["HOME"] ?? homedir(),
                (file) => readConfigFile(file, read),
              )),
            );
          }
        }
        const guard = guardFor(entries, nested);
        if (!cacheable || guard.includes) return guard;
        if (commonDir !== "") {
          keep(key, {
            signature: discoverySignature(
              options.cwd,
              gitDir,
              commonDir,
              undefined,
              nestedDirs,
              dotGits,
            ),
            gitDir,
            commonDir,
            nestedGitDirs: nestedDirs,
            gitlinkDotGits: dotGits,
            guard,
          });
        } else if (!inRepository && !namesGitDir(env) && outsideRepositories(options.cwd)) {
          keep(key, { outside: true, guard });
        }
        return guard;
      });
      return cacheable ? withKeyLock(key, probe) : probe;
    });

  const knownKeys = new Map<string, ReadonlySet<string>>();
  const requireSafeKeys = (
    exe: string,
    cwd: string,
    env: Readonly<Record<string, string>>,
    guard: Guard,
  ) =>
    Effect.gen(function* () {
      let key = guard.unnameable?.[0];
      if (key === undefined && guard.unreviewed !== undefined && guard.unreviewed.length > 0) {
        let known = knownKeys.get(exe);
        if (known === undefined) {
          const out = yield* run(exe, "git", ["help", "--config"], { cwd }, env);
          known = parseKnownKeys(out.stdout);
          if (out.status !== 0 || out.truncated || known.size === 0)
            return yield* new ProcSpawnError({
              bin: "git",
              message: "couldn't read which settings this git takes",
            });
          knownKeys.set(exe, known);
        }
        const reads = known;
        key = guard.unreviewed.find((each) => readsKey(reads, each));
      }
      if (key !== undefined)
        return yield* new ProcSpawnError({
          bin: "git",
          message: `The repository's own git config sets ${key}, and Gram can't tell that it runs no program, so Gram starts no git there. Remove it, then try again.`,
        });
    });
  return (...[exe, args, options, env]: Parameters<typeof look>): ReturnType<typeof look> =>
    look(exe, args, options, env).pipe(
      Effect.tap((guard) => requireSafeKeys(exe, options.cwd, env, guard)),
    );
};

/**
 * `args`, a push, with the receive-pack that a remote on this computer is given: git runs it in
 * that folder without this guard's settings, and whoever can write this repository's config can
 * point its remote at a folder whose own hooks and filters they wrote. A caller that allows `file`
 * itself means that folder as it is.
 */
export const guardedPush = (
  run: RunCommand,
  repoConfigGuard: ReturnType<typeof makeRepoConfigGuard>,
  exe: string,
  args: ReadonlyArray<string>,
  given: {
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
    readonly pairs: Guard["pairs"];
    /** The transports the caller itself allows (`GIT_ALLOW_PROTOCOL`), when it says. */
    readonly allowed: string | undefined;
  },
): Effect.Effect<ReadonlyArray<string>, ProcError> =>
  Effect.gen(function* () {
    const { cwd, env, pairs, allowed } = given;
    const verb = leadingOptions(args);
    const end = args.indexOf("--end-of-options");
    const remote = args[end + 1];
    if (args[verb] !== "push" || end < 0 || remote === undefined) return args;
    if (allowed?.split(":").includes("file") === true) return args;
    const ask = (...asked: ReadonlyArray<string>) =>
      run(exe, "git", asked, { cwd }, appendGitConfig(env, pairs)).pipe(
        Effect.map((out) => (out.status === 0 ? withoutFinalLineFeed(out.stdout) : "")),
      );
    const named = yield* ask("remote", "get-url", "--push", "--all", "--end-of-options", remote);
    const paths = (named || remote).split("\n").flatMap((url) => localRemotePath(url) ?? []);
    if (paths.length === 0) return args;
    const from = (yield* ask("rev-parse", "--show-toplevel")) || cwd;
    const own = withoutEnv(env, (name) => NAMES_REPOSITORY.has(name.toUpperCase()));
    const theirs = [...guardFor([]).pairs];
    for (const path of paths) {
      const at = path.startsWith("~/")
        ? nodePath.join(env["HOME"] ?? homedir(), path.slice(2))
        : nodePath.resolve(from, path);
      for (const folder of [at, `${at}.git`]) {
        if (fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory() !== true) continue;
        const guard = yield* repoConfigGuard(exe, [], { cwd: folder }, own);
        theirs.push(...guard.pairs);
      }
    }
    const receivePack = `--receive-pack=${guardedReceivePack(theirs)}`;
    return [...args.slice(0, verb + 1), receivePack, ...args.slice(verb + 1)];
  });
