import * as fs from "node:fs";
import * as nodePath from "node:path";
import * as Effect from "effect/Effect";
import { fail, pinCommit, repoTopOrFail, run, tempIndex } from "./checkpoint-git.ts";
import { CheckpointError } from "./errors.ts";
import { ancestorsOf, parseRaw } from "./turn-undo.ts";
import { checkpointTree, listed } from "./worktree-tree.ts";

const NAMED = 3;
const LINK = "160000";
const DIRS_AT_ONCE = 200;

const naming = (paths: ReadonlyArray<string>) => {
  const more = paths.length - NAMED;
  const named = paths.slice(0, NAMED).map((path) => `\`${path}\``);
  if (more > 0) return `${named.join(", ")} and ${more} more`;
  return named.length < 2 ? named.join("") : `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`;
};

const changedPaths = (top: string, from: string, to: string) =>
  Effect.map(listed(top, ["diff-tree", "-r", "-z", "--no-renames", "--raw", from, to]), (fields) =>
    parseRaw(fields.join("\0")),
  );

/** The folders that are a repository of their own and aren't at the same commit in both trees. */
export const linksApart = (top: string, from: string, to: string) =>
  Effect.map(changedPaths(top, from, to), (changes) =>
    changes
      .filter(({ start, end }) => start?.mode === LINK || end?.mode === LINK)
      .map(({ path }) => path),
  );

const kindAt = (top: string, rel: string) => {
  const stat = fs.lstatSync(nodePath.join(top, rel), { throwIfNoEntry: false });
  return stat === undefined ? "absent" : stat.isDirectory() ? "folder" : "file";
};

const unsavedInTheWay = (
  top: string,
  current: string,
  written: ReadonlyArray<string>,
  freed: ReadonlySet<string>,
) =>
  Effect.gen(function* () {
    const lost = new Set<string>();
    const folders: Array<string> = [];
    for (const rel of written) {
      const above = ancestorsOf(rel).find((folder) => kindAt(top, folder) !== "folder");
      if (above !== undefined) {
        if (kindAt(top, above) === "file" && !freed.has(above)) lost.add(above);
        continue;
      }
      const kind = kindAt(top, rel);
      if (kind === "file") lost.add(rel);
      if (kind === "folder") folders.push(rel);
    }
    if (folders.length > 0) {
      const env = { GIT_INDEX_FILE: yield* tempIndex };
      yield* run(top, ["read-tree", current], env);
      for (let at = 0; at < folders.length; at += DIRS_AT_ONCE) {
        const some = folders.slice(at, at + DIRS_AT_ONCE);
        const inside = ["--literal-pathspecs", "ls-files", "--others", "-z", "--", ...some];
        for (const path of yield* listed(top, inside, env)) lost.add(path);
      }
    }
    return [...lost];
  });

const deleteAndWrite = (
  top: string,
  tree: string,
  gone: ReadonlyArray<string>,
  written: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    yield* Effect.try({
      try: () => {
        for (const rel of gone) fs.rmSync(nodePath.join(top, rel), { force: true });
      },
      catch: (error) =>
        new CheckpointError({ message: `A file couldn't be taken away: ${String(error)}` }),
    });
    if (written.length === 0) return;
    const env = { GIT_INDEX_FILE: yield* tempIndex };
    yield* run(top, ["read-tree", tree], env);
    yield* run(top, ["checkout-index", "-f", "-z", "--stdin"], env, written.join("\0"));
  });

/**
 * Put the working tree's files back to `ref`: overwrite changed files, recreate deleted ones, and
 * delete files created since. Gitignored files are left alone; the user's index is untouched.
 *
 * It refuses in words, before it changes anything, where that would write over a file nothing has
 * saved, or where a repository inside the tree isn't at the commit it was at: its files aren't in
 * a checkpoint. When a file can't be written or deleted, those already changed are put back.
 */
export const restoreFiles = (repo: string, wanted: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const top = yield* repoTopOrFail(repo);
      const ref = yield* pinCommit(top, wanted);
      const { tree: current } = yield* checkpointTree(top);
      const changes = yield* changedPaths(top, ref, current);
      const links = changes.filter((each) => each.start?.mode === LINK || each.end?.mode === LINK);
      if (links.length > 0)
        return yield* fail(
          `${naming(links.map(({ path }) => path))}: a repository of its own there isn't as it was, and its files aren't saved with the thread's. So no file was put back.`,
        );
      const added = changes.flatMap(({ path, start }) => (start === undefined ? [path] : []));
      const missing = changes.flatMap(({ path, end }) => (end === undefined ? [path] : []));
      const edited = changes.flatMap(({ path, start, end }) =>
        start === undefined || end === undefined ? [] : [path],
      );
      const lost = yield* unsavedInTheWay(top, current, missing, new Set(added));
      if (lost.length > 0)
        return yield* fail(
          `${naming(lost)} would be lost: git ignores ${lost.length === 1 ? "it" : "them"}, so there is no copy. No file was put back. Move ${lost.length === 1 ? "it" : "them"} away first.`,
        );
      yield* deleteAndWrite(top, ref, added, [...missing, ...edited]).pipe(
        Effect.tapError(() =>
          deleteAndWrite(top, current, missing, [...added, ...edited]).pipe(
            Effect.catch((error) =>
              Effect.logError("files couldn't be put back after a failed restore").pipe(
                Effect.annotateLogs({ path: top, reason: error.message }),
              ),
            ),
          ),
        ),
        Effect.uninterruptible,
      );
    }),
  );
