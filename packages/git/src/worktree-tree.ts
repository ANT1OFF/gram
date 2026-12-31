import * as fs from "node:fs";
import * as nodePath from "node:path";
import * as Effect from "effect/Effect";
import { fail, run, tempIndex } from "./checkpoint-git.ts";
import { CheckpointError } from "./errors.ts";
import { git, gitFailMsg } from "./exec.ts";
import { worktreeLinks } from "./own-worktrees.ts";

const LISTING_MAX_BYTES = 128 * 1024 * 1024;

const KEPT_INDEXES = "gram-checkpoints";

/** The entries `git … -z` lists, whole or not at all. */
export const listed = (
  top: string,
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string>> = {},
) =>
  git(top, args, { env, tier: "slow", maxOutputBytes: LISTING_MAX_BYTES }).pipe(
    Effect.mapError((e) => new CheckpointError({ message: e.message })),
    Effect.flatMap((out) =>
      out.status !== 0
        ? fail(gitFailMsg(out, `git ${args[0] ?? ""} failed`))
        : out.truncated
          ? fail("the repository has too many files to list")
          : Effect.succeed(out.stdout.split("\0").filter((entry) => entry !== "")),
    ),
  );

const copyIndexNoNewer = (from: string, to: string) => {
  fs.copyFileSync(from, to);
  const { atimeMs, mtimeMs } = fs.statSync(from);
  fs.utimesSync(to, Math.floor(atimeMs) / 1000, Math.floor(mtimeMs) / 1000);
};

const ignoredIn = (top: string, env: Readonly<Record<string, string>>) =>
  Effect.map(
    listed(top, ["ls-files", "--cached", "--ignored", "--exclude-standard", "-z"], env),
    (paths) => new Set(paths),
  );

const isFile = (path: string) => {
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  return stat !== undefined && !stat.isDirectory();
};

const holdIgnoredOnlyWhileUserTracks = (top: string, env: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const [tracked, kept] = [yield* ignoredIn(top, {}), yield* ignoredIn(top, env)];
    const update = (args: ReadonlyArray<string>, paths: ReadonlyArray<string>) =>
      paths.length === 0
        ? Effect.void
        : run(top, ["update-index", ...args, "-z", "--stdin"], env, paths.join("\0"));
    yield* update(
      ["--force-remove"],
      [...kept].filter((path) => !tracked.has(path)),
    );
    yield* update(
      ["--add", "--remove"],
      [...tracked].filter((path) => !kept.has(path) && isFile(nodePath.join(top, path))),
    );
  });

const UNBORN = /^error: '(.*)\/' does not have a commit checked out$/;
const UNBORN_AS_NEWER_GIT_ADDS = /^error: unable to index file '(.*)\/'$/;

const COMPARE_EVERY_STAT = ["-c", "core.trustctime=true", "-c", "core.checkStat=default"];

const addAllButUnborn = (top: string, env: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const out = yield* git(
      top,
      [...COMPARE_EVERY_STAT, "add", "-A", "--ignore-errors", "--", "."],
      {
        env: { ...env, LC_ALL: "C" },
        tier: "slow",
      },
    ).pipe(Effect.mapError((e) => new CheckpointError({ message: e.message })));
    if (out.status === 0) return [];
    const errors = out.stderr.split("\n").filter((line) => /^(?:error|fatal):/.test(line));
    const unborn = errors.flatMap((line) => UNBORN.exec(line)?.[1] ?? []);
    const others = errors.filter((line) => {
      const path = (UNBORN.exec(line) ?? UNBORN_AS_NEWER_GIT_ADDS.exec(line))?.[1];
      return path === undefined || !unborn.includes(path);
    });
    return unborn.length > 0 && others.length === 0 && !out.truncated
      ? unborn
      : yield* fail(gitFailMsg(out, "git add failed"));
  });

const dropLinks = (top: string, env: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const links = yield* worktreeLinks(top, env);
    if (links.length > 0) yield* run(top, ["update-index", "--force-remove", "--", ...links], env);
  });

const treeOf = (top: string, env: Readonly<Record<string, string>>) =>
  Effect.map(run(top, ["write-tree"], env), (out) => out.stdout.trim());

const DEBUG_STAT_WITH_CTIME =
  /\0 {2}ctime: (\d+):\d+\n {2}mtime: .*\n {2}dev: .*\n {2}uid: .*\n {2}size: .*\n/;
const FILE_TIME_LAGS_CLOCK_MS = 20;

const forgetFilesChangedSinceSoNextSaveReadsThem = (
  top: string,
  env: Readonly<Record<string, string>>,
  sinceMs: number,
) =>
  Effect.gen(function* () {
    const since = Math.floor((sinceMs - FILE_TIME_LAGS_CLOCK_MS) / 1000);
    const out = yield* git(top, ["ls-files", "--debug", "-z"], {
      env,
      tier: "slow",
      maxOutputBytes: LISTING_MAX_BYTES,
    }).pipe(Effect.mapError((e) => new CheckpointError({ message: e.message })));
    if (out.status !== 0 || out.truncated) return yield* fail("couldn't read the kept index");
    const fields = out.stdout.split(DEBUG_STAT_WITH_CTIME);
    const fresh = fields.filter((_, i) => i % 2 === 0 && Number(fields[i + 1]) >= since);
    if (fresh.length > 0)
      yield* run(top, ["update-index", "--force-remove", "-z", "--stdin"], env, fresh.join("\0"));
  });

const gitPaths = (top: string) =>
  run(top, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
    "--git-path",
    "info/sparse-checkout",
    "--git-path",
    KEPT_INDEXES,
  ]).pipe(
    Effect.map((out) => {
      const [index, sparse, kept] = out.stdout.trim().split(/\r?\n/);
      return { index: index!, sparse: sparse!, kept: kept! };
    }),
  );

const startFrom = (top: string, userIndex: string, indexFile: string) =>
  fs.existsSync(userIndex)
    ? Effect.sync(() => copyIndexNoNewer(userIndex, indexFile))
    : Effect.asVoid(run(top, ["read-tree", "--empty"], { GIT_INDEX_FILE: indexFile }));

/**
 * Write the current working tree as a tree object through a private index. The user's index is copied
 * first purely as a stat cache, so `add -A` doesn't rehash every file. Undo never trusts this: it
 * reads the files themselves (`turn-undo.ts`). The repository's other worktrees inside it are left
 * out (`worktreeLinks`).
 */
export const writeWorktreeTree = (top: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const indexFile = yield* tempIndex;
      const env = { GIT_INDEX_FILE: indexFile };
      yield* startFrom(top, (yield* gitPaths(top)).index, indexFile);
      yield* run(top, ["add", "-A", "--", "."], env);
      yield* dropLinks(top, env);
      return yield* treeOf(top, env);
    }),
  );

/**
 * `writeWorktreeTree` for a checkpoint. A repository inside the tree with no commit yet, which git
 * can't add, is left out and named in `leftOut` rather than failing it all.
 *
 * With `keptFor`, the private index is kept in the checkout's own git dir under that name and is
 * where the next one starts, so that a big untracked file is read once and not at every turn. Files
 * that changed in the second of the save are left out of it: git tells their next change by whole
 * seconds alone. A sparse checkout and one with submodules start from the user's index each time:
 * what those leave out of the folder is known only there.
 */
export const checkpointTree = (top: string, keptFor?: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const indexFile = yield* tempIndex;
      const env = { GIT_INDEX_FILE: indexFile };
      const paths = yield* gitPaths(top);
      const kept =
        keptFor === undefined ||
        fs.existsSync(paths.sparse) ||
        fs.existsSync(nodePath.join(top, ".gitmodules"))
          ? undefined
          : nodePath.join(paths.kept, keptFor);
      const began = Date.now();
      const written = (from: string) =>
        Effect.gen(function* () {
          yield* startFrom(top, from, indexFile);
          if (from === kept) yield* holdIgnoredOnlyWhileUserTracks(top, env);
          const leftOut = yield* addAllButUnborn(top, env);
          yield* dropLinks(top, env);
          return { tree: yield* treeOf(top, env), leftOut };
        });
      const saved =
        kept !== undefined && fs.existsSync(kept)
          ? yield* written(kept).pipe(Effect.catch(() => written(paths.index)))
          : yield* written(paths.index);
      if (kept !== undefined)
        yield* forgetFilesChangedSinceSoNextSaveReadsThem(top, env, began).pipe(
          Effect.andThen(
            Effect.sync(() => {
              fs.mkdirSync(paths.kept, { recursive: true });
              copyIndexNoNewer(indexFile, `${kept}.new`);
              fs.renameSync(`${kept}.new`, kept);
            }),
          ),
          Effect.catch(() => Effect.sync(() => fs.rmSync(kept, { force: true }))),
        );
      return saved;
    }),
  );

/** Drops the index kept for `keptFor` in every checkout of the repository at `top`. */
export const dropKeptIndexes = (top: string, keptFor: string) =>
  Effect.gen(function* () {
    const common = (yield* run(top, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ])).stdout.trim();
    const linked = nodePath.join(common, "worktrees");
    yield* Effect.sync(() => {
      const names = fs.existsSync(linked) ? fs.readdirSync(linked) : [];
      for (const dir of [common, ...names.map((name) => nodePath.join(linked, name))])
        fs.rmSync(nodePath.join(dir, KEPT_INDEXES, keptFor), { force: true });
    });
  });
