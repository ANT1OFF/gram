import * as fs from "node:fs";
import * as nodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { takeUpOriginBranch } from "./origin-take-up.ts";
import { ProcLive } from "./proc.ts";
import { hasGit, makeRepo, removeDir, run, tempDir, write } from "./test-utils.ts";
import { createWorktree } from "./worktrees.ts";

const provide = Effect.provide(ProcLive);

const commit = (dir: string, name: string) => {
  write(nodePath.join(dir, name), `${name}\n`);
  run(dir, "add", name);
  run(dir, "commit", "-qm", name);
  return run(dir, "rev-parse", "HEAD").trim();
};

const taken = (repo: string, branch = "fix/half-done") =>
  Effect.gen(function* () {
    const base = yield* takeUpOriginBranch(repo, branch);
    return yield* createWorktree({ repoPath: repo, branch, base, openCheckouts: [] });
  });

const local = (repo: string) => run(repo, "rev-parse", "fix/half-done").trim();

describe.skipIf(!hasGit)("a branch origin has, taken up", () => {
  const dirs: Array<string> = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) removeDir(dir);
  });
  /** A clone, and someone else's of the same origin, who pushed `fix/half-done`. */
  const twoClones = (byDefault = "main") => {
    const root = tempDir();
    dirs.push(root);
    const theirs = makeRepo(root);
    if (byDefault !== "main") run(theirs, "branch", "-m", byDefault);
    const origin = nodePath.join(root, "origin.git");
    run(root, "init", "-q", "--bare", "-b", byDefault, origin);
    run(theirs, "remote", "add", "origin", origin);
    run(theirs, "push", "-q", "origin", byDefault);
    const mine = nodePath.join(root, "mine");
    run(root, "clone", "-q", origin, mine);
    run(mine, "config", "user.email", "t@example.test");
    run(mine, "config", "user.name", "T");
    run(theirs, "switch", "-qc", "fix/half-done");
    const tip = commit(theirs, "half.txt");
    run(theirs, "push", "-q", "origin", "fix/half-done");
    return { mine, theirs, tip };
  };

  it.live("starts at origin's commit, though this clone never fetched it", () =>
    Effect.gen(function* () {
      const { mine, tip } = twoClones();
      const { checkout, reused } = yield* taken(mine);
      expect(reused).toBe(false);
      expect(checkout).toMatchObject({ kind: "worktree", base: "origin/fix/half-done" });
      expect(run(checkout.path, "rev-parse", "HEAD").trim()).toBe(tip);
    }).pipe(provide),
  );

  it.live("brings an older local branch of that name up to origin's", () =>
    Effect.gen(function* () {
      const { mine, theirs } = twoClones();
      run(mine, "fetch", "-q", "origin");
      run(mine, "branch", "fix/half-done", "origin/fix/half-done");
      const newer = commit(theirs, "newer.txt");
      run(theirs, "push", "-q", "origin", "fix/half-done");
      const { checkout } = yield* taken(mine);
      expect(run(checkout.path, "rev-parse", "HEAD").trim()).toBe(newer);
      expect(checkout.base).toBe("origin/fix/half-done");
    }).pipe(provide),
  );

  it.live("refuses, and keeps, local commits that were never pushed", () =>
    Effect.gen(function* () {
      const { mine, theirs } = twoClones();
      run(mine, "fetch", "-q", "origin");
      run(mine, "switch", "-qc", "fix/half-done", "origin/fix/half-done");
      const unpushed = commit(mine, "mine.txt");
      run(mine, "switch", "-q", "main");
      const ahead = yield* Effect.flip(takeUpOriginBranch(mine, "fix/half-done"));
      expect(ahead.message).toContain("aren't at origin");
      commit(theirs, "newer.txt");
      run(theirs, "push", "-q", "origin", "fix/half-done");
      const apart = yield* Effect.flip(takeUpOriginBranch(mine, "fix/half-done"));
      expect(apart.message).toContain("aren't at origin");
      expect(local(mine)).toBe(unpushed);
    }).pipe(provide),
  );

  it.live(
    "refuses origin's default branch, whatever it is called, and one origin doesn't have",
    () =>
      Effect.gen(function* () {
        for (const byDefault of ["main", "develop"]) {
          const { mine } = twoClones(byDefault);
          const error = yield* Effect.flip(takeUpOriginBranch(mine, byDefault));
          expect(error.message).toContain(`${byDefault} is the default branch`);
          expect(error.reason).toBe("invalidRequest");
        }
        const { mine } = twoClones();
        run(mine, "branch", "only/here");
        for (const branch of ["only/here", "never/was", "half-done"])
          expect((yield* Effect.flip(takeUpOriginBranch(mine, branch))).message).toBe(
            `${branch} isn't a branch at origin`,
          );
      }).pipe(provide),
  );

  it.live("refuses one checked out with work in it, and goes on in a clean one at origin's", () =>
    Effect.gen(function* () {
      const { mine, theirs, tip } = twoClones();
      const { checkout } = yield* taken(mine);
      expect((yield* taken(mine)).reused).toBe(true);
      const refused = Effect.map(
        Effect.flip(takeUpOriginBranch(mine, "fix/half-done")),
        (error) => error.message,
      );
      const draft = nodePath.join(checkout.path, "draft.txt");
      write(draft, "not committed\n");
      expect(yield* refused).toContain("is checked out in");
      expect(fs.readFileSync(draft, "utf8")).toBe("not committed\n");
      fs.rmSync(draft);
      commit(theirs, "newer.txt");
      run(theirs, "push", "-q", "origin", "fix/half-done");
      expect(yield* refused).toContain("behind origin. Remove that worktree");
      expect(local(mine)).toBe(tip);
    }).pipe(provide),
  );

  it.live("refuses the usual default names when origin doesn't say which is its", () =>
    Effect.gen(function* () {
      const { mine, theirs, tip } = twoClones();
      run(run(mine, "remote", "get-url", "origin").trim(), "symbolic-ref", "HEAD", "refs/heads/no");
      run(theirs, "push", "-q", "origin", "main:master");
      for (const branch of ["main", "master"])
        expect((yield* Effect.flip(takeUpOriginBranch(mine, branch))).message).toContain(
          `${branch} is the default branch`,
        );
      const { checkout } = yield* taken(mine);
      expect(run(checkout.path, "rev-parse", "HEAD").trim()).toBe(tip);
    }).pipe(provide),
  );

  it.live("says what helps for a branch rewritten at origin, and keeps it, asked twice", () =>
    Effect.gen(function* () {
      const { mine, theirs, tip } = twoClones();
      run(mine, "fetch", "-q", "origin");
      run(mine, "branch", "fix/half-done", "origin/fix/half-done");
      run(theirs, "commit", "-q", "--amend", "-m", "Rewritten");
      run(theirs, "push", "-qf", "origin", "fix/half-done");
      for (const asked of ["first", "again"]) {
        const { message } = yield* Effect.flip(takeUpOriginBranch(mine, "fix/half-done"));
        expect(message, asked).toContain("was rewritten at origin");
        expect(message).not.toContain("Push");
      }
      expect(local(mine)).toBe(tip);
    }).pipe(provide),
  );

  it.live(
    "answers nothing for one origin doesn't have when a new one will do, but no default",
    () =>
      Effect.gen(function* () {
        const { mine } = twoClones("develop");
        const ifThere = { ifThere: true };
        expect(yield* takeUpOriginBranch(mine, "never/was", ifThere)).toBeUndefined();
        expect(yield* takeUpOriginBranch(mine, "fix/half-done", ifThere)).toBe(
          "origin/fix/half-done",
        );
        const { message } = yield* Effect.flip(takeUpOriginBranch(mine, "develop", ifThere));
        expect(message).toContain("develop is the default branch of mine");
      }).pipe(provide),
  );

  it.live("refuses one the main checkout is on", () =>
    Effect.gen(function* () {
      const { mine } = twoClones();
      run(mine, "fetch", "-q", "origin");
      run(mine, "switch", "-q", "fix/half-done");
      const error = yield* Effect.flip(takeUpOriginBranch(mine, "fix/half-done"));
      expect(error.message).toContain("is checked out in");
    }).pipe(provide),
  );
});
