// `originOnlyIs`: what a branch granted on a move up rests on. Only one origin URL, one each way,
// each reaching the repository named, and no rewrite but the machine's own.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";
import { ProcLive } from "@gram/git";
import * as Effect from "effect/Effect";
import { hasGit, machineRewrites, removeDir, tempDir } from "../git/test-repo.ts";
import { originOnlyIs } from "./origin-reach.ts";
import { cloneIdentityOf } from "./repos.ts";

const SHOP = "https://github.com/acme/shop.git";
const FORK = "https://github.com/me/shop.git";
const shop = cloneIdentityOf(SHOP)!;

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
  }).trim();

const undo: Array<() => void> = [];
afterEach(() => {
  for (const each of undo.splice(0).toReversed()) each();
});

/** A repository whose origin is acme/shop, which the machine's own config sends elsewhere. */
const folder = () => {
  const dir = tempDir();
  const repo = join(dir, "repo");
  sh(dir, "init", "--quiet", repo);
  sh(repo, "remote", "add", "origin", SHOP);
  // As a machine that sends every GitHub remote through a proxy of its own.
  undo.push(machineRewrites([[`${dir}/`, "https://github.com/"]]));
  return { dir, repo };
};

const is = (repo: string) => originOnlyIs(repo, shop).pipe(Effect.provide(ProcLive));

describe.skipIf(!hasGit)("origin is the repository named, and only it", () => {
  it.live("with one URL, rewritten only by the machine's own config", () =>
    Effect.gen(function* () {
      const { dir, repo } = folder();
      expect(yield* is(repo)).toBe(true);
      expect(yield* originOnlyIs(repo, cloneIdentityOf(FORK)!).pipe(Effect.provide(ProcLive))).toBe(
        false,
      );
      removeDir(dir);
    }),
  );

  it.live("not with a second stored URL, whichever comes first", () =>
    Effect.gen(function* () {
      const { dir, repo } = folder();
      sh(repo, "config", "--add", "remote.origin.url", SHOP);
      expect(yield* is(repo)).toBe(false);
      removeDir(dir);
    }),
  );

  it.live("not with a second push URL, though it names the same repository", () =>
    Effect.gen(function* () {
      const { dir, repo } = folder();
      sh(repo, "config", "--add", "remote.origin.pushurl", SHOP);
      sh(repo, "config", "--add", "remote.origin.pushurl", SHOP);
      expect(yield* is(repo)).toBe(false);
      removeDir(dir);
    }),
  );

  it.live("not where the folder's own rewrite sends it elsewhere, to fetch or to push", () =>
    Effect.gen(function* () {
      const { dir, repo } = folder();
      sh(repo, "config", `url.${join(dir, "fork.git")}.pushInsteadOf`, SHOP);
      expect(yield* is(repo)).toBe(false);
      sh(repo, "config", "--unset-all", `url.${join(dir, "fork.git")}.pushInsteadOf`);
      expect(yield* is(repo)).toBe(true);
      sh(repo, "config", `url.${join(dir, "elsewhere.git")}.insteadOf`, SHOP);
      expect(yield* is(repo)).toBe(false);
      removeDir(dir);
    }),
  );

  it.live("not with no origin", () =>
    Effect.gen(function* () {
      const { dir, repo } = folder();
      sh(repo, "remote", "remove", "origin");
      expect(yield* is(repo)).toBe(false);
      removeDir(dir);
    }),
  );
});
