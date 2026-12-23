import { errnoCode } from "@gram/contracts";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import * as Effect from "effect/Effect";
import { run } from "./checkpoint-git.ts";
import { STRICT_STATUS_ARGS } from "./exec.ts";
import { isInside, relativeInside } from "./paths.ts";

const WORKTREES_FOLDER = ".worktrees";
const EXCLUDES_WORKTREES = /^\/?\.worktrees\/?\s*$/;

/**
 * Lists `.worktrees/` in the common git dir's `info/exclude`, never `.gitignore`, so the main
 * checkout's status doesn't show the folder as untracked. Added once, after the file's content and
 * in its line endings; the file is created when missing.
 */
export const excludeWorktreesFolder = (commonDir: string): void => {
  const file = nodePath.join(commonDir, "info", "exclude");
  let content = "";
  try {
    content = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") throw error;
  }
  if (content.split(/\r?\n/).some((line) => EXCLUDES_WORKTREES.test(line))) return;
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const separator = content === "" || content.endsWith("\n") ? "" : eol;
  fs.mkdirSync(nodePath.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${separator}.worktrees/${eol}`);
};

const registeredInside = (top: string) =>
  run(top, ["worktree", "list", "--porcelain", "-z"]).pipe(
    Effect.map((out) =>
      out.stdout
        .split("\0")
        .filter((field) => field.startsWith("worktree "))
        .map((field) => relativeInside(top, nodePath.normalize(field.slice(9))) ?? "")
        .filter((at) => at !== "")
        .map((at) => at.split(nodePath.sep).join("/")),
    ),
  );

const linksIn = (
  top: string,
  registered: ReadonlyArray<string>,
  env: Readonly<Record<string, string>>,
) =>
  run(
    top,
    [
      "--literal-pathspecs",
      "ls-files",
      "--stage",
      "-z",
      "--",
      ...new Set([WORKTREES_FOLDER, ...registered]),
    ],
    env,
  ).pipe(
    Effect.map((out) =>
      out.stdout
        .split("\0")
        .filter((entry) => entry.startsWith("160000 "))
        .map((entry) => entry.slice(entry.indexOf("\t") + 1)),
    ),
  );

/**
 * The folders inside `top` that are the repository's other worktrees and stand as links to a commit
 * in the index `env` names: each is work of its own, never a file of this working tree's. Gram's own
 * (`.worktrees/`) count when their folder is gone too, as after the machine was replaced.
 */
export const worktreeLinks = (top: string, env: Readonly<Record<string, string>> = {}) =>
  Effect.flatMap(registeredInside(top), (registered) => linksIn(top, registered, env));

/**
 * What the working tree at `top` holds that HEAD doesn't, as `git status` lists it, without the
 * repository's other worktrees inside it: empty when it has no changes of its own.
 */
export const ownStatus = (top: string) =>
  Effect.gen(function* () {
    const registered = yield* registeredInside(top);
    const others = new Set([
      ...registered.filter((at) => fs.existsSync(nodePath.join(top, at, ".git"))),
      ...(yield* linksIn(top, registered, {})),
    ]);
    const without = [...others].map((at) => `:(top,exclude,literal)${at}`);
    const out = yield* run(top, [
      ...STRICT_STATUS_ARGS,
      ...(without.length === 0 ? [] : ["--", ":(top)", ...without]),
    ]);
    return out.stdout.trim();
  });

/**
 * The first of the repository's other worktrees inside `top` that a checkout of `commits` would
 * write files over: one of them holds a file in the worktree's folder, or in place of a folder
 * above it. A link to a commit there writes nothing.
 */
export const worktreeInTheWay = (top: string, commits: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const there = (yield* registeredInside(top)).filter((at) =>
      fs.existsSync(nodePath.join(top, at)),
    );
    if (there.length === 0) return undefined;
    const roots = [...new Set(there.map((at) => at.split("/")[0]!))];
    for (const commit of new Set(commits)) {
      const listed = yield* run(top, [
        "--literal-pathspecs",
        "ls-tree",
        "-r",
        "-z",
        "--full-tree",
        commit,
        "--",
        ...roots,
      ]);
      const files = listed.stdout
        .split("\0")
        .filter((entry) => entry !== "" && !entry.startsWith("160000 "))
        .map((entry) => entry.slice(entry.indexOf("\t") + 1));
      const taken = there.find((at) =>
        files.some(
          (file) => isInside(at, file, nodePath.posix) || isInside(file, at, nodePath.posix),
        ),
      );
      if (taken !== undefined) return taken;
    }
    return undefined;
  });
