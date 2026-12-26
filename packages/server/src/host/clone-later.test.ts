import { execFileSync } from "node:child_process";
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Proc, ProcLive } from "@gram/git";
import * as Effect from "effect/Effect";
import { makeRepo, removeDir, tempDir } from "../git/test-repo.ts";
import { reposOn } from "./repos.ts";

const URL = "https://git.example.test/acme/widgets.git";

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

const refsOf = (clone: string) =>
  git(clone, "for-each-ref", "--format=%(refname)", "refs/remotes", "refs/tags", "refs/gram")
    .split("\n")
    .filter((ref) => ref !== "refs/remotes/origin/HEAD");

const remote = (branch: string) => `refs/remotes/origin/${branch}`;

const owes = (clone: string) => git(clone, "config", "--default", "false", "gram.branchesOwed");

/** A remote with `main`, `feat/mine`, `feat/other` and a tag, and what a host brings of it later. */
const setup = Effect.gen(function* () {
  const dir = tempDir();
  yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(dir)));
  const work = makeRepo(join(dir, "work"));
  const main = git(work, "symbolic-ref", "--short", "HEAD");
  for (const branch of ["feat/mine", "feat/other"]) {
    git(work, "checkout", "--quiet", "-b", branch, main);
    git(work, "commit", "--quiet", "--allow-empty", "-m", branch);
  }
  git(work, "tag", "v1");
  git(work, "checkout", "--quiet", main);
  const bare = join(dir, "widgets.git");
  execFileSync("git", ["clone", "--quiet", "--bare", work, bare]);
  const env = {
    GIT_ALLOW_PROTOCOL: "https:ssh:file",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.file://${bare}.insteadOf`,
    GIT_CONFIG_VALUE_0: URL,
  };
  const later: Array<Effect.Effect<void>> = [];
  const repos = reposOn(yield* Proc, join(dir, "repos"), env, (rest) => void later.push(rest));
  const every = [
    remote("feat/mine"),
    remote("feat/other"),
    remote(main),
    "refs/tags/v1",
  ].toSorted();
  return { bare, env, dir, later, repos, main, every };
});

describe("ensureSoon", () => {
  it.effect("clones with the default branch and the one asked for, and brings the rest later", () =>
    Effect.gen(function* () {
      const { later, repos, main, every } = yield* setup;
      const { path } = yield* repos.ensureSoon(URL, "feat/mine");
      expect(existsSync(join(path, "tracked.txt"))).toBe(true);
      expect(refsOf(path)).toEqual([remote("feat/mine"), remote(main)].toSorted());
      expect(owes(path)).toBe("true");

      yield* repos.ensureSoon(URL, main);
      expect(later).toHaveLength(1);
      expect(refsOf(path)).toEqual([remote("feat/mine"), remote(main)].toSorted());

      yield* later[0]!;
      expect(refsOf(path)).toEqual(every);
      expect(owes(path)).toBe("false");
      expect(git(path, "config", "--get-all", "remote.origin.fetch")).toBe(
        "+refs/heads/*:refs/remotes/origin/*",
      );
    }).pipe(Effect.scoped, Effect.provide(ProcLive)),
  );

  it.effect("fetches a branch asked for next while the rest is on its way", () =>
    Effect.gen(function* () {
      const { repos, main } = yield* setup;
      const { path } = yield* repos.ensureSoon(URL, main);
      expect(refsOf(path)).toEqual([remote(main)]);
      yield* repos.ensureSoon(URL, "feat/other");
      expect(refsOf(path)).toEqual([remote("feat/other"), remote(main)].toSorted());
    }).pipe(Effect.scoped, Effect.provide(ProcLive)),
  );

  it.effect("goes on without a branch the remote doesn't have", () =>
    Effect.gen(function* () {
      const { repos, main } = yield* setup;
      const { path } = yield* repos.ensureSoon(URL, "feat/gone");
      expect(refsOf(path)).toEqual([remote(main)]);
    }).pipe(Effect.scoped, Effect.provide(ProcLive)),
  );

  it.effect("leaves a clone whole for whoever asks for every branch before the rest came", () =>
    Effect.gen(function* () {
      const { later, repos, every } = yield* setup;
      const { path } = yield* repos.ensureSoon(URL);
      git(path, "update-ref", "refs/gram/incoming/left", "HEAD");
      yield* repos.ensure(URL);
      expect(refsOf(path)).toEqual(every);
      expect(owes(path)).toBe("false");
      yield* later[0]!;
      expect(refsOf(path)).toEqual(every);
    }).pipe(Effect.scoped, Effect.provide(ProcLive)),
  );

  it.effect("still owes the rest when the remote can't be reached, and asks again", () =>
    Effect.gen(function* () {
      const { bare, later, repos, every } = yield* setup;
      const { path } = yield* repos.ensureSoon(URL);
      renameSync(bare, `${bare}.away`);
      yield* later[0]!;
      expect(owes(path)).toBe("true");
      renameSync(`${bare}.away`, bare);
      yield* repos.ensureSoon(URL);
      expect(later).toHaveLength(2);
      yield* later[1]!;
      expect(refsOf(path)).toEqual(every);
      expect(owes(path)).toBe("false");
    }).pipe(Effect.scoped, Effect.provide(ProcLive)),
  );

  it.effect("clones whole where nothing brings the rest later", () =>
    Effect.gen(function* () {
      const { dir, env, every } = yield* setup;
      const whole = reposOn(yield* Proc, join(dir, "whole"), env);
      const { path } = yield* whole.ensureSoon(URL, "feat/mine");
      expect(refsOf(path)).toEqual(every);
      expect(owes(path)).toBe("false");
    }).pipe(Effect.scoped, Effect.provide(ProcLive)),
  );
});
