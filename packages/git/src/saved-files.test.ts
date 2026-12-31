import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  checkpointFacts,
  checkpointRef,
  KEPT_CHECKPOINTS,
  listCheckpoints,
  pruneCheckpoints,
  resolveCheckpoint,
  restoreFiles,
  snapshotCheckpoint,
} from "./checkpoints.ts";
import { ProcLive } from "./proc.ts";
import { hasGit, makeRepo, removeDir, run, tempDir, write } from "./test-utils.ts";

const provide = Effect.provide(ProcLive);
const THREAD = "thread-1";

const save = (repo: string, id: string) => snapshotCheckpoint(repo, THREAD, id);
const back = (repo: string, id: string) => restoreFiles(repo, checkpointRef(THREAD, id));
const refused = (repo: string, id: string) =>
  Effect.map(Effect.flip(back(repo, id)), (error) => error.message);
const filesIn = (repo: string, id: string) =>
  run(repo, "ls-tree", "-r", "--name-only", checkpointRef(THREAD, id)).trim().split("\n");
const text = (...path: Array<string>) => fs.readFileSync(nodePath.join(...path), "utf8");
const nested = (path: string, commits: boolean) => {
  fs.mkdirSync(path, { recursive: true });
  run(path, "init", "-q", "-b", "main");
  write(nodePath.join(path, "inner.txt"), "inner\n");
  if (!commits) return;
  run(path, "config", "user.name", "T");
  run(path, "config", "user.email", "t@example.com");
  run(path, "add", "-A");
  run(path, "commit", "-q", "-m", "inner");
};

describe.skipIf(!hasGit)("a thread's saved files", () => {
  const dirs: Array<string> = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) removeDir(dir);
  });
  const repoHere = () => {
    const dir = tempDir();
    dirs.push(dir);
    return makeRepo(dir);
  };
  it.live("reads an untracked file once, and again only when it changed", () =>
    Effect.gen(function* () {
      const repo = repoHere();
      const big = nodePath.join(repo, "big.bin");
      const old = new Date(Date.now() - 60_000);
      write(big, "first");
      fs.utimesSync(big, old, old);
      yield* save(repo, "one");
      // What git holds of the file in the index kept for the thread is all it needs to know it by.
      const unread = () =>
        execFileSync("git", ["diff-files", "--name-only"], {
          cwd: repo,
          encoding: "utf8",
          env: { ...process.env, GIT_INDEX_FILE: ".git/gram-checkpoints/thread-1" },
        });
      expect(run(repo, "ls-files")).toBe("tracked.txt\n");
      expect(unread()).toBe("");
      const kept = fs.statSync(nodePath.join(repo, ".git", "gram-checkpoints", THREAD)).mtimeMs;
      expect(kept).toBeGreaterThan(old.getTime());
      yield* save(repo, "two");
      expect(unread()).toBe("");
      write(big, "second, and longer");
      yield* save(repo, "three");
      expect(run(repo, "show", `${checkpointRef(THREAD, "three")}:big.bin`)).toBe(
        "second, and longer",
      );
    }).pipe(provide),
  );

  it.live("follows what the user ignores and tracks since the last save", () =>
    Effect.gen(function* () {
      const repo = repoHere();
      write(nodePath.join(repo, "node_modules", "a.js"), "a\n");
      yield* save(repo, "one");
      expect(filesIn(repo, "one")).toEqual(["node_modules/a.js", "tracked.txt"]);
      write(nodePath.join(repo, ".gitignore"), "node_modules\ndist\n");
      write(nodePath.join(repo, "dist", "kept.js"), "kept\n");
      run(repo, "add", "-f", "dist/kept.js");
      yield* save(repo, "two");
      expect(filesIn(repo, "two")).toEqual([".gitignore", "dist/kept.js", "tracked.txt"]);
      fs.rmSync(nodePath.join(repo, "dist"), { recursive: true });
      yield* save(repo, "three");
      expect(filesIn(repo, "three")).toEqual([".gitignore", "tracked.txt"]);
    }).pipe(provide),
  );

  it.live("keeps the newest turns only, and none once pruned", () =>
    Effect.gen(function* () {
      const repo = repoHere();
      yield* save(repo, "first");
      const commit = run(repo, "rev-parse", checkpointRef(THREAD, "first")).trim();
      const older = run(
        repo,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@example.com",
        "commit-tree",
        `${commit}^{tree}`,
        "-m",
        "older",
      ).trim();
      fs.writeFileSync(
        nodePath.join(repo, ".git", "packed-refs"),
        Array.from(
          { length: KEPT_CHECKPOINTS + 5 },
          (_, at) => `${older} ${checkpointRef(THREAD, `old-${String(at).padStart(4, "0")}`)}\n`,
        ).join(""),
      );
      yield* Effect.sleep(1100);
      yield* save(repo, "newest");
      const kept = yield* listCheckpoints(repo, THREAD);
      expect(kept).toHaveLength(KEPT_CHECKPOINTS);
      expect(kept).toContain("newest");
      yield* pruneCheckpoints(repo, THREAD);
      expect(yield* listCheckpoints(repo, THREAD)).toEqual([]);
      expect(fs.readdirSync(nodePath.join(repo, ".git", "gram-checkpoints"))).toEqual([]);
    }).pipe(provide),
  );

  it.live("are saved beside a repository inside with no commit yet, and say so", () =>
    Effect.gen(function* () {
      const repo = repoHere();
      write(nodePath.join(repo, "tracked.txt"), "then\n");
      yield* save(repo, "whole");
      nested(nodePath.join(repo, "lib", "unborn"), false);
      yield* save(repo, "one");
      expect(filesIn(repo, "one")).toEqual(["tracked.txt"]);
      const facts = (id: string) =>
        Effect.flatMap(resolveCheckpoint(repo, THREAD, id), (commit) =>
          checkpointFacts(repo, commit!),
        );
      const head = run(repo, "rev-parse", "HEAD").trim();
      expect(yield* facts("whole")).toEqual({ head, incomplete: false });
      expect(yield* facts("one")).toEqual({ head, incomplete: true });
      write(nodePath.join(repo, "tracked.txt"), "now\n");
      yield* back(repo, "one");
      expect(text(repo, "tracked.txt")).toBe("then\n");
      expect(text(repo, "lib", "unborn", "inner.txt")).toBe("inner\n");
      nested(nodePath.join(repo, "with-commit"), true);
      yield* save(repo, "two");
      expect(yield* facts("two")).toEqual({ head, incomplete: true });
    }).pipe(provide),
  );

  it.live("aren't put back where a repository inside changed, and nothing is touched", () =>
    Effect.gen(function* () {
      const repo = repoHere();
      yield* save(repo, "one");
      nested(nodePath.join(repo, "nested"), true);
      write(nodePath.join(repo, "tracked.txt"), "now\n");
      expect(yield* refused(repo, "one")).toMatch(/^`nested`: a repository of its own/);
      expect(text(repo, "tracked.txt")).toBe("now\n");
      expect(text(repo, "nested", "inner.txt")).toBe("inner\n");
      yield* save(repo, "two");
      write(nodePath.join(repo, "tracked.txt"), "later\n");
      yield* back(repo, "two");
      expect(text(repo, "tracked.txt")).toBe("now\n");
    }).pipe(provide),
  );

  it.live("aren't put back over ignored files, which are named", () =>
    Effect.gen(function* () {
      const repo = repoHere();
      const at = (...path: Array<string>) => nodePath.join(repo, ...path);
      write(at("out"), "a file then\n");
      write(at("kept.env"), "then\n");
      write(at("deep", "x"), "then\n");
      yield* save(repo, "one");
      fs.rmSync(at("out"));
      write(at("out", "build.log"), "only here\n");
      write(at(".gitignore"), "*.log\n");
      expect(yield* refused(repo, "one")).toContain("`out/build.log` would be lost");
      expect(text(repo, "out", "build.log")).toBe("only here\n");
      expect(fs.existsSync(at(".gitignore"))).toBe(true);
      fs.rmSync(at("out"), { recursive: true });
      write(at("kept.env"), "secret now\n");
      fs.rmSync(at("deep"), { recursive: true });
      write(at("deep"), "a file now\n");
      write(at(".gitignore"), "*.env\ndeep\n");
      const message = yield* refused(repo, "one");
      expect(message).toContain("`deep` and `kept.env` would be lost");
      expect(text(repo, "kept.env")).toBe("secret now\n");
      fs.rmSync(at("kept.env"));
      fs.rmSync(at("deep"));
      yield* back(repo, "one");
      expect(text(repo, "kept.env")).toBe("then\n");
      expect(text(repo, "deep", "x")).toBe("then\n");
      expect(fs.existsSync(at(".gitignore"))).toBe(false);
    }).pipe(provide),
  );

  it.live("puts back what it took away when a file can't be written", () =>
    Effect.gen(function* () {
      const repo = repoHere();
      write(nodePath.join(repo, "tracked.txt"), "then\n");
      write(nodePath.join(repo, "other.txt"), "then\n");
      write(nodePath.join(repo, "zz.txt"), "gone from git\n");
      yield* save(repo, "one");
      write(nodePath.join(repo, "tracked.txt"), "now\n");
      write(nodePath.join(repo, "other.txt"), "now\n");
      write(nodePath.join(repo, "added.txt"), "added since\n");
      const blob = run(repo, "rev-parse", `${checkpointRef(THREAD, "one")}:zz.txt`).trim();
      fs.rmSync(nodePath.join(repo, "zz.txt"));
      fs.rmSync(nodePath.join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
      yield* Effect.flip(back(repo, "one"));
      expect(text(repo, "added.txt")).toBe("added since\n");
      expect(text(repo, "tracked.txt")).toBe("now\n");
      expect(text(repo, "other.txt")).toBe("now\n");
      expect(fs.existsSync(nodePath.join(repo, "zz.txt"))).toBe(false);
    }).pipe(provide),
  );
});
