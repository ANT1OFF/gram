import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { fetchKeptCommit, Proc, wipRef } from "@gram/git";
import * as Effect from "effect/Effect";
import { hasGit, run } from "../git/test-repo.ts";
import { makeAdmission } from "./admission.ts";
import { FILE, IDLE, live, replaced, THREAD, worktree } from "./stop-test-fixtures.ts";
import { stopOn } from "./stop.ts";

const URL = "https://git.example.test/acme/widgets.git";

describe.skipIf(!hasGit)("a folder whose branch is gone from the remote", () => {
  it.live("puts a caught-up folder back once its pull request merged and its branch is gone", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      run(repo, "checkout", "--quiet", "-b", "gram/worker");
      run(repo, "add", "-A");
      run(repo, "commit", "--quiet", "-m", "all of it");
      run(repo, "push", "--quiet", "origin", "gram/worker");
      const old = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
      });
      const prepared = yield* old.prepare({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      const commit = prepared.kept[0]?.commit;
      expect(prepared.kept[0]).toMatchObject({ caughtUp: true, branch: "gram/worker" });
      // Squashed into main: the remote has the commit through its pull request alone.
      run(origin, "update-ref", "refs/pull/1/head", "refs/heads/gram/worker");
      run(origin, "update-ref", "-d", "refs/heads/gram/worker");

      const { disk, stop } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "worker");
      const asked = { threadId: THREAD, cwd, url: URL, branch: "gram/worker", caughtUp: true };
      // A commit the remote never had is not made up from anything else.
      expect(yield* stop.restore!({ ...asked, commit: "0".repeat(40) })).toEqual({
        restored: false,
        note: "Nothing was kept of it at the remote.",
      });
      expect(existsSync(cwd)).toBe(false);
      expect(yield* stop.restore!({ ...asked, commit })).toEqual({
        restored: true,
        commit,
        uncommitted: false,
        source: "branch",
        note: "Its branch is gone from the remote; the folder is at the commit the stop kept.",
      });
      expect(run(cwd, "rev-parse", "HEAD").trim()).toBe(commit);
      expect(run(cwd, "symbolic-ref", "--short", "HEAD").trim()).toBe("gram/worker");
      expect(readFileSync(join(cwd, "new.txt"), "utf8")).toBe("untracked\n");
      expect(run(cwd, "status", "--porcelain")).toBe("");
    }).pipe(Effect.scoped, live),
  );

  it.live("puts back uncommitted work whose ref and branch are both gone from the remote", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      run(repo, "checkout", "--quiet", "-b", "gram/worker");
      const old = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
      });
      const prepared = yield* old.prepare({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      const commit = prepared.kept[0]?.commit;
      run(origin, "update-ref", "-d", wipRef(THREAD, repo));

      const { disk, stop } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "worker");
      expect(
        yield* stop.restore!({ threadId: THREAD, cwd, url: URL, branch: "gram/worker", commit }),
      ).toMatchObject({ restored: true, commit, uncommitted: true, source: "ref" });
      expect(readFileSync(join(cwd, "tracked.txt"), "utf8")).toBe("work in progress\n");
      expect(run(cwd, "status", "--porcelain")).toContain("?? new.txt");
    }).pipe(Effect.scoped, live),
  );

  it.live("takes a caught-up folder's exact ref once its branch is gone", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      run(repo, "checkout", "--quiet", "-b", "gram/worker");
      run(repo, "add", "-A");
      run(repo, "commit", "--quiet", "-m", "all of it");
      const kept = run(repo, "rev-parse", "HEAD").trim();
      run(repo, "push", "--quiet", "origin", `${kept}:${wipRef(THREAD)}`);

      const { disk, stop } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "worker");
      expect(
        yield* stop.restore!({
          threadId: THREAD,
          cwd,
          url: URL,
          branch: "gram/worker",
          commit: kept,
          caughtUp: true,
        }),
      ).toMatchObject({ restored: true, commit: kept, source: "ref" });
      expect(run(cwd, "rev-parse", "HEAD").trim()).toBe(kept);
    }).pipe(Effect.scoped, live),
  );

  it.live("says so when the thread's ref at the remote holds other work", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      run(repo, "checkout", "--quiet", "-b", "gram/worker");
      run(repo, "add", "-A");
      run(repo, "commit", "--quiet", "-m", "all of it");
      const kept = run(repo, "rev-parse", "HEAD").trim();
      run(repo, "push", "--quiet", "origin", `${kept}:refs/pull/1/head`);
      run(repo, "commit", "--quiet", "--allow-empty", "-m", "other work");
      const other = run(repo, "rev-parse", "HEAD").trim();
      run(repo, "push", "--quiet", "origin", `${other}:${wipRef(THREAD)}`);

      const { disk, stop } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "worker");
      const asked = { threadId: THREAD, cwd, url: URL, branch: "gram/worker", caughtUp: true };
      const restored = yield* stop.restore!({ ...asked, commit: kept });
      expect(restored).toMatchObject({ restored: true, commit: kept });
      expect(restored.note).toContain("Its branch is gone from the remote");
      expect(restored.note).toContain(`${wipRef(THREAD)} at the remote isn't the commit`);
      expect(run(origin, "rev-parse", wipRef(THREAD)).trim()).toBe(other);
    }).pipe(Effect.scoped, live),
  );

  it.live("doesn't call work gone when the remote couldn't be asked for it", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      const { clone, stop } = yield* replaced(origin);
      yield* stop.restore!({ threadId: THREAD, cwd: join(clone, "..", "first"), url: URL });
      const commit = "1".repeat(40);
      expect(yield* fetchKeptCommit(clone, THREAD, commit, "origin", FILE)).toBeUndefined();
      run(clone, "remote", "set-url", "origin", join(origin, "missing"));
      const failed = yield* fetchKeptCommit(clone, THREAD, commit, "origin", FILE).pipe(
        Effect.flip,
      );
      expect(failed.message).toContain("missing");
    }).pipe(Effect.scoped, live),
  );
});
