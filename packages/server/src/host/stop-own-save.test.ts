// A folder whose ref at the remote it no longer knows as its own: what keeps such a ref from being
// left behind, and what a stop says of a folder that has nothing the remote lacks beside one.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Proc, WIP_LEASE_REFUSED, wipRef } from "@gram/git";
import * as Effect from "effect/Effect";
import { hasGit, removeDir, run, write } from "../git/test-repo.ts";
import { makeAdmission } from "./admission.ts";
import { cloneTo, FILE, IDLE, live, replaced, THREAD, worktree } from "./stop-test-fixtures.ts";
import { stopOn } from "./stop.ts";

const URL = "https://git.example.test/acme/widgets.git";

const keeping = (cwd: string) =>
  Effect.gen(function* () {
    const stop = stopOn({
      proc: yield* Proc,
      busy: Effect.succeed(IDLE),
      admission: makeAdmission(),
      protocols: FILE,
    });
    return Effect.map(stop.keep({ checkouts: [{ threadId: THREAD, cwd }] }), (kept) => kept[0]!);
  });

const refsAt = (origin: string) =>
  run(origin, "for-each-ref", "--format=%(refname)").trim().split("\n").toSorted();

/** Commits on the remote's main from another clone, as others' merges are. */
const mainMovesOn = (origin: string, file = "others.txt") => {
  const other = cloneTo(origin, join(origin, "..", `other-${file}`));
  write(join(other, file), "theirs\n");
  run(other, "add", "-A");
  run(other, "commit", "--quiet", "-m", `add ${file}`);
  run(other, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  return run(other, "rev-parse", "HEAD").trim();
};

/** A clean folder on main, whose ref at the remote names work this folder never had. */
const besideOtherWork = Effect.gen(function* () {
  const { repo, origin } = yield* worktree;
  run(repo, "push", "--quiet", "origin", "main");
  const keep = yield* keeping(repo);
  const saved = (yield* keep).commit!;
  // The disk is lost, and the folder is there again as a fresh clone, on main.
  removeDir(repo);
  cloneTo(origin, repo);
  const theirs = () => run(origin, "rev-parse", wipRef(THREAD, repo)).trim();
  return { repo, origin, keep, saved, theirs };
});

describe.skipIf(!hasGit)("a folder's own save at the remote", () => {
  it.live("is known as its own, and goes, though a keep failed since the folder was clean", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "main");
      const keep = yield* keeping(repo);
      expect(yield* keep).toMatchObject({ pushed: true, ref: wipRef(THREAD, repo) });
      run(repo, "checkout", "--quiet", "--", ".");
      run(repo, "clean", "--quiet", "-fd");
      renameSync(origin, `${origin}.away`);
      expect(yield* keep).toMatchObject({ pushed: false });
      renameSync(`${origin}.away`, origin);
      const caught = yield* keep;
      expect(caught).toMatchObject({ pushed: true, caughtUp: true });
      expect(caught).not.toHaveProperty("note");
      expect(refsAt(origin)).toEqual(["refs/heads/main"]);
    }).pipe(Effect.scoped, live),
  );
});

describe.skipIf(!hasGit)("a save that was fetched and not put back", () => {
  /** A worktree's only save fetched for it by a restore that then refused, and it made again clean. */
  const refusedRestore = Effect.gen(function* () {
    const { repo, origin } = yield* worktree;
    run(repo, "push", "--quiet", "origin", "main");
    const { stop, clone, disk } = yield* replaced(origin);
    cloneTo(origin, clone);
    const cwd = join(disk, "worktrees", "w");
    run(clone, "worktree", "add", "--quiet", "-b", "gram/w", cwd, "main");
    run(cwd, "push", "--quiet", "origin", "gram/w");
    write(join(cwd, "precious.txt"), "only copy\n");
    const keep = Effect.map(
      stop.keep({ checkouts: [{ threadId: THREAD, cwd }] }),
      (kept) => kept[0]!,
    );
    const { commit } = yield* keep;
    run(clone, "worktree", "remove", "--force", cwd);
    const elsewhere = join(disk, "elsewhere");
    run(clone, "worktree", "add", "--quiet", elsewhere, "gram/w");
    const asked = { threadId: THREAD, cwd, url: URL, branch: "gram/w", commit: commit! };
    yield* Effect.flip(stop.restore!(asked));
    expect(existsSync(cwd)).toBe(false);
    run(clone, "worktree", "remove", "--force", elsewhere);
    run(clone, "worktree", "add", "--quiet", cwd, "gram/w");
    const theirs = () => run(origin, "rev-parse", wipRef(THREAD, cwd)).trim();
    return { origin, clone, cwd, stop, keep, commit: commit!, asked, theirs };
  });

  it.live("stays at the remote when its folder, made again without it, is caught up", () =>
    Effect.gen(function* () {
      const { clone, cwd, stop, keep, commit, asked, theirs } = yield* refusedRestore;
      const kept = yield* keep;
      expect(kept).toMatchObject({ pushed: true, caughtUp: true });
      expect(kept.note).toContain("was left there");
      expect(theirs()).toBe(commit);
      // Nor is it replaced by what the folder holds now.
      write(join(cwd, "mine.txt"), "mine\n");
      expect(yield* keep).toMatchObject({ pushed: false, note: WIP_LEASE_REFUSED });
      expect(theirs()).toBe(commit);
      // It can still be put back, and is the folder's own again then.
      run(clone, "worktree", "remove", "--force", cwd);
      expect(yield* stop.restore!(asked)).toMatchObject({ restored: true });
      expect(readFileSync(join(cwd, "precious.txt"), "utf8")).toBe("only copy\n");
      write(join(cwd, "more.txt"), "more\n");
      expect(yield* keep).toMatchObject({ pushed: true });
    }).pipe(Effect.scoped, live),
  );

  it.live("stays there too for a host that died before it put the save back", () =>
    Effect.gen(function* () {
      const { clone, keep, commit, cwd, theirs } = yield* refusedRestore;
      // The ref the refused restore took away again, as a host that died in between leaves it.
      run(clone, "update-ref", wipRef(THREAD, cwd), commit);
      expect(yield* keep).toMatchObject({ caughtUp: true });
      expect(theirs()).toBe(commit);
    }).pipe(Effect.scoped, live),
  );

  it.live("no longer counts once it is gone there and the folder saved its own", () =>
    Effect.gen(function* () {
      const { origin, cwd, keep, theirs } = yield* refusedRestore;
      run(origin, "update-ref", "-d", wipRef(THREAD, cwd));
      for (const text of ["mine\n", "mine, more\n"]) {
        write(join(cwd, "mine.txt"), text);
        const kept = yield* keep;
        expect(kept).toMatchObject({ pushed: true });
        expect(theirs()).toBe(kept.commit);
      }
    }).pipe(Effect.scoped, live),
  );
});

describe.skipIf(!hasGit)("a save whose restore failed before anything was fetched", () => {
  /** A worktree whose only save is at the remote, and what loses the folder and makes it again. */
  const saved = Effect.gen(function* () {
    const { repo, origin } = yield* worktree;
    run(repo, "push", "--quiet", "origin", "main");
    const { stop, clone, disk } = yield* replaced(origin);
    cloneTo(origin, clone);
    const cwd = join(disk, "worktrees", "w");
    run(clone, "worktree", "add", "--quiet", "-b", "gram/w", cwd, "main");
    run(cwd, "push", "--quiet", "origin", "gram/w");
    write(join(cwd, "precious.txt"), "only copy\n");
    const keep = Effect.map(
      stop.keep({ checkouts: [{ threadId: THREAD, cwd }] }),
      (kept) => kept[0]!,
    );
    const commit = (yield* keep).commit!;
    const lose = () => run(clone, "worktree", "remove", "--force", cwd);
    const remake = () => run(clone, "worktree", "add", "--quiet", cwd, "gram/w");
    const away = () => renameSync(origin, `${origin}.away`);
    const back = () => renameSync(`${origin}.away`, origin);
    const asked = { threadId: THREAD, cwd, url: URL, branch: "gram/w" };
    const theirs = () => run(origin, "rev-parse", wipRef(THREAD, cwd)).trim();
    return { origin, clone, cwd, stop, keep, commit, lose, remake, away, back, asked, theirs };
  });

  it.live("stays when the remote was away, a keep failing in between or not", () =>
    Effect.gen(function* () {
      for (const keptWhileAway of [false, true]) {
        const at = yield* saved;
        at.lose();
        at.away();
        yield* Effect.flip(at.stop.restore!({ ...at.asked, commit: at.commit }));
        at.remake();
        if (keptWhileAway) expect(yield* at.keep).toMatchObject({ pushed: false });
        at.back();
        const kept = yield* at.keep;
        expect(kept).toMatchObject({ pushed: true, caughtUp: true });
        expect(kept.note).toContain("was left there");
        expect(at.theirs()).toBe(at.commit);
        // Put back, it is the folder's own again: its next work replaces it.
        at.lose();
        expect(yield* at.stop.restore!({ ...at.asked, commit: at.commit })).toMatchObject({
          restored: true,
        });
        expect(readFileSync(join(at.cwd, "precious.txt"), "utf8")).toBe("only copy\n");
        write(join(at.cwd, "more.txt"), "more\n");
        const next = yield* at.keep;
        expect(next).toMatchObject({ pushed: true });
        expect(at.theirs()).toBe(next.commit);
      }
    }).pipe(Effect.scoped, live),
  );

  it.live("stays when the record names an older save, or says the folder was caught up", () =>
    Effect.gen(function* () {
      for (const caughtUp of [false, true]) {
        const at = yield* saved;
        const head = run(at.cwd, "rev-parse", "HEAD").trim();
        write(join(at.cwd, "precious.txt"), "newer only copy\n");
        const newer = (yield* at.keep).commit;
        at.lose();
        const restore = at.stop.restore!(
          caughtUp ? { ...at.asked, commit: head, caughtUp } : { ...at.asked, commit: at.commit },
        );
        if (caughtUp) expect(yield* restore).toMatchObject({ restored: true });
        else {
          yield* Effect.flip(restore);
          at.remake();
        }
        expect(yield* at.keep).toMatchObject({ pushed: true, caughtUp: true });
        expect(at.theirs()).toBe(newer);
      }
    }).pipe(Effect.scoped, live),
  );

  it.live("is still the folder's own to replace once the folder was caught up past it", () =>
    Effect.gen(function* () {
      const at = yield* saved;
      run(at.cwd, "add", "-A");
      run(at.cwd, "commit", "--quiet", "-m", "all of it");
      run(at.cwd, "push", "--quiet", "origin", "gram/w");
      // The remote takes no deletion just then, so the outdated save stays there.
      writeFileSync(
        join(at.origin, "hooks", "update"),
        '#!/bin/sh\ncase "$3" in 0000*) exit 1;; esac\n',
        { mode: 0o755 },
      );
      const caught = yield* at.keep;
      expect(caught).toMatchObject({ pushed: true, caughtUp: true });
      expect(caught.note).toContain("couldn't be deleted");
      at.lose();
      yield* at.stop.restore!({ ...at.asked, commit: caught.commit, caughtUp: true });
      write(join(at.cwd, "more.txt"), "more\n");
      const next = yield* at.keep;
      expect(next).toMatchObject({ pushed: true });
      expect(at.theirs()).toBe(next.commit);
    }).pipe(Effect.scoped, live),
  );
});

describe.skipIf(!hasGit)("a clean folder beside other work of its thread at the remote", () => {
  it.live("is safe once its branch there moved past it, and the other work stays", () =>
    Effect.gen(function* () {
      const { repo, origin, keep, saved, theirs } = yield* besideOtherWork;
      const head = run(repo, "rev-parse", "HEAD").trim();
      // Moved on without this folder hearing of it: the remote is asked, not what is here.
      const tip = mainMovesOn(origin);
      const kept = yield* keep;
      expect(kept).toMatchObject({ commit: head, branch: "main", pushed: true, caughtUp: true });
      expect(kept).not.toHaveProperty("ref");
      expect(kept.note).toContain("was left there");
      expect(theirs()).toBe(saved);
      expect(run(repo, "rev-parse", "HEAD").trim()).toBe(head);

      // On another disk it comes back from its branch, which holds all of it.
      const { disk, stop } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "worker");
      expect(
        yield* stop.restore!({
          threadId: THREAD,
          cwd,
          url: URL,
          branch: "main",
          commit: head,
          caughtUp: true,
        }),
      ).toMatchObject({ restored: true, commit: tip, source: "branch" });
      expect(existsSync(join(cwd, "others.txt"))).toBe(true);
      expect(theirs()).toBe(saved);
    }).pipe(Effect.scoped, live),
  );

  it.live("is not safe with anything the remote lacks, or on a branch that isn't there", () =>
    Effect.gen(function* () {
      const { repo, origin, keep, saved, theirs } = yield* besideOtherWork;
      mainMovesOn(origin);
      const unsafe = { pushed: false, note: WIP_LEASE_REFUSED };
      // A file git doesn't know, an edit, one staged only, and a commit.
      write(join(repo, "mine.txt"), "mine\n");
      expect(yield* keep).toMatchObject(unsafe);
      run(repo, "add", "-A");
      expect(yield* keep).toMatchObject(unsafe);
      run(repo, "commit", "--quiet", "-m", "mine");
      expect(yield* keep).toMatchObject(unsafe);
      run(repo, "reset", "--quiet", "--hard", "HEAD~1");
      expect(yield* keep).toMatchObject({ pushed: true, caughtUp: true });
      write(join(repo, "tracked.txt"), "edited\n");
      expect(yield* keep).toMatchObject(unsafe);
      expect(readFileSync(join(repo, "tracked.txt"), "utf8")).toBe("edited\n");
      run(repo, "checkout", "--quiet", "--", ".");
      // The commit is on main, but a resume would look for this branch.
      run(repo, "checkout", "--quiet", "-b", "gram/worker");
      expect(yield* keep).toMatchObject(unsafe);
      run(repo, "checkout", "--quiet", "--detach");
      expect(yield* keep).toMatchObject(unsafe);
      expect(theirs()).toBe(saved);
    }).pipe(Effect.scoped, live),
  );

  it.live("is not safe once its branch at the remote was pushed over without its commit", () =>
    Effect.gen(function* () {
      const { repo, origin, keep, saved, theirs } = yield* besideOtherWork;
      write(join(repo, "mine.txt"), "mine\n");
      run(repo, "add", "-A");
      run(repo, "commit", "--quiet", "-m", "mine");
      run(repo, "push", "--quiet", "origin", "main");
      const other = cloneTo(origin, join(origin, "..", "over"));
      run(other, "reset", "--quiet", "--hard", "HEAD~1");
      run(other, "push", "--quiet", "--force", "origin", "HEAD:refs/heads/main");
      expect(yield* keep).toMatchObject({ pushed: false, note: WIP_LEASE_REFUSED });
      expect(theirs()).toBe(saved);
    }).pipe(Effect.scoped, live),
  );
});
