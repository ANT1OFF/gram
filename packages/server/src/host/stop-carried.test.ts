// Work GitHub refuses for workflow files its branch only fell behind on: carried there by a commit
// with the default branch's own, and put back as it was. The remote is a bare repository whose hook
// refuses as GitHub does: by the pushed commit's workflow files alone, held to the default branch's.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { isWorkflowUnsaved, Proc, wipRef } from "@gram/git";
import * as Effect from "effect/Effect";
import { hasGit, removeDir, run, write } from "../git/test-repo.ts";
import { makeAdmission } from "./admission.ts";
import { cloneTo, FILE, IDLE, live, replaced, THREAD, worktree } from "./stop-test-fixtures.ts";
import { stopOn } from "./stop.ts";

const URL = "https://git.example.test/acme/widgets.git";
const FLOW = ".github/workflows/ci.yml";

const HOOK = `#!/bin/sh
[ "$1" = refs/heads/main ] && exit 0
case "$3" in 0000*) exit 0;; esac
theirs=$(git rev-parse --verify --quiet main:.github/workflows)
new=$(git rev-parse --verify --quiet "$3:.github/workflows")
[ "$new" = "$theirs" ] && exit 0
echo "refusing to allow a GitHub App to create or update workflow \\\`${FLOW}\\\` without \\\`workflows\\\` permission" >&2
exit 1
`;

/** A thread's branch off a main whose workflow file has changed since, at a remote like GitHub. */
const behind = Effect.gen(function* () {
  const { repo, origin } = yield* worktree;
  run(origin, "symbolic-ref", "HEAD", "refs/heads/main");
  run(repo, "stash", "--quiet", "--include-untracked");
  write(join(repo, FLOW), "on: push\n");
  run(repo, "add", "-A");
  run(repo, "commit", "--quiet", "-m", "a workflow");
  run(repo, "push", "--quiet", "origin", "main");
  run(repo, "checkout", "--quiet", "-b", "gram/worker");
  const other = cloneTo(origin, join(origin, "..", "other"));
  const mainMovesOn = (text: string) => {
    write(join(other, FLOW), text);
    run(other, "add", "-A");
    run(other, "commit", "--quiet", "-m", "change the workflow");
    run(other, "push", "--quiet", "origin", "main");
  };
  mainMovesOn("on: pull_request\n");
  writeFileSync(join(origin, "hooks", "update"), HOOK, { mode: 0o755 });
  const stop = stopOn({
    proc: yield* Proc,
    busy: Effect.succeed(IDLE),
    admission: makeAdmission(),
    protocols: FILE,
  });
  const keep = Effect.map(
    stop.keep({ checkouts: [{ threadId: THREAD, cwd: repo }] }),
    (kept) => kept[0]!,
  );
  const atRemote = () => run(origin, "rev-parse", wipRef(THREAD, repo)).trim();
  return { repo, origin, other, keep, atRemote, mainMovesOn };
});

describe.skipIf(!hasGit)("work refused for workflow files its branch fell behind on", () => {
  it.live("is saved, commits and edits, and comes back as it was on another disk", () =>
    Effect.gen(function* () {
      const { repo, origin, keep, atRemote, mainMovesOn } = yield* behind;
      write(join(repo, "done.txt"), "committed\n");
      run(repo, "add", "-A");
      run(repo, "commit", "--quiet", "-m", "mine");
      const head = run(repo, "rev-parse", "HEAD").trim();
      write(join(repo, "tracked.txt"), "edited\n");
      write(join(repo, "new.txt"), "untracked\n");
      const status = run(repo, "status", "--porcelain");
      const kept = yield* keep;
      expect(kept).toMatchObject({ pushed: true, ref: wipRef(THREAD, repo) });
      expect(kept).not.toHaveProperty("note");
      expect(atRemote()).toBe(kept.commit);
      // Nothing of it is a workflow change at the remote, and the folder is as it was.
      expect(run(origin, "diff", "--name-only", "main", kept.commit!, "--", ".github")).toBe("");
      expect(run(repo, "rev-parse", "HEAD").trim()).toBe(head);
      expect(run(repo, "status", "--porcelain")).toBe(status);
      expect(readFileSync(join(repo, FLOW), "utf8")).toBe("on: push\n");
      // Kept again unchanged, main's workflow changed once more: the same commit holds.
      mainMovesOn("on: workflow_dispatch\n");
      expect(yield* keep).toMatchObject({ pushed: true, commit: kept.commit });
      // More work goes in its place.
      write(join(repo, "new.txt"), "untracked, more\n");
      const later = yield* keep;
      expect(later).toMatchObject({ pushed: true });
      expect(later.commit).not.toBe(kept.commit);
      expect(atRemote()).toBe(later.commit);

      removeDir(repo);
      const { stop } = yield* replaced(origin);
      expect(
        yield* stop.restore!({
          threadId: THREAD,
          cwd: repo,
          url: URL,
          branch: "gram/worker",
          commit: later.commit,
        }),
      ).toMatchObject({ restored: true, uncommitted: true, source: "ref" });
      expect(run(repo, "rev-parse", "HEAD").trim()).toBe(head);
      expect(run(repo, "symbolic-ref", "--short", "HEAD").trim()).toBe("gram/worker");
      expect(run(repo, "status", "--porcelain")).toBe(status);
      expect(readFileSync(join(repo, "new.txt"), "utf8")).toBe("untracked, more\n");
      expect(readFileSync(join(repo, FLOW), "utf8")).toBe("on: push\n");
      // It carries on from there: its next work replaces what it was put back from.
      write(join(repo, "new.txt"), "on the new disk\n");
      const next = yield* Effect.map(
        stop.keep({ checkouts: [{ threadId: THREAD, cwd: repo }] }),
        (all) => all[0]!,
      );
      expect(next).toMatchObject({ pushed: true });
      expect(atRemote()).toBe(next.commit);
    }).pipe(Effect.scoped, live),
  );

  it.live("is saved for a clean folder, and comes back by its commit once the ref is gone", () =>
    Effect.gen(function* () {
      const { repo, origin, keep, atRemote } = yield* behind;
      const head = run(repo, "rev-parse", "HEAD").trim();
      const kept = yield* keep;
      expect(kept).toMatchObject({ pushed: true });
      expect(atRemote()).toBe(kept.commit);
      run(origin, "update-ref", "-d", wipRef(THREAD, repo));
      const { disk, stop } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "worker");
      expect(
        yield* stop.restore!({
          threadId: THREAD,
          cwd,
          url: URL,
          branch: "gram/worker",
          commit: kept.commit,
        }),
      ).toMatchObject({ restored: true, uncommitted: false });
      expect(run(cwd, "rev-parse", "HEAD").trim()).toBe(head);
      expect(run(cwd, "status", "--porcelain")).toBe("");
    }).pipe(Effect.scoped, live),
  );

  it.live("replaces its own carried save though the push that landed was never heard of", () =>
    Effect.gen(function* () {
      const { repo, keep, atRemote } = yield* behind;
      write(join(repo, "new.txt"), "untracked\n");
      yield* keep;
      const lease = run(repo, "for-each-ref", "--format=%(refname)", "refs/gram/wip-lease").trim();
      run(repo, "update-ref", "-d", lease);
      const again = yield* keep;
      expect(again).toMatchObject({ pushed: true });
      expect(atRemote()).toBe(again.commit);
    }).pipe(Effect.scoped, live),
  );

  it.live(
    "is not mistaken for the default branch's workflow files, taken in and not committed",
    () =>
      Effect.gen(function* () {
        const { repo, origin, keep } = yield* behind;
        const kept = yield* keep;
        removeDir(repo);
        const asked = { threadId: THREAD, cwd: repo, url: URL, branch: "gram/worker" };
        const second = yield* replaced(origin);
        yield* second.stop.restore!({ ...asked, commit: kept.commit });
        run(repo, "checkout", "origin/main", "--", ".github/workflows");
        const edited = (yield* second.stop.keep({ checkouts: [asked] }))[0]!;
        expect(edited).toMatchObject({ pushed: true, saved: { uncommitted: true } });
        removeDir(repo);
        const third = yield* replaced(origin);
        expect(yield* third.stop.restore!({ ...asked, commit: edited.commit })).toMatchObject({
          restored: true,
          uncommitted: true,
        });
        expect(readFileSync(join(repo, FLOW), "utf8")).toBe("on: pull_request\n");
        expect(run(repo, "status", "--porcelain")).toContain(FLOW);
      }).pipe(Effect.scoped, live),
  );

  it.live("comes back from its branch once that holds it and the ref is gone", () =>
    Effect.gen(function* () {
      const { repo, origin, keep } = yield* behind;
      write(join(repo, "done.txt"), "committed\n");
      run(repo, "add", "-A");
      run(repo, "commit", "--quiet", "-m", "mine");
      const head = run(repo, "rev-parse", "HEAD").trim();
      const { commit } = yield* keep;
      const asked = { threadId: THREAD, cwd: repo, url: URL, branch: "gram/worker", commit };
      // A branch without the work is still no stand-in for it.
      run(origin, "update-ref", "refs/heads/gram/worker", "main");
      run(origin, "update-ref", "-d", wipRef(THREAD, repo));
      removeDir(repo);
      expect(yield* (yield* replaced(origin)).stop.restore!(asked)).toMatchObject({
        restored: false,
        keptGone: true,
      });
      run(origin, "update-ref", "refs/heads/gram/worker", head);
      expect(yield* (yield* replaced(origin)).stop.restore!(asked)).toMatchObject({
        restored: true,
        commit: head,
        source: "branch",
      });
      expect(readFileSync(join(repo, "done.txt"), "utf8")).toBe("committed\n");
    }).pipe(Effect.scoped, live),
  );

  it.live("says why in words when the default branch's own files are refused as well", () =>
    Effect.gen(function* () {
      const { origin, keep } = yield* behind;
      writeFileSync(join(origin, "hooks", "update"), HOOK.replace(/^\[ "\$new".*\n/m, ""));
      const kept = yield* keep;
      expect(kept.pushed).toBe(false);
      expect(kept.note).toContain("default branch's own workflow files");
      expect(kept.note).not.toContain("remote:");
      expect(isWorkflowUnsaved(kept.note!)).toBe(true);
    }).pipe(Effect.scoped, live),
  );

  it.live("doesn't say a workflow file changed when the remote couldn't be asked", () =>
    Effect.gen(function* () {
      const { origin, keep } = yield* behind;
      // The remote goes away right after it refused the push.
      writeFileSync(
        join(origin, "hooks", "update"),
        HOOK.replace("exit 1\n", 'mv "$GIT_DIR/HEAD" "$GIT_DIR/HEAD.away"\nexit 1\n'),
      );
      const kept = yield* keep;
      expect(kept.pushed).toBe(false);
      expect(isWorkflowUnsaved(kept.note!)).toBe(false);
      expect(kept.note).not.toMatch(/workflow/);
    }).pipe(Effect.scoped, live),
  );
});

const refused = (repo: string, origin: string) => ({
  kept: (note: string | undefined) => {
    expect(isWorkflowUnsaved(note ?? "")).toBe(true);
    expect(note).toContain(FLOW);
    expect(run(origin, "for-each-ref", "--format=%(refname)").trim()).toBe("refs/heads/main");
    expect(existsSync(join(repo, FLOW))).toBe(true);
  },
});

describe.skipIf(!hasGit)("work with a workflow change of the thread's own", () => {
  it.live("is not carried: uncommitted, committed, or committed and taken back", () =>
    Effect.gen(function* () {
      const { repo, origin, keep } = yield* behind;
      const is = refused(repo, origin);
      write(join(repo, FLOW), "on: mine\n");
      const edited = yield* keep;
      expect(edited.pushed).toBe(false);
      is.kept(edited.note);
      run(repo, "commit", "--quiet", "-am", "my workflow");
      const committed = yield* keep;
      expect(committed.pushed).toBe(false);
      is.kept(committed.note);
      run(repo, "revert", "--no-edit", "HEAD");
      const reverted = yield* keep;
      expect(reverted.pushed).toBe(false);
      is.kept(reverted.note);
    }).pipe(Effect.scoped, live),
  );

  it.live("is not carried when only a merge changed it, and a later one took it back", () =>
    Effect.gen(function* () {
      const { repo, other, keep, mainMovesOn } = yield* behind;
      write(join(repo, "a.txt"), "mine\n");
      run(repo, "add", "-A");
      run(repo, "commit", "--quiet", "-m", "mine");
      const merge = (text?: string) => {
        run(repo, "fetch", "--quiet", "origin");
        run(repo, "merge", "--quiet", "--no-commit", "--no-ff", "origin/main");
        if (text !== undefined) write(join(repo, FLOW), text);
        else run(repo, "checkout", "origin/main", "--", ".github/workflows");
        run(repo, "add", "-A");
        run(repo, "commit", "--quiet", "-m", "merge main");
      };
      const mainAdds = (file: string) => {
        write(join(other, file), "theirs\n");
        run(other, "add", "-A");
        run(other, "commit", "--quiet", "-m", `add ${file}`);
        run(other, "push", "--quiet", "origin", "main");
      };
      // Merges that take the default branch's version are no change of the thread's.
      merge();
      mainMovesOn("on: second\n");
      expect(yield* keep).toMatchObject({ pushed: true });
      merge("on: mine\n");
      mainAdds("z.txt");
      merge();
      mainMovesOn("on: third\n");
      const kept = yield* keep;
      expect(kept.pushed).toBe(false);
      expect(isWorkflowUnsaved(kept.note!)).toBe(true);
    }).pipe(Effect.scoped, live),
  );

  it.live("is not carried for a new workflow file git doesn't know yet", () =>
    Effect.gen(function* () {
      const { repo, origin, keep } = yield* behind;
      write(join(repo, ".github/workflows/mine.yml"), "on: mine\n");
      const kept = yield* keep;
      expect(kept.pushed).toBe(false);
      refused(repo, origin).kept(kept.note);
    }).pipe(Effect.scoped, live),
  );

  it.live("is not carried where the remote names no default branch to hold it to", () =>
    Effect.gen(function* () {
      const { repo, origin, keep } = yield* behind;
      run(origin, "symbolic-ref", "HEAD", "refs/heads/none");
      const kept = yield* keep;
      expect(kept.pushed).toBe(false);
      refused(repo, origin).kept(kept.note);
    }).pipe(Effect.scoped, live),
  );
});
