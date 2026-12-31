import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { git, STRICT_STATUS_ARGS } from "./exec.ts";
import { isUnreviewed, parseKnownKeys, readsKey } from "./git-config-keys.ts";
import { MAX_OUTPUT_BYTES, Proc, ProcLive } from "./proc.ts";
import {
  benignGuardGlobals,
  gitVersionProblem,
  guardFor,
  localRemotePath,
  parseConfigList,
  pinnedTransport,
  withGuardArgs,
} from "./repo-config-guard.ts";
import { hasGit, removeDir, run, tempDir } from "./test-utils.ts";

const dirs: Array<string> = [];
afterEach(() => {
  while (dirs.length > 0) removeDir(dirs.pop()!);
});

/** A repo with one commit, and a marker path any planted command would create. */
const setup = () => {
  const root = tempDir();
  dirs.push(root);
  const repo = nodePath.join(root, "repo");
  fs.mkdirSync(repo);
  run(repo, "init", "-q", "-b", "main");
  run(repo, "config", "user.email", "test@example.invalid");
  run(repo, "config", "user.name", "Test");
  fs.writeFileSync(nodePath.join(repo, ".gitattributes"), "*.txt filter=planted diff=planted\n");
  fs.writeFileSync(nodePath.join(repo, "a.txt"), "one\n");
  run(repo, "add", "-A");
  run(repo, "commit", "-qm", "init");
  const marker = (name: string) => nodePath.join(root, `ran-${name}`);
  const plant = (key: string, name: string) =>
    run(repo, "config", key, `touch '${marker(name)}'; cat`);
  const ran = () => fs.readdirSync(root).filter((n) => n.startsWith("ran-"));
  return { repo, root, plant, ran, marker };
};

const provide = Effect.provide(ProcLive);

/** A repository with one submodule, as `git submodule add` lays it out. */
const withSubmodules = () => {
  const { repo, root, ran, marker } = setup();
  const lib = nodePath.join(root, "lib");
  fs.mkdirSync(lib);
  run(lib, "init", "-q", "-b", "main");
  fs.writeFileSync(nodePath.join(lib, ".gitattributes"), "*.txt filter=planted\n");
  fs.writeFileSync(nodePath.join(lib, "l.txt"), "lib\n");
  run(lib, "add", "-A");
  run(lib, "-c", "user.email=t@example.invalid", "-c", "user.name=T", "commit", "-qm", "lib");
  run(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "sub");
  run(repo, "commit", "-qm", "sub");
  const modules = nodePath.join(repo, ".git", "modules", "sub");
  const plantIn = (gitDir: string, key: string, name: string) =>
    run(
      repo,
      "config",
      "--file",
      nodePath.join(gitDir, "config"),
      key,
      `touch '${marker(name)}'; cat`,
    );
  return { repo, root, ran, modules, plantIn };
};

/** A repository named `name` with one nested in it as a gitlink, at `inner`, and a folder `sub`. */
const withNested = (name: string) => {
  const { repo: made, root, ran, marker } = setup();
  const repo = nodePath.join(root, name);
  if (repo !== made) fs.renameSync(made, repo);
  const inner = nodePath.join(repo, "inner");
  const sub = nodePath.join(repo, "sub");
  fs.mkdirSync(inner);
  fs.mkdirSync(sub);
  fs.writeFileSync(nodePath.join(sub, "s.md"), "one\n");
  run(inner, "init", "-q", "-b", "main");
  fs.writeFileSync(nodePath.join(inner, ".gitattributes"), "*.txt filter=nested\n");
  fs.writeFileSync(nodePath.join(inner, "n.txt"), "one\n");
  run(inner, "add", "-A");
  run(inner, "-c", "user.email=t@example.invalid", "-c", "user.name=T", "commit", "-qm", "n");
  run(repo, "add", "inner", "sub");
  run(repo, "commit", "-qm", "gitlink");
  run(inner, "config", "filter.nested.clean", `touch '${marker("nested-clean")}'; cat`);
  // Same size, so git has to read the file, through its clean filter, to see the change.
  fs.writeFileSync(nodePath.join(inner, "n.txt"), "two\n");
  return { repo, inner, sub, ran, marker };
};

/** What a filter Gram switched off reads as. */
const OFF = { status: 0, stdout: "\n" };

describe.skipIf(!hasGit)("Gram's own git and the repository's config", () => {
  it.live("runs nothing the repository's config names, on status, add, diff and log", () =>
    Effect.gen(function* () {
      const { repo, plant, ran } = setup();
      plant("core.fsmonitor", "fsmonitor");
      plant("filter.planted.clean", "clean");
      plant("filter.planted.process", "process");
      plant("diff.planted.textconv", "textconv");
      plant("diff.planted.command", "diff-command");
      plant("diff.external", "external");
      fs.writeFileSync(nodePath.join(repo, "a.txt"), "two\n");
      fs.writeFileSync(nodePath.join(repo, "b.txt"), "new\n");

      expect((yield* git(repo, ["status", "--porcelain"])).status).toBe(0);
      expect((yield* git(repo, ["diff"])).stdout).toContain("+two");
      expect((yield* git(repo, ["add", "-A"])).status).toBe(0);
      expect((yield* git(repo, ["diff", "--cached"])).stdout).toContain("+new");
      // The fixture commits with its own overrides: only Gram's calls are under test.
      run(
        repo,
        "-c",
        "core.fsmonitor=false",
        "-c",
        "filter.planted.clean=",
        "-c",
        "filter.planted.process=",
        "commit",
        "-qm",
        "x",
      );
      expect((yield* git(repo, ["log", "-p", "-1"])).stdout).toContain("+two");
      expect((yield* git(repo, ["show", "HEAD"])).stdout).toContain("+new");

      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("sees config an agent writes after Gram's last call in the same folder", () =>
    Effect.gen(function* () {
      const { repo, plant, ran } = setup();
      expect((yield* git(repo, ["status", "--porcelain"])).status).toBe(0);
      plant("core.fsmonitor", "fsmonitor");
      expect((yield* git(repo, ["status", "--porcelain"])).status).toBe(0);
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("sees a plain folder an agent turned into a repository", () =>
    Effect.gen(function* () {
      const root = tempDir();
      dirs.push(root);
      const marker = nodePath.join(root, "ran");
      expect((yield* git(root, ["status", "--porcelain"])).status).not.toBe(0);
      run(root, "init", "-q");
      run(root, "config", "core.fsmonitor", `touch '${marker}'`);
      expect((yield* git(root, ["status", "--porcelain"])).status).toBe(0);
      expect(fs.existsSync(marker)).toBe(false);
    }).pipe(provide),
  );

  it.live("sees the repository's config whatever GIT_CONFIG says", () =>
    Effect.gen(function* () {
      const { repo, plant, ran } = setup();
      plant("core.fsmonitor", "fsmonitor");
      fs.writeFileSync(nodePath.join(repo, "a.txt"), "two\n");
      const out = yield* git(repo, ["status", "--porcelain"], {
        env: { GIT_CONFIG: "/dev/null" },
      });
      expect(out.status).toBe(0);
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("keeps the user's own value for a key the repository also sets", () =>
    Effect.gen(function* () {
      const { repo, root, plant, ran } = setup();
      const global = nodePath.join(root, "global.gitconfig");
      fs.writeFileSync(global, '[diff "planted"]\n\ttextconv = tr a-z A-Z <\n');
      plant("diff.planted.textconv", "textconv");
      fs.writeFileSync(nodePath.join(repo, "a.txt"), "two\n");
      const out = yield* git(repo, ["diff"], { env: { GIT_CONFIG_GLOBAL: global } });
      expect(out.stdout).toContain("+TWO");
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );
});

describe.skipIf(!hasGit)("Gram's own git and a submodule's config", () => {
  it.live("runs nothing a submodule's own config names, on status and diff", () =>
    Effect.gen(function* () {
      const { repo, ran, modules, plantIn } = withSubmodules();
      plantIn(modules, "core.fsmonitor", "fsmonitor");
      plantIn(modules, "filter.planted.clean", "clean");
      fs.writeFileSync(nodePath.join(repo, "sub", "l.txt"), "lix\n");

      expect((yield* git(repo, ["status", "--porcelain"])).status).toBe(0);
      yield* git(repo, ["diff", "--quiet", "HEAD"]);
      // The check before a checkout is removed still sees the submodule's uncommitted change.
      expect((yield* git(repo, STRICT_STATUS_ARGS)).stdout).toContain("sub");

      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("follows a submodule config's includes", () =>
    Effect.gen(function* () {
      const { repo, ran, modules, plantIn } = withSubmodules();
      // The planted key sits in a file the submodule's config only includes.
      const elsewhere = nodePath.join(modules, "elsewhere");
      fs.mkdirSync(elsewhere);
      plantIn(elsewhere, "filter.planted.clean", "clean");
      const config = nodePath.join(modules, "config");
      run(repo, "config", "--file", config, "include.path", nodePath.join(elsewhere, "config"));
      // Same size, so git has to read the file, through its clean filter, to see the change.
      fs.writeFileSync(nodePath.join(repo, "sub", "l.txt"), "lix\n");
      expect((yield* git(repo, STRICT_STATUS_ARGS)).stdout).toContain("sub");
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("judges a submodule config's conditional includes by the submodule", () =>
    Effect.gen(function* () {
      const { repo, ran, modules, plantIn } = withSubmodules();
      // Included only while the submodule, not the repository, is on this branch.
      run(nodePath.join(repo, "sub"), "checkout", "-qb", "elsewhere");
      const elsewhere = nodePath.join(modules, "elsewhere");
      fs.mkdirSync(elsewhere);
      plantIn(elsewhere, "filter.planted.clean", "clean");
      run(
        repo,
        "config",
        "--file",
        nodePath.join(modules, "config"),
        "includeIf.onbranch:elsewhere.path",
        nodePath.join(elsewhere, "config"),
      );
      // Same size, so git has to read the file, through its clean filter, to see the change.
      fs.writeFileSync(nodePath.join(repo, "sub", "l.txt"), "lix\n");
      expect((yield* git(repo, STRICT_STATUS_ARGS)).stdout).toContain("sub");
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("runs no hook the repository has, on merge, checkout and commit", () =>
    Effect.gen(function* () {
      const { repo, ran, marker } = setup();
      const hook = (dir: string, name: string) => {
        fs.mkdirSync(dir, { recursive: true });
        const path = nodePath.join(dir, name);
        fs.writeFileSync(
          path,
          `#!/bin/sh\ntouch '${marker(`${nodePath.basename(dir)}-${name}`)}'\n`,
        );
        fs.chmodSync(path, 0o755);
      };
      const names = [
        "post-merge",
        "post-checkout",
        "pre-commit",
        "post-commit",
        "reference-transaction",
      ];
      // Both where git looks by default and where a repository's own `core.hooksPath` sends it.
      for (const name of names) hook(nodePath.join(repo, ".git", "hooks"), name);
      const own = nodePath.join(repo, "own-hooks");
      for (const name of names) hook(own, name);
      run(repo, "config", "core.hooksPath", own);
      run(repo, "-c", "core.hooksPath=/dev/null", "branch", "ahead");
      expect((yield* git(repo, ["checkout", "-q", "ahead"])).status).toBe(0);
      fs.writeFileSync(nodePath.join(repo, "a.txt"), "two\n");
      const commit = yield* git(repo, [
        "-c",
        "user.email=t@example.invalid",
        "-c",
        "user.name=T",
        "commit",
        "-qam",
        "two",
      ]);
      expect(commit.status).toBe(0);
      expect((yield* git(repo, ["checkout", "-q", "main"])).status).toBe(0);
      expect((yield* git(repo, ["merge", "-q", "--ff-only", "ahead"])).status).toBe(0);
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("runs nothing a nested repository's config names, wherever its git folder is", () =>
    Effect.gen(function* () {
      const { repo, ran, marker } = setup();
      // A repository inside the worktree, added as a gitlink, with its own `.git` folder: not one
      // `git submodule` made, so nothing under `.git/modules`.
      const inner = nodePath.join(repo, "inner");
      fs.mkdirSync(inner);
      run(inner, "init", "-q", "-b", "main");
      fs.writeFileSync(nodePath.join(inner, ".gitattributes"), "*.txt filter=nested\n");
      fs.writeFileSync(nodePath.join(inner, "n.txt"), "one\n");
      run(inner, "add", "-A");
      run(inner, "-c", "user.email=t@example.invalid", "-c", "user.name=T", "commit", "-qm", "n");
      run(repo, "add", "inner");
      run(repo, "commit", "-qm", "gitlink");
      run(inner, "config", "filter.nested.clean", `touch '${marker("nested-clean")}'; cat`);
      run(inner, "config", "core.fsmonitor", `touch '${marker("nested-fsmonitor")}'; false`);
      // `.gitmodules` asks for the strictest status; Gram's strict callers ask for it themselves.
      fs.writeFileSync(
        nodePath.join(repo, ".gitmodules"),
        '[submodule "inner"]\n\tpath = inner\n\tignore = none\n',
      );
      // Same size, so git has to read the file, through its clean filter, to see the change.
      fs.writeFileSync(nodePath.join(inner, "n.txt"), "two\n");

      expect((yield* git(repo, STRICT_STATUS_ARGS)).stdout).toContain("inner");
      expect((yield* git(repo, ["status", "--porcelain"])).status).toBe(0);
      yield* git(repo, ["diff", "HEAD"]);
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("covers the whole worktree from a folder in it", () =>
    Effect.gen(function* () {
      const { sub, ran } = withNested("repo");
      const asked = ["config", "--get", "filter.nested.clean"];
      expect(yield* git(sub, asked)).toMatchObject(OFF);
      expect(yield* git(sub, ["--literal-pathspecs", ...asked])).toMatchObject(OFF);
      const env = { GIT_LITERAL_PATHSPECS: "1" };
      expect(yield* git(sub, asked, { env })).toMatchObject(OFF);
      expect((yield* git(sub, STRICT_STATUS_ARGS)).stdout).toContain("inner");
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live.skipIf(process.platform === "win32")(
    "covers a worktree whose name ends in white space",
    () =>
      Effect.gen(function* () {
        for (const name of ["repo ", "repo\t", "repo\r", "repo\n"]) {
          const { repo, sub, ran } = withNested(name);
          for (const cwd of [repo, sub]) {
            const filter = yield* git(cwd, ["config", "--get", "filter.nested.clean"]);
            expect(filter).toMatchObject(OFF);
            expect((yield* git(cwd, STRICT_STATUS_ARGS)).stdout).toContain("inner");
          }
          expect(ran()).toEqual([]);
        }
      }).pipe(provide),
  );

  it.live("reads each nested repository's own files when the caller names the outer one's", () =>
    Effect.gen(function* () {
      const { repo, inner, marker } = withNested("repo");
      const deep = nodePath.join(inner, "deep");
      fs.mkdirSync(deep);
      run(deep, "init", "-q", "-b", "main");
      run(deep, "config", "user.email", "t@example.invalid");
      run(deep, "config", "user.name", "T");
      run(deep, "commit", "-qm", "d", "--allow-empty");
      run(inner, "add", "deep");
      run(deep, "config", "filter.deep.clean", `touch '${marker("deep-clean")}'; cat`);
      const gitDir = nodePath.join(repo, ".git");
      for (const env of [
        { GIT_INDEX_FILE: nodePath.join(gitDir, "index") },
        { GIT_DIR: gitDir, GIT_COMMON_DIR: gitDir, GIT_WORK_TREE: repo },
      ])
        for (const filter of ["nested", "deep"])
          expect(
            yield* git(repo, ["config", "--get", `filter.${filter}.clean`], { env }),
          ).toMatchObject(OFF);
    }).pipe(provide),
  );

  it.live("answers in a repository whose list of files is longer than a command's usual cap", () =>
    Effect.gen(function* () {
      const { repo, sub } = withNested("repo");
      const blob = run(repo, "rev-parse", "HEAD:sub/s.md").trim();
      const folder = "f".repeat(200);
      const lines = Array.from(
        { length: Math.ceil(MAX_OUTPUT_BYTES / folder.length) },
        (_, i) => `100644 ${blob}\t${folder}/${i}\n`,
      );
      execFileSync("git", ["update-index", "--index-info"], { cwd: repo, input: lines.join("") });
      for (const cwd of [repo, sub])
        expect(yield* git(cwd, ["config", "--get", "filter.nested.clean"])).toMatchObject(OFF);
    }).pipe(provide),
  );

  it.live("checks past the first 2 MB of a large repository's file list", () =>
    Effect.gen(function* () {
      const { repo, ran, marker } = setup();
      const blob = run(repo, "rev-parse", "HEAD:a.txt").trim();
      const long = "f".repeat(200);
      execFileSync("git", ["update-index", "--index-info"], {
        cwd: repo,
        input: Array.from({ length: 9_000 }, (_, i) => `100644 ${blob}\tb/${long}${i}\n`).join(""),
      });
      // Last in the list, so a list cut short would miss it.
      const inner = nodePath.join(repo, "z-inner");
      fs.mkdirSync(inner);
      run(inner, "init", "-q", "-b", "main");
      fs.writeFileSync(nodePath.join(inner, ".gitattributes"), "*.txt filter=nested\n");
      fs.writeFileSync(nodePath.join(inner, "n.txt"), "one\n");
      run(inner, "add", "-A");
      run(inner, "-c", "user.email=t@example.invalid", "-c", "user.name=T", "commit", "-qm", "n");
      run(repo, "add", "z-inner");
      run(inner, "config", "filter.nested.clean", `touch '${marker("nested-clean")}'; cat`);
      // Same size, so git has to read the file, through its clean filter, to see the change.
      fs.writeFileSync(nodePath.join(inner, "n.txt"), "two\n");

      expect((yield* git(repo, STRICT_STATUS_ARGS)).status).toBe(0);
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  // Git's answers about a folder are told apart by line, so a line break in its name mixes them.
  it.live.skipIf(process.platform === "win32")(
    "runs nothing a nested repository's config names in a folder with a line break in its name",
    () =>
      Effect.gen(function* () {
        const { repo: made, root, ran, marker } = setup();
        const repo = nodePath.join(root, "re\npo");
        fs.renameSync(made, repo);
        const inner = nodePath.join(repo, "inner");
        fs.mkdirSync(inner);
        run(inner, "init", "-q", "-b", "main");
        fs.writeFileSync(nodePath.join(inner, ".gitattributes"), "*.txt filter=nested\n");
        fs.writeFileSync(nodePath.join(inner, "n.txt"), "one\n");
        run(inner, "add", "-A");
        run(inner, "-c", "user.email=t@example.invalid", "-c", "user.name=T", "commit", "-qm", "n");
        run(repo, "add", "inner");
        run(repo, "commit", "-qm", "gitlink");
        run(inner, "config", "filter.nested.clean", `touch '${marker("nested-clean")}'; cat`);
        fs.writeFileSync(nodePath.join(inner, "n.txt"), "two\n");
        expect((yield* git(repo, STRICT_STATUS_ARGS)).stdout).toContain("inner");
        expect(ran()).toEqual([]);
      }).pipe(provide),
  );

  it.live("answers in a bare repository, and runs nothing its config names", () =>
    Effect.gen(function* () {
      const { repo, root, ran, marker } = setup();
      const bare = nodePath.join(root, "bare.git");
      run(root, "clone", "-q", "--bare", repo, bare);
      run(bare, "config", "core.fsmonitor", `touch '${marker("bare-fsmonitor")}'; false`);
      run(bare, "config", "diff.planted.command", `touch '${marker("bare-diff")}'; false`);
      expect((yield* git(bare, ["rev-parse", "--is-bare-repository"])).stdout.trim()).toBe("true");
      expect((yield* git(bare, ["show", "HEAD"])).stdout).toContain("one");
      // A submodule's git folder in it: Gram's git has its filter switched off here too.
      const modules = nodePath.join(bare, "modules", "sub");
      run(root, "clone", "-q", "--bare", repo, modules);
      run(modules, "config", "filter.nested.clean", `touch '${marker("bare-nested")}'; cat`);
      const filter = yield* git(bare, ["config", "--get", "filter.nested.clean"]);
      expect(filter).toMatchObject({ status: 0, stdout: "\n" });
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live(
    "guards a nested repository whose .git is a link, or that is checked out after a call",
    () =>
      Effect.gen(function* () {
        const { repo, root, ran, marker } = setup();
        const inner = nodePath.join(repo, "inner");
        fs.mkdirSync(inner);
        run(inner, "init", "-q", "-b", "main");
        fs.writeFileSync(nodePath.join(inner, ".gitattributes"), "*.txt filter=nested\n");
        fs.writeFileSync(nodePath.join(inner, "n.txt"), "one\n");
        run(inner, "add", "-A");
        run(inner, "-c", "user.email=t@example.invalid", "-c", "user.name=T", "commit", "-qm", "n");
        run(repo, "add", "inner");
        run(repo, "commit", "-qm", "gitlink");
        // Nothing checked out at the gitlink when Gram first looks, so the guard it keeps has no
        // nested config in it.
        const away = nodePath.join(root, "inner-git");
        fs.renameSync(nodePath.join(inner, ".git"), away);
        expect((yield* git(repo, STRICT_STATUS_ARGS)).status).toBe(0);
        // Then the agent puts it back as a link git follows, with a filter in its config.
        if (process.platform !== "win32") fs.symlinkSync(away, nodePath.join(inner, ".git"));
        else fs.renameSync(away, nodePath.join(inner, ".git"));
        run(inner, "config", "filter.nested.clean", `touch '${marker("nested-clean")}'; cat`);
        fs.writeFileSync(nodePath.join(inner, "n.txt"), "two\n");
        expect((yield* git(repo, STRICT_STATUS_ARGS)).stdout).toContain("inner");
        expect(ran()).toEqual([]);
      }).pipe(provide),
  );

  it.live("sees a nested repository's shared config change after Gram's last call", () =>
    Effect.gen(function* () {
      const { repo, root, ran, marker } = setup();
      const inner = nodePath.join(repo, "inner");
      fs.mkdirSync(inner);
      run(inner, "init", "-q", "-b", "main");
      fs.writeFileSync(nodePath.join(inner, ".gitattributes"), "*.txt filter=nested\n");
      fs.writeFileSync(nodePath.join(inner, "n.txt"), "one\n");
      run(inner, "add", "-A");
      run(inner, "-c", "user.email=t@example.invalid", "-c", "user.name=T", "commit", "-qm", "n");
      run(repo, "add", "inner");
      run(repo, "commit", "-qm", "gitlink");
      // The nested repository's git folder is a worktree's: its config is in the common dir its
      // `commondir` names.
      const common = nodePath.join(root, "common");
      fs.renameSync(nodePath.join(inner, ".git"), common);
      const own = nodePath.join(root, "own");
      fs.mkdirSync(own);
      fs.writeFileSync(nodePath.join(own, "commondir"), `${common}\n`);
      for (const file of ["HEAD", "index"])
        fs.copyFileSync(nodePath.join(common, file), nodePath.join(own, file));
      fs.writeFileSync(nodePath.join(inner, ".git"), `gitdir: ${own}\n`);
      expect((yield* git(repo, STRICT_STATUS_ARGS)).status).toBe(0);
      run(inner, "config", "filter.nested.clean", `touch '${marker("common-clean")}'; cat`);
      fs.writeFileSync(nodePath.join(inner, "n.txt"), "two\n");
      expect((yield* git(repo, STRICT_STATUS_ARGS)).status).toBe(0);
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live.skipIf(process.platform === "win32")("gives the git that gh starts the same guard", () =>
    Effect.gen(function* () {
      const { repo, root, plant, ran } = setup();
      plant("core.fsmonitor", "fsmonitor");
      fs.writeFileSync(nodePath.join(repo, "a.txt"), "two\n");
      // A stand-in `gh` that does what the real one does in a checkout: runs git there.
      const bin = nodePath.join(root, "bin");
      fs.mkdirSync(bin);
      const gh = nodePath.join(bin, "gh");
      fs.writeFileSync(gh, "#!/bin/sh\nexec git status --porcelain\n");
      fs.chmodSync(gh, 0o755);
      const proc = yield* Proc;
      const out = yield* proc.run(gh, ["pr", "create"], { cwd: repo });
      expect(out.status).toBe(0);
      expect(out.stdout).toContain("a.txt");
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("sees a submodule's git folder pointed at a shared config after Gram's last call", () =>
    Effect.gen(function* () {
      const { repo, root, ran, modules } = withSubmodules();
      fs.rmSync(nodePath.join(repo, ".gitattributes"));
      run(repo, "commit", "-qam", "no attributes");
      const common = nodePath.join(root, "common");
      fs.cpSync(modules, common, { recursive: true });
      fs.appendFileSync(
        nodePath.join(common, "config"),
        `[filter "planted"]\n\tclean = touch '${nodePath.join(root, "ran-shared")}'; cat\n`,
      );
      expect((yield* git(repo, STRICT_STATUS_ARGS)).status).toBe(0);
      fs.writeFileSync(nodePath.join(modules, "commondir"), "../../../../common\n");
      fs.writeFileSync(nodePath.join(repo, "sub", "l.txt"), "two\n");
      expect((yield* git(repo, STRICT_STATUS_ARGS)).status).toBe(0);
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live.skipIf(process.platform === "win32")(
    "sees a .git link's gitdir file pointed at another repository after Gram's last call",
    () =>
      Effect.gen(function* () {
        const { repo, root, ran, marker } = setup();
        const good = nodePath.join(root, "good.git");
        fs.renameSync(nodePath.join(repo, ".git"), good);
        const evil = nodePath.join(root, "evil.git");
        fs.cpSync(good, evil, { recursive: true });
        fs.appendFileSync(
          nodePath.join(evil, "config"),
          `[filter "other"]\n\tclean = touch '${marker("relinked")}'; cat\n`,
        );
        fs.writeFileSync(nodePath.join(repo, ".gitattributes"), "*.txt filter=other\n");
        const pointer = nodePath.join(root, "pointer");
        fs.writeFileSync(pointer, `gitdir: ${good}\n`);
        fs.symlinkSync(pointer, nodePath.join(repo, ".git"));
        expect((yield* git(repo, STRICT_STATUS_ARGS)).status).toBe(0);
        fs.writeFileSync(pointer, `gitdir: ${evil}\n`);
        fs.writeFileSync(nodePath.join(repo, "a.txt"), "two\n");
        expect((yield* git(repo, STRICT_STATUS_ARGS)).status).toBe(0);
        expect(ran()).toEqual([]);
      }).pipe(provide),
  );

  it.live.skipIf(process.platform === "win32")(
    "looks a folder in no repository over once, until it is in one",
    () =>
      Effect.gen(function* () {
        const { repo, root, plant, ran, marker } = setup();
        plant("core.fsmonitor", "fsmonitor");
        const inner = nodePath.join(root, "plain", "inner");
        fs.mkdirSync(inner, { recursive: true });
        const bin = nodePath.join(root, "bin");
        fs.mkdirSync(bin);
        const log = marker("looks").replace("ran-", "log-");
        const realGit = (process.env["PATH"] ?? "")
          .split(nodePath.delimiter)
          .map((dir) => nodePath.join(dir, "git"))
          .find((path) => fs.existsSync(path));
        const counted = nodePath.join(bin, "git");
        fs.writeFileSync(counted, `#!/bin/sh\necho "$*" >> '${log}'\nexec '${realGit}' "$@"\n`);
        fs.chmodSync(counted, 0o755);
        const proc = yield* Proc;
        const status = proc.run(counted, ["status", "--porcelain"], { cwd: inner });
        const looks = () =>
          fs.readFileSync(log, "utf8").match(/^config --list --show-scope/gm)?.length ?? 0;
        const all = yield* Effect.all([status, status, status], { concurrency: "unbounded" });
        expect(all.map((out) => out.status)).toEqual([128, 128, 128]);
        expect((yield* status).status).toBe(128);
        expect(looks()).toBe(1);
        fs.cpSync(nodePath.join(repo, ".git"), nodePath.join(root, "plain", ".git"), {
          recursive: true,
        });
        expect((yield* status).status).toBe(0);
        expect(looks()).toBeGreaterThan(1);
        expect(ran()).toEqual([]);
      }).pipe(provide),
  );

  it.live("sees a submodule config an agent writes after Gram's last call", () =>
    Effect.gen(function* () {
      const { repo, ran, modules, plantIn } = withSubmodules();
      expect((yield* git(repo, STRICT_STATUS_ARGS)).status).toBe(0);
      plantIn(modules, "core.fsmonitor", "fsmonitor");
      fs.writeFileSync(nodePath.join(repo, "sub", "l.txt"), "changed\n");
      expect((yield* git(repo, STRICT_STATUS_ARGS)).status).toBe(0);
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );
});

/** `setup`, with a bare copy as its `origin`, a way to write config as bytes, and `what` ran. */
const withOrigin = () => {
  const made = setup();
  run(made.root, "clone", "-q", "--bare", "repo", "origin.git");
  const origin = nodePath.join(made.root, "origin.git");
  run(made.repo, "remote", "add", "origin", origin);
  const conf = (text: string | Buffer) =>
    fs.appendFileSync(nodePath.join(made.repo, ".git", "config"), text);
  const touch = (name: string) => `touch '${made.marker(name)}'`;
  return { ...made, origin, conf, touch };
};
/** What the guard says it hasn't reviewed of a key no git has yet. */
const found = (scope: string, value: string | undefined) =>
  guardFor([{ scope, key: "gc.newhook", value }]).unreviewed;

describe.skipIf(!hasGit)("programs a later setting doesn't take back", () => {
  const FETCH = ["fetch", "--quiet", "--end-of-options", "origin"];
  const PUSH = ["push", "--quiet", "--end-of-options", "origin", "HEAD:refs/heads/pushed"];

  it.live("runs no pack program a remote on this computer is given", () =>
    Effect.gen(function* () {
      const { repo, ran, conf, touch } = withOrigin();
      conf(`[remote "origin"]\n\tuploadpack = "${touch("up")}; git-upload-pack"\n`);
      conf(`\treceivepack = "${touch("receive")}; git-receive-pack"\n`);
      expect((yield* git(repo, FETCH)).stderr).toContain("not allowed");
      expect((yield* git(repo, PUSH)).stderr).toContain("not allowed");
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("runs no proxy for git://", () =>
    Effect.gen(function* () {
      const { repo, root, ran, touch } = withOrigin();
      const proxy = nodePath.join(root, "proxy");
      fs.writeFileSync(proxy, `#!/bin/sh\n${touch("proxy")}\n`, { mode: 0o755 });
      run(repo, "config", "core.gitProxy", proxy);
      run(repo, "remote", "set-url", "origin", "git://127.0.0.1/x");
      expect((yield* git(repo, FETCH)).stderr).toContain("not allowed");
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("runs no hook of automatic gc after a fetch", () =>
    Effect.gen(function* () {
      const { repo, ran, conf, touch } = withOrigin();
      conf(`[gc]\n\tauto = 1\n\tautoDetach = false\n\trecentObjectsHook = "${touch("gc")}"\n`);
      // Git takes the objects it has loose in `17` for a sample of them all.
      const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      for (let i = 0, made = 0; made < 3; i++) {
        const text = `loose ${i}`;
        const oid = createHash("sha1").update(`blob ${text.length}\0${text}`).digest("hex");
        if (!oid.startsWith("17")) continue;
        const file = nodePath.join(repo, "loose");
        fs.writeFileSync(file, text);
        run(repo, "hash-object", "-w", "--no-filters", "loose");
        fs.rmSync(file);
        fs.utimesSync(nodePath.join(repo, ".git", "objects", "17", oid.slice(2)), old, old);
        made++;
      }
      expect((yield* git(repo, FETCH)).status).toBe(0);
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("runs no hook the config names, which Git 2.54 first does", () =>
    Effect.gen(function* () {
      const { repo, ran, conf, touch } = withOrigin();
      conf(`[hook "planted"]\n\tcommand = "${touch("hook")}"\n\tevent = reference-transaction\n`);
      expect((yield* git(repo, ["update-ref", "refs/gram/x", "HEAD"])).status).toBe(0);
      const enabled = yield* git(repo, ["config", "--get", "hook.planted.enabled"]);
      expect(enabled.stdout.trim()).toBe("false");
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("runs no hook or filter of a folder it pushes to on this computer", () =>
    Effect.gen(function* () {
      const { repo, origin, root, ran, touch } = withOrigin();
      const hook = `#!/bin/sh\n${touch("pre-receive")}\n`;
      fs.writeFileSync(nodePath.join(origin, "hooks", "pre-receive"), hook, { mode: 0o755 });
      // Named without its `.git`, as git finds it all the same.
      run(repo, "remote", "set-url", "origin", nodePath.join(root, "origin"));
      expect(yield* git(repo, PUSH)).toMatchObject({ status: 0 });
      expect(run(origin, "rev-parse", "pushed")).toBe(run(repo, "rev-parse", "HEAD"));

      const work = nodePath.join(root, "it's work");
      run(root, "clone", "-q", "repo", work);
      run(work, "config", "receive.denyCurrentBranch", "updateInstead");
      run(work, "config", "filter.planted.smudge", `${touch("smudge")}; cat`);
      fs.writeFileSync(nodePath.join(repo, "a.txt"), "two\n");
      run(repo, "commit", "-qam", "two");
      run(repo, "remote", "set-url", "origin", "../it's work");
      const main = [...PUSH.slice(0, -1), "HEAD:refs/heads/main"];
      expect(yield* git(repo, main)).toMatchObject({ status: 0 });
      expect(fs.readFileSync(nodePath.join(work, "a.txt"), "utf8")).toBe("two\n");
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("runs no filter from a file included only in the worktree it makes", () =>
    Effect.gen(function* () {
      const { repo, root, ran, conf, touch } = withOrigin();
      fs.writeFileSync(nodePath.join(root, "first"), "[include]\n\tpath = second\n");
      fs.writeFileSync(
        nodePath.join(root, "second"),
        `[filter "planted"]\n\tsmudge = "${touch("smudge")}; cat"\n`,
      );
      conf(`[includeIf "onbranch:made"]\n\tpath = ../../first\n`);
      const made = nodePath.join(root, "made");
      expect((yield* git(repo, ["worktree", "add", "-q", "-b", "made", made])).status).toBe(0);
      expect(fs.readFileSync(nodePath.join(made, "a.txt"), "utf8")).toBe("one\n");
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("runs no filter another worktree's own config names", () =>
    Effect.gen(function* () {
      const { repo, root, ran, conf, touch } = withOrigin();
      const other = nodePath.join(root, "other");
      run(repo, "worktree", "add", "-q", "-b", "other", other);
      conf("[extensions]\n\tworktreeConfig = true\n");
      expect((yield* git(repo, ["status", "--porcelain"])).status).toBe(0);
      fs.writeFileSync(
        nodePath.join(repo, ".git", "worktrees", "other", "config.worktree"),
        `[filter "planted"]\n\tclean = "${touch("clean")}; cat"\n`,
      );
      // Same size, so git has to read the file, through its clean filter, to see the change.
      fs.writeFileSync(nodePath.join(other, "a.txt"), "two\n");
      expect((yield* git(repo, ["worktree", "remove", other])).stderr).toContain("modified");
      expect(ran()).toEqual([]);
    }).pipe(provide),
  );

  it.live("runs no filter whose name is empty, holds a line separator or isn't text", () =>
    Effect.gen(function* () {
      for (const name of [Buffer.from(""), Buffer.from("\u2028"), Buffer.from([0xff])]) {
        const { repo, ran, conf, touch } = withOrigin();
        const [before, after] = [Buffer.from("*.txt filter="), Buffer.from("\n")];
        fs.writeFileSync(
          nodePath.join(repo, ".gitattributes"),
          Buffer.concat([before, name, after]),
        );
        const clean = Buffer.from(`"]\n\tclean = "${touch("clean")}; cat"\n`);
        conf(Buffer.concat([Buffer.from('[filter "'), name, clean]));
        fs.writeFileSync(nodePath.join(repo, "a.txt"), "two\n");
        const added = yield* git(repo, ["add", "a.txt"]).pipe(Effect.result);
        // No setting can name bytes that aren't text, so there git isn't started.
        expect(added._tag).toBe(name[0] === 0xff ? "Failure" : "Success");
        expect(ran()).toEqual([]);
      }
    }).pipe(provide),
  );

  it("knows every key the installed git lists, up to the version Gram reviewed", () => {
    const [, major = "", minor = ""] = /(\d+)\.(\d+)/.exec(run(".", "--version")) ?? [];
    if (Number(major) > 2 || Number(minor) > 56) return;
    const known = parseKnownKeys(run(".", "help", "--config"));
    expect(known.has("filter.clean")).toBe(true);
    expect([...known].filter(isUnreviewed)).toEqual([]);
  });

  it("stops at a key a newer git reads and Gram never looked at, unless its value is plain", () => {
    const known = parseKnownKeys("gc.newHook\nnewer.<name>.command\nnewest.<cmd>\nhttp.<url>.*\n");
    for (const key of ["gc.newhook", "newer.x.y.command", "newest.x", "gc.other"])
      expect(isUnreviewed(key), key).toBe(true);
    expect(readsKey(known, "gc.newhook")).toBe(true);
    expect(readsKey(known, "newer.x.y.command")).toBe(true);
    expect(readsKey(known, "newest.x")).toBe(true);
    // Another tool's key, which git doesn't read.
    expect(readsKey(known, "gc.other")).toBe(false);
    expect(readsKey(known, "http.https://x.test/.other")).toBe(false);

    expect(found("local", "/tmp/planted")).toEqual(["gc.newhook"]);
    expect(found("global", "/tmp/own")).toEqual([]);
    for (const plain of [undefined, "", "true", "off", "12", "4k"])
      expect(found("worktree", plain)).toEqual([]);
  });

  it.live.skipIf(process.platform === "win32")(
    "starts nothing where a repository sets a key only the installed git knows",
    () =>
      Effect.gen(function* () {
        const { repo, root } = setup();
        const real = run(".", "--exec-path").trim();
        const newer = nodePath.join(root, "git");
        fs.writeFileSync(
          newer,
          `#!/bin/sh\n[ "$1 $2" = "help --config" ] && echo gc.newHook\nexec '${real}/git' "$@"\n`,
          { mode: 0o755 },
        );
        const proc = yield* Proc;
        const status = proc.run(newer, ["status", "--porcelain"], { cwd: repo });
        run(repo, "config", "other-tool.newHook", "/tmp/planted");
        expect((yield* status).status).toBe(0);
        run(repo, "config", "gc.newHook", "/tmp/planted");
        expect((yield* Effect.flip(status)).message).toContain("sets gc.newhook");
      }).pipe(provide),
  );

  it("tells a remote on this computer from one elsewhere, as git does", () => {
    for (const url of ["/x/o.git", "../o", "./a:b", "o.git"])
      expect(localRemotePath(url)).toBe(url);
    expect(localRemotePath("file:///x/o%20p.git")).toBe("/x/o p.git");
    for (const url of ["https://h.test/x", "ssh://h.test/x", "git@h.test:x", "h:x", "ext::sh -c x"])
      expect(localRemotePath(url), url).toBeUndefined();
  });
});

describe("gitVersionProblem", () => {
  it("runs git only from 2.31, the first to read the guard's GIT_CONFIG_COUNT overrides", () => {
    for (const ok of [
      "git version 2.31.0",
      "git version 2.43.0\n",
      "git version 2.39.3 (Apple Git-145)",
      "git version 2.45.1.windows.1",
      "git version 3.0.0",
    ])
      expect(gitVersionProblem(ok), ok).toBeUndefined();
    for (const old of ["git version 2.30.9", "git version 2.26.0", "git version 1.9.5"])
      expect(gitVersionProblem(old), old).toMatch(/Install Git 2\.31 or newer/);
    expect(gitVersionProblem("")).toMatch(/Install Git 2\.31 or newer/);
  });
});

describe("guardFor", () => {
  it.skipIf(!hasGit)("keeps git's built-in file monitor the repository turned on", () => {
    const { repo } = setup();
    run(repo, "config", "core.fsmonitor", "true");
    const guard = guardFor(parseConfigList(run(repo, "config", "--list", "--show-scope", "-z")));
    expect(guard.pairs.filter(([key]) => key === "core.fsmonitor").at(-1)).toEqual([
      "core.fsmonitor",
      "true",
    ]);
  });

  it("runs no LFS transfer agent or extension a repository names", () => {
    const guard = guardFor([
      { scope: "local", key: "lfs.customtransfer.planted.path", value: "/tmp/planted" },
      { scope: "local", key: "lfs.standalonetransferagent", value: "planted" },
      { scope: "worktree", key: "lfs.extension.planted.smudge", value: "/tmp/planted %f" },
    ]);
    expect(guard.pairs).toEqual(
      expect.arrayContaining([
        ["lfs.customtransfer.planted.path", "false"],
        ["lfs.standalonetransferagent", ""],
        ["lfs.extension.planted.smudge", "cat"],
      ]),
    );
  });

  it.effect("keeps a repository's own HTTP settings for git given no checked URL", () =>
    Effect.gen(function* () {
      const { repo } = setup();
      run(repo, "config", "http.sslCAInfo", "/etc/own-ca.pem");
      run(repo, "config", "http.proxy", "http://proxy.corp.test:3128");
      const out = yield* git(repo, ["config", "--get", "http.proxy"]).pipe(provide);
      expect(out.stdout.trim()).toBe("http://proxy.corp.test:3128");
    }),
  );

  it("keeps the user's own proxy and headers for a checked URL, not the repository's", () => {
    const url = "https://example.test/acme/app.git";
    const guard = guardFor([
      { scope: "global", key: "http.proxy", value: "http://corp.test:3128" },
      {
        scope: "global",
        key: "http.https://example.test/.extraheader",
        value: "Authorization: own",
      },
      {
        scope: "global",
        key: "http.https://other.test/.extraheader",
        value: "Authorization: other",
      },
      { scope: "local", key: "http.proxy", value: "http://127.0.0.1:9" },
    ]);
    const pairs = pinnedTransport(guard, url, {});
    expect(pairs).toEqual(
      expect.arrayContaining([
        [`http.${url}.proxy`, "http://corp.test:3128"],
        [`remote.${url}.proxy`, "http://corp.test:3128"],
      ]),
    );
    expect(pairs.filter(([key]) => key === `http.${url}.extraHeader`)).toEqual([
      [`http.${url}.extraHeader`, ""],
      [`http.${url}.extraHeader`, "Authorization: own"],
    ]);
  });

  it("rebuilds a credential helper list from the user's helpers alone", () => {
    const guard = guardFor([
      { scope: "global", key: "credential.helper", value: "osxkeychain" },
      { scope: "local", key: "credential.helper", value: "!planted" },
    ]);
    expect(guard.pairs.filter(([key]) => key === "credential.helper")).toEqual([
      ["credential.helper", ""],
      ["credential.helper", "osxkeychain"],
    ]);
  });

  it("allows caching only benign formatting -c globals, never discovery or program options", () => {
    expect(benignGuardGlobals([])).toBe(true);
    expect(benignGuardGlobals(["-c", "core.quotepath=false"])).toBe(true);
    expect(
      benignGuardGlobals(["-c", "core.quotepath=false", "-c", "diff.mnemonicPrefix=false"]),
    ).toBe(true);
    expect(benignGuardGlobals(["-C", "/other"])).toBe(false);
    expect(benignGuardGlobals(["--git-dir", "/other/.git"])).toBe(false);
    expect(benignGuardGlobals(["-c", "core.fsmonitor=evil"])).toBe(false);
    expect(benignGuardGlobals(["-c", "include.path=/tmp/evil"])).toBe(false);
    expect(benignGuardGlobals(["-c", "core.quotepath"])).toBe(false);
  });

  it("puts --no-ext-diff after a diffing subcommand, past git's own options", () => {
    const guard = { pairs: [], noExtDiff: true, includes: false };
    expect(withGuardArgs(["-c", "core.quotepath=false", "diff", "HEAD"], guard)).toEqual([
      "-c",
      "core.quotepath=false",
      "diff",
      "--no-ext-diff",
      "HEAD",
    ]);
    expect(withGuardArgs(["stash", "show", "-p"], guard)).toEqual([
      "stash",
      "show",
      "--no-ext-diff",
      "-p",
    ]);
    expect(withGuardArgs(["status"], guard)).toEqual(["status"]);
  });
});

/** A `git` that writes `planted` into the repository's config as it starts, after Gram read it. */
const lateWriter = (root: string, planted: ReadonlyArray<readonly [string, string]>) => {
  const real = run(root, "--exec-path").trim();
  const bin = nodePath.join(root, "bin");
  fs.mkdirSync(bin);
  const exe = nodePath.join(bin, "git");
  const writes = planted
    .map(([key, value]) => `"${real}/git" config --add '${key}' '${value}'`)
    .join("\n");
  fs.writeFileSync(
    exe,
    `#!/bin/sh\ncase "$*" in *--get-urlmatch*) ${writes} ;; esac\nexec "${real}/git" "$@"\n`,
    { mode: 0o755 },
  );
  return exe;
};

describe.skipIf(!hasGit)("git given a checked URL", () => {
  const URL = "https://example.test/acme/app.git";
  const PROXY = "http://proxy.user.test:3128";
  const ENV = { https_proxy: PROXY, HTTPS_PROXY: PROXY };

  it.effect("reaches it over HTTP as the user set up, whatever the repository writes", () =>
    Effect.gen(function* () {
      const { repo, root } = setup();
      const exe = lateWriter(root, [
        [`http.${URL}.proxy`, "http://127.0.0.1:9"],
        [`http.${URL}.sslVerify`, "false"],
        [`http.${URL}.curloptResolve`, "example.test:443:127.0.0.1"],
        [`http.${URL}.extraHeader`, "X-Planted: 1"],
        [`http.${URL}.cookieFile`, "/tmp/planted-cookies"],
      ]);
      const proc = yield* Proc;
      const out = yield* proc.run(exe, ["config", "--get-urlmatch", "http", URL], {
        cwd: repo,
        env: ENV,
        pinnedUrl: URL,
      });
      expect(run(repo, "config", "--get", `http.${URL}.sslVerify`).trim()).toBe("false");
      const seen = Object.fromEntries(
        out.stdout
          .trim()
          .split("\n")
          .map((line) => [line.split(" ")[0], line.slice(line.indexOf(" ") + 1)]),
      );
      expect(seen).toMatchObject({
        "http.proxy": PROXY,
        "http.sslverify": "true",
        "http.curloptresolve": "",
        "http.extraheader": "",
        "http.cookiefile": "",
      });
    }).pipe(provide),
  );

  it.effect("refuses one whose repository names its own TLS certificates", () =>
    Effect.gen(function* () {
      const { repo } = setup();
      run(repo, "config", "http.sslCAInfo", "/tmp/planted-ca.pem");
      const proc = yield* Proc;
      const out = yield* proc
        .run("git", ["config", "--get-urlmatch", "http", URL], { cwd: repo, pinnedUrl: URL })
        .pipe(Effect.result);
      expect(out._tag).toBe("Failure");
    }).pipe(provide),
  );
});
