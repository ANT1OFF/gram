// A branch counts as one Gram made for a worker (`Checkout.branchMade`), and a move up from this
// computer names it, only when the repository asked and the repository named are one: the
// project's recorded origin, which `origin` reaches alone, each way, through no rewrite the folder
// or the user made. Real git through the checkout service, as the app makes worktrees.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";
import type { Checkout, ProjectId, Thread, ThreadId } from "@gram/contracts";
import { Proc, ProcLive } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { markGithubRelayed } from "../embedding/github-relay.ts";
import { localMoveEnd, upHandOverOf, withOrigins } from "../host/move-end.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { CheckoutService } from "../runtime/hooks.ts";
import { GitCheckoutLive } from "./checkout.ts";
import { gitPlatformTest } from "./platform.ts";
import { hasGit, machineRewrites, removeDir, tempDir, write } from "./test-repo.ts";

markGithubRelayed(false);

const TestLayer = GitCheckoutLive.pipe(
  Layer.provideMerge(gitPlatformTest()),
  Layer.provideMerge(ThreadStore.layerSqlite(":memory:")),
  Layer.provideMerge(ProcLive),
  Layer.orDie,
);

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const identify = (cwd: string) => {
  sh(cwd, "config", "user.email", "t@t");
  sh(cwd, "config", "user.name", "t");
};
const commit = (cwd: string, file: string) => {
  write(join(cwd, file), `${file}\n`);
  sh(cwd, "add", "-A");
  sh(cwd, "commit", "--quiet", "-m", file);
};

const SHOP = "https://github.com/acme/shop.git";
const SHOP_SSH = "git@github.com:acme/shop.git";
const FORK = "https://github.com/me/shop.git";

const undo: Array<() => void> = [];
afterEach(() => {
  for (const each of undo.splice(0).toReversed()) each();
});

/**
 * acme/shop as a bare repository, a clone of it registered as a project with origin acme/shop,
 * a colleague's grace/pr pushed there after, and a fork without grace/pr. The machine's own git
 * config sends both GitHub URLs to the repositories on disk.
 */
const world = Effect.gen(function* () {
  const dir = tempDir();
  const shop = join(dir, "shop.git");
  const fork = join(dir, "fork.git");
  undo.push(
    machineRewrites([
      [shop, SHOP],
      [shop, SHOP_SSH],
      [fork, FORK],
    ]),
  );
  sh(dir, "init", "--quiet", "--bare", "--initial-branch=main", shop);
  const seed = join(dir, "seed");
  sh(dir, "clone", "--quiet", shop, seed);
  identify(seed);
  commit(seed, "a.txt");
  sh(seed, "push", "--quiet", "origin", "HEAD:main");
  const root = join(dir, "clone");
  sh(dir, "clone", "--quiet", shop, root);
  identify(root);
  sh(root, "remote", "set-url", "origin", SHOP);
  write(join(root, ".git", "info", "exclude"), ".worktrees/\n");
  yield* (yield* ThreadStore).registerProject({ root, name: "shop" });
  sh(seed, "checkout", "--quiet", "-b", "grace/pr");
  commit(seed, "grace.txt");
  sh(seed, "push", "--quiet", "origin", "grace/pr");
  sh(dir, "clone", "--quiet", "--bare", shop, fork);
  sh(fork, "branch", "-D", "grace/pr");
  return { dir, shop, root, fork };
});

const threadAt = (checkout: Checkout): Thread => ({
  id: "thread-1" as ThreadId,
  projectId: "project-1" as ProjectId,
  title: "t",
  userNamed: false,
  model: { agent: "claude", model: "default" },
  mode: "default",
  checkout,
  labels: [],
  pinned: false,
  parked: false,
  unread: false,
  createdAt: 0,
  lastActivityAt: 0,
});

const prepare = (root: string, branch: string, base?: string) =>
  Effect.gen(function* () {
    const checkouts = yield* CheckoutService;
    return yield* checkouts.prepare(
      { kind: "newWorktree", branch, ...(base === undefined ? {} : { base }) },
      [],
      root,
    );
  });

/** What a move up of a worker in `checkout` would name, as the app fills its repository. */
const named = (checkout: Checkout) =>
  Effect.gen(function* () {
    const projects = yield* (yield* ThreadStore).listProjects;
    const end = localMoveEnd({
      proc: yield* Proc,
      worktrees: { remove: () => Effect.void },
      projects: Effect.succeed(projects),
      dataDir: tempDir(),
    });
    return (yield* upHandOverOf(
      end,
      withOrigins(threadAt(checkout), projects).checkout,
      "this computer",
    ))?.branches[0];
  });

const live = <A, E>(
  name: string,
  body: Effect.Effect<A, E, CheckoutService | ThreadStore | Proc>,
) => it.live(name, () => body.pipe(Effect.provide(TestLayer)), 60_000);

describe.skipIf(!hasGit)("a branch a move up may name", () => {
  live(
    "is one Gram made where origin is the project's repository, and this computer pushed",
    Effect.gen(function* () {
      const w = yield* world;
      const at = yield* prepare(w.root, "feat/cart");
      expect(at.branchMade).toBe(true);
      identify(at.path);
      commit(at.path, "cart.txt");
      sh(at.path, "push", "--quiet", "origin", "feat/cart");
      expect(yield* named(at)).toEqual({
        repository: "github.com/acme/shop",
        branch: "feat/cart",
        head: sh(at.path, "rev-parse", "HEAD"),
      });
      removeDir(w.dir);
    }),
  );

  live(
    "is never one made with a fork as origin, in the fork or in the project's repository",
    Effect.gen(function* () {
      const w = yield* world;
      // As `gh repo fork --remote` leaves it.
      sh(w.root, "remote", "rename", "origin", "upstream");
      sh(w.root, "remote", "add", "origin", FORK);
      sh(w.root, "fetch", "--quiet", "upstream");
      const at = yield* prepare(w.root, "grace/pr", "upstream/grace/pr");
      expect(at.branchMade).toBeUndefined();
      identify(at.path);
      commit(at.path, "fix.txt");
      sh(at.path, "push", "--quiet", "upstream", "grace/pr");
      sh(at.path, "push", "--quiet", "origin", "grace/pr");
      expect(yield* named(at)).toBeUndefined();
      removeDir(w.dir);
    }),
  );

  live(
    "is never one made where the folder's own rewrite sends origin to a fork",
    Effect.gen(function* () {
      const w = yield* world;
      sh(w.root, "config", `url.${w.fork}.insteadOf`, SHOP);
      sh(w.root, "remote", "add", "upstream", SHOP_SSH);
      sh(w.root, "fetch", "--quiet", "upstream");
      const at = yield* prepare(w.root, "grace/pr", "upstream/grace/pr");
      expect(at.branchMade).toBeUndefined();
      sh(at.path, "push", "--quiet", "origin", "grace/pr");
      expect(yield* named(at)).toBeUndefined();
      removeDir(w.dir);
    }),
  );

  live(
    "is never one made where origin has a second URL, the fork's first",
    Effect.gen(function* () {
      const w = yield* world;
      sh(w.root, "remote", "add", "upstream", SHOP_SSH);
      sh(w.root, "fetch", "--quiet", "upstream");
      sh(w.root, "remote", "set-url", "origin", FORK);
      sh(w.root, "config", "--add", "remote.origin.url", SHOP);
      const at = yield* prepare(w.root, "grace/pr", "upstream/grace/pr");
      expect(at.branchMade).toBeUndefined();
      sh(at.path, "push", "--quiet", "origin", "grace/pr");
      expect(yield* named({ ...at, branchMade: true })).toBeUndefined();
      removeDir(w.dir);
    }),
  );

  live(
    "is never one made while origin was a folder on disk, though origin is the project's after",
    Effect.gen(function* () {
      const w = yield* world;
      sh(w.root, "remote", "add", "upstream", SHOP_SSH);
      sh(w.root, "fetch", "--quiet", "upstream");
      sh(w.root, "remote", "set-url", "origin", w.fork);
      const at = yield* prepare(w.root, "grace/pr", "upstream/grace/pr");
      expect(at.branchMade).toBeUndefined();
      sh(at.path, "push", "--quiet", "origin", "grace/pr");
      sh(w.root, "remote", "set-url", "origin", SHOP);
      expect(yield* named(at)).toBeUndefined();
      removeDir(w.dir);
    }),
  );

  live(
    "is never one made with no origin, though origin is the project's after",
    Effect.gen(function* () {
      const w = yield* world;
      sh(w.root, "remote", "rename", "origin", "upstream");
      sh(w.root, "fetch", "--quiet", "upstream");
      const at = yield* prepare(w.root, "grace/pr", "upstream/grace/pr");
      expect(at.branchMade).toBeUndefined();
      sh(w.root, "remote", "add", "origin", SHOP);
      sh(at.path, "push", "--quiet", "origin", "grace/pr");
      expect(yield* named(at)).toBeUndefined();
      removeDir(w.dir);
    }),
  );
});
