import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";
import type { Checkout, ProjectId, Thread, ThreadId } from "@gram/contracts";
import { Checkpoints, readPermissionRules, settingsPath } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ThreadStore } from "../persistence/thread-store.ts";
import { CheckoutService, type ReleaseCheckoutOptions } from "../runtime/hooks.ts";
import { GitCheckoutLive } from "./checkout.ts";
import { gitPlatformTest } from "./platform.ts";
import { hasGit, makeRepo, removeDir, run, tempDir, write } from "./test-repo.ts";
import { markGithubRelayed } from "../embedding/github-relay.ts";

markGithubRelayed(false);

// Off unless a test turns it on: behind a GitHub route, a checkout's origin decides its reach.

const TestLayer = GitCheckoutLive.pipe(
  Layer.provideMerge(gitPlatformTest()),
  Layer.provideMerge(ThreadStore.layerSqlite(":memory:")),
  Layer.orDie,
);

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

const release = (thread: Thread, options: ReleaseCheckoutOptions) =>
  Effect.gen(function* () {
    const checkouts = yield* CheckoutService;
    return yield* checkouts.release(thread, options);
  });

describe.skipIf(!hasGit)("GitCheckoutLive", () => {
  const dirs: Array<string> = [];
  const repo = () => {
    const dir = tempDir();
    dirs.push(dir);
    return makeRepo(dir);
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) removeDir(dir);
  });

  it.live("refuses a new worktree whose origin git pushes elsewhere before fetching anything", () =>
    Effect.gen(function* () {
      markGithubRelayed(true);
      yield* Effect.addFinalizer(() => Effect.sync(() => markGithubRelayed(false)));
      const root = repo();
      // origin's branch `feat/y` lives in a local repository the project's URL is rewritten to.
      const upstream = nodePath.join(nodePath.dirname(root), "upstream");
      run(nodePath.dirname(root), "clone", "-q", "--bare", root, upstream);
      const work = nodePath.join(nodePath.dirname(root), "work");
      run(nodePath.dirname(root), "clone", "-q", upstream, work);
      run(work, "checkout", "-q", "-b", "feat/y");
      write(nodePath.join(work, "y.txt"), "y\n");
      run(work, "-c", "user.email=t@t", "-c", "user.name=t", "add", "y.txt");
      run(work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "y");
      run(work, "push", "-q", "origin", "feat/y");
      const tip = run(work, "rev-parse", "HEAD").trim();
      run(root, "remote", "add", "origin", "https://github.com/acme/web.git");
      const store = yield* ThreadStore;
      yield* store.registerProject({ root, name: "web" });
      run(root, "config", `url.${upstream}.insteadOf`, "https://github.com/acme/");
      run(
        root,
        "config",
        "url.https://github.com/someone/.pushInsteadOf",
        "https://github.com/acme/",
      );

      const checkouts = yield* CheckoutService;
      const refused = yield* checkouts
        .prepare({ kind: "newWorktree", branch: "feat/y" }, [], root)
        .pipe(Effect.flip);
      expect(refused).toMatchObject({ _tag: "InvalidState" });
      expect(fs.existsSync(nodePath.join(root, ".worktrees", "feat-y"))).toBe(false);
      expect(spawnSync("git", ["cat-file", "-e", tip], { cwd: root }).status).not.toBe(0);
    }).pipe(Effect.provide(TestLayer), Effect.scoped),
  );

  it.live("fails with NotFound for a missing folder before running git, for every kind", () =>
    Effect.gen(function* () {
      const root = repo();
      const missing = nodePath.join(root, "gone.");
      const checkouts = yield* CheckoutService;
      const notFound = { _tag: "NotFound", entity: "project", id: missing };
      for (const [request, projectRoot] of [
        [{ kind: "current" }, missing],
        [{ kind: "newWorktree", branch: "feat" }, missing],
        [{ kind: "existingWorktree", path: missing }, root],
      ] as const) {
        const error = yield* checkouts.prepare(request, [], projectRoot).pipe(Effect.flip);
        expect(error).toMatchObject(notFound);
      }
    }).pipe(Effect.provide(TestLayer)),
  );

  it.live("takes back a worktree it made, and never one that was there before", () =>
    Effect.gen(function* () {
      const root = repo();
      const checkouts = yield* CheckoutService;
      const request = { kind: "newWorktree", branch: "feat/x" } as const;
      const made = yield* checkouts.prepare(request, [], root);
      yield* checkouts.discard(made);
      expect(fs.existsSync(made.path)).toBe(false);
      const there = yield* checkouts.prepare(request, [], root);
      const again = yield* checkouts.prepare(request, [], root);
      expect(again.path).toBe(there.path);
      yield* checkouts.discard(again);
      expect(fs.existsSync(there.path)).toBe(true);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.live(
    "prepares current, new and existing checkouts with repoRoot and the one-thread guard",
    () =>
      Effect.gen(function* () {
        const root = repo();
        const checkouts = yield* CheckoutService;
        expect(yield* checkouts.prepare({ kind: "current" }, [], root)).toEqual({
          kind: "main",
          path: root,
          branch: "main",
        });

        write(nodePath.join(root, ".worktreeinclude"), ".env\n");
        write(
          nodePath.join(root, ".gitignore"),
          ".worktrees/\n.claude/settings.local.json\n.env\n",
        );
        run(root, "add", "-A");
        run(root, "commit", "-qm", "include");
        write(nodePath.join(root, ".env"), "KEY=1");
        write(
          settingsPath(root),
          JSON.stringify({ permissions: { allow: ["Bash(npm test)", "Bash(git push)"] } }),
        );

        const created = yield* checkouts.prepare(
          { kind: "newWorktree", branch: "feat/x" },
          [],
          root,
        );
        const dir = nodePath.join(root, ".worktrees", "feat-x");
        expect(created).toMatchObject({
          kind: "worktree",
          path: dir,
          branch: "feat/x",
          repoRoot: root,
        });
        expect(fs.readFileSync(nodePath.join(dir, ".env"), "utf8")).toBe("KEY=1");
        expect(readPermissionRules(dir).allow).toEqual(["Bash(npm test)"]);

        expect(yield* checkouts.prepare({ kind: "existingWorktree", path: dir }, [], root)).toEqual(
          { kind: "worktree", path: dir, branch: "feat/x", repoRoot: root },
        );
        const guarded = yield* Effect.flip(
          checkouts.prepare({ kind: "existingWorktree", path: dir }, [dir], root),
        );
        expect(guarded).toMatchObject({
          _tag: "CheckoutInUse",
          path: dir,
          message: "a thread is already open in that checkout",
        });
        const reused = yield* Effect.flip(
          checkouts.prepare({ kind: "newWorktree", branch: "feat/x" }, [dir], root),
        );
        expect(reused).toMatchObject({ _tag: "CheckoutInUse", path: dir });
        const invalid = yield* Effect.flip(
          checkouts.prepare({ kind: "newWorktree", branch: "bad branch" }, [], root),
        );
        expect(invalid).toMatchObject({ _tag: "GitError" });
        const stray = yield* Effect.flip(
          checkouts.prepare({ kind: "existingWorktree", path: tempDir() }, [], root),
        );
        expect(stray).toMatchObject({ _tag: "GitError" });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.live("drops the saved files of a thread in each of its repositories, however it closes", () =>
    Effect.gen(function* () {
      const [api, web] = [repo(), repo()];
      const checkouts = yield* CheckoutService;
      const checkpoints = yield* Checkpoints;
      for (const options of [{}, { removeWorktree: { force: true } }]) {
        const branch = `b-${Object.keys(options).length}`;
        const own = yield* checkouts.prepare({ kind: "newWorktree", branch }, [], api);
        const other = yield* checkouts.prepare({ kind: "newWorktree", branch }, [], web);
        const thread = { ...threadAt(own), extraCheckouts: [other] };
        for (const { path } of [own, other]) yield* checkpoints.snapshot(path, thread.id, "turn-1");
        yield* release(thread, options);
        expect(yield* checkpoints.list(api, thread.id)).toEqual([]);
        expect(yield* checkpoints.list(web, thread.id)).toEqual([]);
      }
    }).pipe(Effect.provide(TestLayer)),
  );

  it.live(
    "releases: refuses dirty work, then prunes checkpoints and merges picked rules after removal",
    () =>
      Effect.gen(function* () {
        const root = repo();
        const checkouts = yield* CheckoutService;
        const checkpoints = yield* Checkpoints;
        write(settingsPath(root), JSON.stringify({ permissions: { allow: ["Bash(ls *)"] } }));
        const checkout = yield* checkouts.prepare({ kind: "newWorktree", branch: "b" }, [], root);
        const thread = threadAt(checkout);
        yield* checkpoints.snapshot(checkout.path, thread.id, "turn-1");

        write(nodePath.join(checkout.path, "tracked.txt"), "changed\n");
        write(
          settingsPath(checkout.path),
          JSON.stringify({
            permissions: { allow: ["Bash(ls *)", "Bash(date:*)", "Bash(whoami)"] },
          }),
        );
        const refusal = { _tag: "WorktreeDirty", path: checkout.path, changedFiles: 1 };
        const checked = yield* Effect.flip(
          checkouts.checkRelease(thread, { removeWorktree: { force: false } }),
        );
        expect(checked).toMatchObject(refusal);
        yield* checkouts.checkRelease(thread, { removeWorktree: { force: true } });
        yield* checkouts.checkRelease(thread, {});
        const dirty = yield* Effect.flip(
          checkouts.release(thread, {
            removeWorktree: { force: false },
            permissionRules: ["Bash(date:*)"],
          }),
        );
        expect(dirty).toMatchObject(refusal);
        expect(fs.existsSync(checkout.path)).toBe(true);
        expect(yield* checkpoints.list(root, thread.id)).toHaveLength(1);
        expect(readPermissionRules(root).allow).toEqual(["Bash(ls *)"]);

        yield* release(thread, {
          removeWorktree: { force: true },
          permissionRules: ["Bash(date:*)"],
        });
        expect(fs.existsSync(checkout.path)).toBe(false);
        expect(yield* checkpoints.list(root, thread.id)).toEqual([]);
        expect(readPermissionRules(root).allow).toEqual(["Bash(ls *)", "Bash(date:*)"]);

        // Without `repoRoot`: the refs still go with the worktree.
        const { repoRoot, ...bare } = yield* checkouts.prepare(
          { kind: "newWorktree", branch: "c" },
          [],
          root,
        );
        expect(repoRoot).toBe(root);
        const unrooted = { ...threadAt(bare), id: "thread-2" as ThreadId };
        yield* checkpoints.snapshot(bare.path, unrooted.id, "turn-1");
        yield* release(unrooted, { removeWorktree: { force: true } });
        expect(fs.existsSync(bare.path)).toBe(false);
        expect(yield* checkpoints.list(root, unrooted.id)).toEqual([]);

        // Deleted outside Gram, and without `repoRoot` too: the project's folder is the repo, and the
        // removal prunes what git still had registered.
        const store = yield* ThreadStore;
        const project = yield* store.ensureProject({ root, name: "r" });
        const { repoRoot: _gone, ...deleted } = yield* checkouts.prepare(
          { kind: "newWorktree", branch: "d" },
          [],
          root,
        );
        fs.rmSync(deleted.path, { recursive: true, force: true });
        const orphan = { ...threadAt(deleted), id: "thread-3" as ThreadId, projectId: project.id };
        yield* checkouts.checkRelease(orphan, { removeWorktree: { force: false } });
        yield* release(orphan, { removeWorktree: { force: false } });
        expect(run(root, "worktree", "list", "--porcelain")).not.toContain(deleted.path);

        // A worktree the thread followed its agent into is the one restored, not the launch folder.
        const followed = yield* checkouts.prepare({ kind: "newWorktree", branch: "f" }, [], root);
        fs.rmSync(followed.path, { recursive: true, force: true });
        const follower = {
          ...threadAt({ kind: "main", path: root }),
          id: "thread-4" as ThreadId,
          currentCheckout: followed,
        };
        const restored = yield* checkouts.restore(follower, undefined);
        if (restored.kind !== "restored")
          throw new Error("Expected the followed worktree to be restored");
        expect(restored).toEqual({
          kind: "restored",
          source: "local",
          worktreeSetup: {
            generation: expect.stringMatching(/^[0-9a-f-]{36}$/),
            revision: run(followed.path, "rev-parse", "HEAD").trim(),
          },
        });
        expect(restored.worktreeSetup?.generation).not.toBe(followed.worktreeSetup?.generation);
        expect(fs.existsSync(followed.path)).toBe(true);
        const main = yield* checkouts
          .restore(threadAt({ kind: "main", path: root }), undefined)
          .pipe(Effect.flip);
        expect(main).toMatchObject({ _tag: "InvalidState" });

        yield* release(threadAt({ kind: "main", path: root }), { removeWorktree: { force: true } });
        expect(fs.existsSync(root)).toBe(true);
        yield* checkouts.release(thread, {});
      }).pipe(Effect.provide(TestLayer)),
  );
});
