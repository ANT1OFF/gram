import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { describe, expect, it } from "@effect/vitest";
import { HOST_PROTOCOL_VERSION, LOCAL_HOST_ID, ThreadId } from "@gram/contracts";
import type { HostBusy } from "@gram/contracts/host";
import { Proc, ProcLive, pushWip, snapshotWip, wipRef, Worktrees, WorktreesLive } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { hasGit, makeRepo, removeDir, run, tempDir, write } from "../git/test-repo.ts";
import { makeAdmission } from "./admission.ts";
import { HOST_RESTORE_MS, HOST_STEP_MARGIN_MS } from "./budgets.ts";
import { attachmentsOnHost, fileReadsOn } from "./file-reads.ts";
import { filesOn } from "./files.ts";
import { gitOn } from "./git.ts";
import {
  connectHost,
  HOST_FEATURES,
  HOST_SERVES,
  type HostService,
  serveHost,
} from "./protocol.ts";
import { reposOn } from "./repos.ts";
import { noAgents, sessionsOnHost } from "./sessions.ts";
import { STOPPING, stopOn } from "./stop.ts";
import { terminalsOnHost } from "./terminals.ts";
import { streamPair } from "./test-stream.ts";

const IDLE: HostBusy = { turns: 0, terminals: 0, clones: 0, checks: 0 };
const THREAD = ThreadId.make("thread-1");
/** The tests' remote is a bare repository on disk. */
const FILE = "file";
const live = Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)));

/** A repository with uncommitted work and a bare `origin` beside it, removed with the scope. */
const worktree = Effect.gen(function* () {
  const dir = tempDir();
  yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(dir)));
  const repo = makeRepo(dir);
  const origin = join(dir, "origin.git");
  run(dir, "init", "--bare", "--quiet", origin);
  run(repo, "remote", "add", "origin", origin);
  write(join(repo, "tracked.txt"), "work in progress\n");
  write(join(repo, "new.txt"), "untracked\n");
  return { repo, origin };
});

/**
 * A stop on another disk, whose clones of the tests' remote are made under `disk`, or at `at`: the
 * path the machine's clone had on the disk that was lost.
 */
const replaced = (origin: string, at?: string) =>
  Effect.gen(function* () {
    const disk = tempDir();
    yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(disk)));
    const clone = at ?? join(disk, "clones", "widgets");
    const asked: Array<string> = [];
    const stop = stopOn({
      proc: yield* Proc,
      busy: Effect.succeed(IDLE),
      admission: makeAdmission(),
      protocols: FILE,
      ensure: (url) =>
        Effect.sync(() => {
          asked.push(url);
          if (!existsSync(clone)) {
            mkdirSync(join(clone, ".."), { recursive: true });
            run(disk, "clone", "--quiet", "--branch", "main", origin, clone);
          }
          return { path: realpathSync(clone) };
        }),
    });
    return { disk, clone, asked, stop };
  });
/**
 * Keeps `repo`'s work as the thread's folder Gram names `as`, as a machine whose gate finds that
 * folder at `repo` does: each folder's work is kept under its own ref, and put back at `as`.
 */
const keepAs = (repo: string, as: string) =>
  Effect.gen(function* () {
    return yield* stopOn({
      proc: yield* Proc,
      busy: Effect.succeed(IDLE),
      admission: makeAdmission(),
      protocols: FILE,
      admit: (cwd) => Effect.succeed({ path: cwd === as ? repo : cwd }),
    }).prepare({ checkouts: [{ threadId: THREAD, cwd: as }] });
  });

describe.skipIf(!hasGit)("a host readied to stop", () => {
  it.live("keeps each folder's work in progress on the remote and says it is idle", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      const head = run(repo, "rev-parse", "HEAD").trim();
      const stop = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
      });
      const prepared = yield* stop.prepare({
        // Named twice: kept once.
        checkouts: [
          { threadId: THREAD, cwd: repo },
          { threadId: THREAD, cwd: repo },
        ],
      });
      expect(prepared).toMatchObject({ idle: true, busy: IDLE });
      expect(prepared.kept).toEqual([
        {
          threadId: THREAD,
          cwd: repo,
          ref: wipRef(THREAD, repo),
          commit: expect.stringMatching(/^[0-9a-f]{40}$/),
          branch: "main",
          pushed: true,
          saved: expect.objectContaining({ uncommitted: true }),
        },
      ]);
      expect(run(origin, "show", `${wipRef(THREAD, repo)}:tracked.txt`)).toBe("work in progress\n");
      expect(run(origin, "show", `${wipRef(THREAD, repo)}:new.txt`)).toBe("untracked\n");
      // The branch and the files are as they were.
      expect(run(repo, "rev-parse", "HEAD").trim()).toBe(head);
      expect(run(repo, "status", "--porcelain")).toContain("tracked.txt");
      expect(stop.stopping()).toBe(true);
      yield* stop.cancel;
      expect(stop.stopping()).toBe(false);
    }).pipe(Effect.scoped, live),
  );

  it.live("keeps work while a turn runs, holding nothing, for a machine that is then lost", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "main");
      run(repo, "checkout", "--quiet", "-b", "gram/worker");
      const stop = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed({ ...IDLE, turns: 1 }),
        admission: makeAdmission(),
        protocols: FILE,
      });
      const kept = yield* stop.keep({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      expect(kept).toMatchObject([
        { threadId: THREAD, cwd: repo, pushed: true, branch: "gram/worker" },
      ]);
      // It says what the save holds against the branch's base, to show while the machine is away.
      expect(kept[0]!.saved).toMatchObject({ base: "origin/main", uncommitted: true });
      expect(kept[0]!.saved!.files.map((file) => [file.path, file.status]).toSorted()).toEqual([
        ["new.txt", "added"],
        ["tracked.txt", "modified"],
      ]);
      // Nothing held: the machine takes work as before.
      expect(stop.stopping()).toBe(false);
      // The machine is lost; one on another disk gets the folder back as kept, where it was.
      removeDir(repo);
      const { stop: next } = yield* replaced(origin);
      const cwd = repo;
      expect(
        yield* next.restore!({ threadId: THREAD, cwd, url: origin, branch: "gram/worker" }),
      ).toMatchObject({ restored: true, uncommitted: true, source: "ref" });
      expect(readFileSync(join(cwd, "tracked.txt"), "utf8")).toBe("work in progress\n");
      expect(readFileSync(join(cwd, "new.txt"), "utf8")).toBe("untracked\n");
      // Readied to stop, a keep leaves it to the stop.
      yield* stop.prepare({ checkouts: [], force: true });
      expect(yield* stop.keep({ checkouts: [{ threadId: THREAD, cwd: repo }] })).toEqual([
        {
          threadId: THREAD,
          cwd: repo,
          pushed: false,
          note: "The machine is readied to stop, and the stop keeps its work.",
        },
      ]);
    }).pipe(Effect.scoped, live),
  );

  it.live("changes nothing while something runs, unless the stop is forced", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      const busy: HostBusy = { ...IDLE, turns: 1 };
      const stop = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(busy),
        admission: makeAdmission(),
        protocols: FILE,
      });
      const checkouts = [{ threadId: THREAD, cwd: repo }];
      expect(yield* stop.prepare({ checkouts })).toEqual({ idle: false, busy, kept: [] });
      expect(stop.stopping()).toBe(false);
      expect(run(repo, "for-each-ref", "refs/gram/")).toBe("");

      // A machine about to be taken away: kept anyway, and still not idle.
      const forced = yield* stop.prepare({ checkouts, force: true });
      expect(forced).toMatchObject({ idle: false, kept: [{ pushed: true }] });
      expect(run(origin, "show", `${wipRef(THREAD, repo)}:new.txt`)).toBe("untracked\n");
      expect(stop.stopping()).toBe(true);
    }).pipe(Effect.scoped, live),
  );

  it.live("isn't idle with work let in and unanswered, or under an update", () =>
    Effect.gen(function* () {
      const admission = makeAdmission();
      const stop = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission,
        protocols: FILE,
      });
      admission.close();
      expect(yield* stop.prepare({ checkouts: [] })).toMatchObject({
        idle: false,
        note: "It is updating Gram.",
      });
      admission.open();
      const held = yield* Effect.forkScoped(admission.admit(Effect.never, () => "refused"));
      yield* Effect.yieldNow;
      expect(yield* stop.prepare({ checkouts: [] })).toMatchObject({
        idle: false,
        note: "It is starting work.",
      });
      yield* Fiber.interrupt(held);
      expect(yield* stop.prepare({ checkouts: [] })).toMatchObject({ idle: true });
    }).pipe(Effect.scoped, live),
  );

  it.live("says why a folder wasn't kept, and keeps the others", () =>
    Effect.gen(function* () {
      const { repo } = yield* worktree;
      const plain = mkdtempSync(join(tmpdir(), "gram-stop-plain-"));
      yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(plain)));
      const stop = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
        admit: (cwd) =>
          cwd === "/refused"
            ? Effect.fail({ message: "Not this folder." })
            : Effect.succeed({ path: cwd }),
      });
      const prepared = yield* stop.prepare({
        checkouts: [
          { threadId: THREAD, cwd: "/refused" },
          { threadId: ThreadId.make("thread-2"), cwd: plain },
          { threadId: ThreadId.make("thread-3"), cwd: repo },
        ],
        remote: "nowhere",
      });
      expect(prepared.idle).toBe(true);
      expect(prepared.kept[0]).toEqual({
        threadId: THREAD,
        cwd: "/refused",
        pushed: false,
        note: "Not this folder.",
      });
      expect(prepared.kept[1]).toMatchObject({ pushed: false });
      expect(prepared.kept[1]?.note).toContain("not a git repository");
      // Committed here though the remote couldn't be reached.
      expect(prepared.kept[2]).toMatchObject({ ref: wipRef("thread-3", repo), pushed: false });
      expect(prepared.kept[2]?.note).toBeTruthy();
      expect(
        (yield* Effect.flip(stop.prepare({ checkouts: [], remote: "--upload-pack=x" }))).message,
      ).toBe("That isn't a remote to push to.");
    }).pipe(Effect.scoped, live),
  );

  it.live(
    "keeps nothing of a repository rooted above the folder let through, or holding home",
    () =>
      Effect.gen(function* () {
        const { repo, origin } = yield* worktree;
        mkdirSync(join(repo, "inner"));
        const proc = yield* Proc;
        // A gate that lets everything through: what it never looked at is still not committed.
        const gated = (home: string) =>
          stopOn({
            proc,
            busy: Effect.succeed(IDLE),
            admission: makeAdmission(),
            protocols: FILE,
            home,
            admit: (cwd) => Effect.succeed({ path: cwd }),
          });
        const inner = yield* gated("/nonexistent/home").prepare({
          checkouts: [{ threadId: THREAD, cwd: join(repo, "inner") }],
        });
        expect(inner.kept[0]).toMatchObject({ pushed: false });
        expect(inner.kept[0]?.note).toContain("is inside a repository rooted at");
        const home = yield* gated(join(repo, "inner")).prepare({
          checkouts: [{ threadId: THREAD, cwd: repo }],
        });
        expect(home.kept[0]).toMatchObject({ pushed: false });
        expect(home.kept[0]?.note).toContain("holds this machine's home folder");
        expect(run(repo, "for-each-ref", "refs/gram/")).toBe("");
        expect(run(origin, "for-each-ref")).toBe("");
      }).pipe(Effect.scoped, live),
  );

  it.live("runs git where the gate says the folder is", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      const stop = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
        admit: (cwd) => Effect.succeed({ path: cwd === "~/work" ? repo : cwd }),
      });
      const prepared = yield* stop.prepare({ checkouts: [{ threadId: THREAD, cwd: "~/work" }] });
      expect(prepared.kept[0]).toMatchObject({ cwd: "~/work", pushed: true });
      expect(run(origin, "show", `${wipRef(THREAD, "~/work")}:new.txt`)).toBe("untracked\n");
    }).pipe(Effect.scoped, live),
  );

  it.live("keeps and puts back every checkout of one repository, each from its own ref", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      // The machine's clone and a linked worktree of it, both folders of one thread, each with
      // uncommitted work of its own.
      const second = join(repo, "..", "second");
      run(repo, "worktree", "add", "--quiet", "-b", "gram/second", second);
      write(join(second, "tracked.txt"), "the second folder's work\n");
      write(join(second, "only-second.txt"), "untracked here\n");
      const stop = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed({ ...IDLE, turns: 1 }),
        admission: makeAdmission(),
        protocols: FILE,
      });
      const checkouts = [
        { threadId: THREAD, cwd: repo },
        { threadId: THREAD, cwd: second },
      ];
      const kept = yield* stop.keep({ checkouts });
      // Before, the second was "one is kept per repository", and its work was on this disk only.
      expect(kept).toMatchObject([
        { cwd: repo, ref: wipRef(THREAD, repo), pushed: true, branch: "main" },
        { cwd: second, ref: wipRef(THREAD, second), pushed: true, branch: "gram/second" },
      ]);
      expect(wipRef(THREAD, repo)).not.toBe(wipRef(THREAD, second));
      expect(run(origin, "show", `${wipRef(THREAD, repo)}:tracked.txt`)).toBe("work in progress\n");
      expect(run(origin, "show", `${wipRef(THREAD, second)}:tracked.txt`)).toBe(
        "the second folder's work\n",
      );
      // Each folder's next keep is held to its own lease: neither replaces the other's.
      write(join(repo, "later.txt"), "more\n");
      write(join(second, "later.txt"), "more here\n");
      const again = yield* stop.keep({ checkouts });
      expect(again).toMatchObject([{ pushed: true }, { pushed: true }]);
      expect(run(origin, "show", `${wipRef(THREAD, repo)}:later.txt`)).toBe("more\n");
      expect(run(origin, "show", `${wipRef(THREAD, second)}:later.txt`)).toBe("more here\n");

      // The machine is lost with its disk. One on another disk puts each folder back where it
      // was, the worktree first, from its own ref and held to its own commit.
      removeDir(second);
      removeDir(repo);
      const { stop: next } = yield* replaced(origin, repo);
      const back = (cwd: string, branch: string) =>
        next.restore!({
          threadId: THREAD,
          cwd,
          url: URL,
          branch,
          commit: again.find((each) => each.cwd === cwd)?.commit,
        });
      expect(yield* back(second, "gram/second")).toMatchObject({ restored: true, source: "ref" });
      expect(yield* back(repo, "main")).toMatchObject({ restored: true, source: "ref" });
      expect(readFileSync(join(second, "tracked.txt"), "utf8")).toBe("the second folder's work\n");
      expect(readFileSync(join(second, "only-second.txt"), "utf8")).toBe("untracked here\n");
      expect(readFileSync(join(second, "later.txt"), "utf8")).toBe("more here\n");
      expect(readFileSync(join(repo, "tracked.txt"), "utf8")).toBe("work in progress\n");
      expect(readFileSync(join(repo, "later.txt"), "utf8")).toBe("more\n");
      expect(existsSync(join(repo, "only-second.txt"))).toBe(false);
      // And each folder's next keep is pushed, held to what it was put back from.
      write(join(second, "after.txt"), "after\n");
      expect(yield* next.keep({ checkouts })).toMatchObject([{ pushed: true }, { pushed: true }]);
      expect(run(origin, "show", `${wipRef(THREAD, second)}:after.txt`)).toBe("after\n");
    }).pipe(Effect.scoped, live),
  );

  it.live("says the stop was taken back when a cancel came while it kept the folders", () =>
    Effect.gen(function* () {
      const { repo } = yield* worktree;
      let stop: ReturnType<typeof stopOn> | undefined;
      stop = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
        // The cancel lands as the folder is looked at.
        admit: (cwd) => Effect.as(stop!.cancel, { path: cwd }),
      });
      const prepared = yield* stop.prepare({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      expect(prepared).toMatchObject({ idle: false, note: "The stop was taken back meanwhile." });
      expect(stop.stopping()).toBe(false);
    }).pipe(Effect.scoped, live),
  );

  it.live("holds from its answer, and doesn't put back a hold a cancel took away", () =>
    Effect.gen(function* () {
      let now = 1_000;
      let busy: HostBusy = IDLE;
      let onLook = Effect.void;
      const stop = stopOn({
        proc: yield* Proc,
        busy: Effect.suspend(() => Effect.as(onLook, busy)),
        admission: makeAdmission(),
        now: () => now,
        holdMs: 500,
      });
      // The look takes a while: the hold is counted from the answer.
      onLook = Effect.sync(() => void (now = 1_400));
      yield* stop.prepare({ checkouts: [] });
      now = 1_800;
      expect(stop.stopping()).toBe(true);
      // A hold that ran out before the answer: not idle, since work may have been let in.
      onLook = Effect.void;
      const slow = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        now: () => (now += 600),
        holdMs: 500,
      });
      expect(yield* slow.prepare({ checkouts: [] })).toMatchObject({
        idle: false,
        note: "Keeping its work took too long; ask again.",
      });
      // Held, then asked again while busy, with a cancel during the look: not held after it.
      busy = { ...IDLE, turns: 1 };
      onLook = stop.cancel;
      expect(yield* stop.prepare({ checkouts: [] })).toMatchObject({ idle: false });
      expect(stop.stopping()).toBe(false);
    }).pipe(Effect.scoped, live),
  );

  it.live("keeps its folders as work an update waits for", () =>
    Effect.gen(function* () {
      const { repo } = yield* worktree;
      const admission = makeAdmission();
      let during = -1;
      const stop = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission,
        protocols: FILE,
        admit: (cwd) => Effect.sync(() => ((during = admission.inflight()), { path: cwd })),
      });
      yield* stop.prepare({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      expect(during).toBe(1);
      expect(admission.inflight()).toBe(0);
    }).pipe(Effect.scoped, live),
  );

  it.live("takes work again once the hold has passed without a stop", () =>
    Effect.gen(function* () {
      let now = 1_000;
      const stop = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
        now: () => now,
        holdMs: 500,
      });
      yield* stop.prepare({ checkouts: [] });
      now = 1_499;
      expect(stop.stopping()).toBe(true);
      now = 1_500;
      expect(stop.stopping()).toBe(false);
    }).pipe(Effect.scoped, live),
  );

  it.live("deletes the ref once the remote's branch holds everything, and says so", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      const stop = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
      });
      const first = yield* stop.prepare({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      expect(first.kept[0]).toMatchObject({ ref: wipRef(THREAD, repo), pushed: true });
      expect(first.kept[0]).not.toHaveProperty("caughtUp");
      yield* stop.cancel;
      // Committed, and the remote's branch still behind: the ref carries the commit.
      run(repo, "add", "-A");
      run(repo, "commit", "--quiet", "-m", "done");
      const head = run(repo, "rev-parse", "HEAD").trim();
      const ahead = yield* stop.prepare({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      expect(ahead.kept[0]).toMatchObject({
        ref: wipRef(THREAD, repo),
        commit: head,
        pushed: true,
      });
      expect(run(origin, "rev-parse", wipRef(THREAD, repo)).trim()).toBe(head);
      yield* stop.cancel;
      // Pushed: nothing more to keep, and what was kept before is out of date.
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      const caught = yield* stop.prepare({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      expect(caught.kept).toEqual([
        {
          threadId: THREAD,
          cwd: repo,
          commit: head,
          branch: "main",
          pushed: true,
          caughtUp: true,
          saved: { base: "origin/main", files: [], uncommitted: false },
        },
      ]);
      expect(run(origin, "for-each-ref", "--format=%(refname)").trim()).toBe("refs/heads/main");
    }).pipe(Effect.scoped, live),
  );

  it.live("keeps each clone of a thread under its own ref, and leaves one written elsewhere", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "add", "-A");
      run(repo, "commit", "--quiet", "-m", "pushed");
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      // A second clone of the same remote, a folder of the same thread, with nothing of its own.
      const other = join(repo, "..", "other");
      run(join(repo, ".."), "clone", "--quiet", "--branch", "main", origin, other);
      write(join(repo, "tracked.txt"), "uncommitted work\n");
      const stop = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
      });
      for (const order of [
        [repo, other],
        [other, repo],
      ]) {
        const prepared = yield* stop.prepare({
          checkouts: order.map((cwd) => ({ threadId: THREAD, cwd })),
        });
        yield* stop.cancel;
        const dirty = prepared.kept.find((kept) => kept.cwd === repo);
        const clean = prepared.kept.find((kept) => kept.cwd === other);
        expect(dirty).toMatchObject({ ref: wipRef(THREAD, repo), pushed: true });
        expect(clean).toMatchObject({ pushed: true, caughtUp: true });
        expect(clean).not.toHaveProperty("ref");
        expect(run(origin, "rev-parse", wipRef(THREAD, repo)).trim()).toBe(dirty?.commit);
        expect(run(origin, "show", `${wipRef(THREAD, repo)}:tracked.txt`)).toBe(
          "uncommitted work\n",
        );
      }

      // Both with work of their own: each is kept, neither in place of the other. Before, the
      // second was "one is kept per thread", and its work was on this disk only.
      write(join(other, "tracked.txt"), "other work\n");
      const both = yield* stop.prepare({
        checkouts: [
          { threadId: THREAD, cwd: repo },
          { threadId: THREAD, cwd: other },
        ],
      });
      yield* stop.cancel;
      expect(both.kept).toMatchObject([{ pushed: true }, { pushed: true }]);
      expect(run(origin, "show", `${wipRef(THREAD, repo)}:tracked.txt`)).toBe("uncommitted work\n");
      expect(run(origin, "show", `${wipRef(THREAD, other)}:tracked.txt`)).toBe("other work\n");

      // The folder's ref at the remote rewritten elsewhere since: a caught-up folder leaves it.
      run(other, "checkout", "--quiet", "--", "tracked.txt");
      run(repo, "commit", "--quiet", "--allow-empty", "-m", "elsewhere");
      const elsewhere = run(repo, "rev-parse", "HEAD").trim();
      run(repo, "push", "--quiet", "--force", "origin", `HEAD:${wipRef(THREAD, other)}`);
      const caught = yield* stop.prepare({ checkouts: [{ threadId: THREAD, cwd: other }] });
      expect(caught.kept[0]).toMatchObject({ pushed: true, caughtUp: true });
      expect(caught.kept[0]?.note).toContain("holds other work of the thread");
      expect(run(origin, "rev-parse", wipRef(THREAD, other)).trim()).toBe(elsewhere);
    }).pipe(Effect.scoped, live),
  );

  const URL = "https://git.example.test/acme/widgets.git";

  it.live("makes a caught-up thread's folder again from the remote's branch", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      run(repo, "checkout", "--quiet", "-b", "gram/worker");
      run(repo, "add", "-A");
      run(repo, "commit", "--quiet", "-m", "all of it");
      run(repo, "push", "--quiet", "origin", "gram/worker");
      const head = run(repo, "rev-parse", "HEAD").trim();
      const proc = yield* Proc;
      const old = stopOn({
        proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
      });
      const prepared = yield* old.prepare({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      expect(prepared.kept).toEqual([
        {
          threadId: THREAD,
          cwd: repo,
          commit: head,
          branch: "gram/worker",
          pushed: true,
          caughtUp: true,
          saved: expect.objectContaining({ uncommitted: false }),
        },
      ]);
      expect(run(origin, "for-each-ref", "--format=%(refname)", "refs/gram").trim()).toBe("");

      const { disk, stop } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "worker");
      expect(
        yield* stop.restore!({
          threadId: THREAD,
          cwd,
          url: URL,
          branch: "gram/worker",
          commit: head,
          caughtUp: true,
        }),
      ).toEqual({ restored: true, commit: head, uncommitted: false, source: "branch" });
      expect(run(cwd, "symbolic-ref", "--short", "HEAD").trim()).toBe("gram/worker");
      expect(run(cwd, "rev-parse", "HEAD").trim()).toBe(head);
      expect(readFileSync(join(cwd, "new.txt"), "utf8")).toBe("untracked\n");
      expect(run(cwd, "status", "--porcelain")).toBe("");

      // Asked with nothing recorded of the stop: no ref at the remote, so the branch it is.
      const plain = join(disk, "worktrees", "plain");
      run(cwd, "checkout", "--quiet", "--detach");
      expect(
        yield* stop.restore!({ threadId: THREAD, cwd: plain, url: URL, branch: "gram/worker" }),
      ).toMatchObject({ restored: true, commit: head, source: "branch" });
      // A ref another folder of the thread wrote is not this folder's: still the branch.
      run(repo, "push", "--quiet", "origin", `main:${wipRef(THREAD)}`);
      run(plain, "checkout", "--quiet", "--detach");
      const beside = join(disk, "worktrees", "beside");
      expect(
        yield* stop.restore!({
          threadId: THREAD,
          cwd: beside,
          url: URL,
          branch: "gram/worker",
          commit: head,
          caughtUp: true,
        }),
      ).toMatchObject({ restored: true, commit: head, source: "branch" });
      // No branch named and no ref of it: nothing to make it from.
      expect(
        yield* stop.restore!({
          threadId: ThreadId.make("thread-none"),
          cwd: join(disk, "worktrees", "none"),
          url: URL,
          branch: "gram/none",
        }),
      ).toEqual({ restored: false, note: "Nothing was kept of it at the remote." });
    }).pipe(Effect.scoped, live),
  );

  it.live("puts nothing back from a ref that isn't the commit the stop kept", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      const old = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
      });
      const prepared = yield* old.prepare({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      const commit = prepared.kept[0]?.commit;
      // Somebody who can push to the remote rewrites the thread's ref.
      write(join(repo, "planted.sh"), "#!/bin/sh\n");
      run(repo, "add", "-A");
      run(repo, "commit", "--quiet", "-m", "forged");
      run(repo, "push", "--quiet", "--force", "origin", `HEAD:${wipRef(THREAD)}`);

      const { disk, clone, stop } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "worker");
      const refusal = yield* stop.restore!({ threadId: THREAD, cwd, url: URL, commit }).pipe(
        Effect.flip,
      );
      expect(refusal.message).toContain("isn't the commit the stop kept");
      expect(existsSync(cwd)).toBe(false);
      expect(run(clone, "for-each-ref", "--format=%(refname)", "refs/gram").trim()).toBe("");
      expect(
        (yield* stop.restore!({ threadId: THREAD, cwd, url: URL, commit: "HEAD" }).pipe(
          Effect.flip,
        )).message,
      ).toContain("isn't a commit");
    }).pipe(Effect.scoped, live),
  );

  it.live("puts nothing back from a branch without the kept work, unless a person says to", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      const base = run(repo, "rev-parse", "HEAD").trim();
      const old = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
      });
      const prepared = yield* old.prepare({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      const commit = prepared.kept[0]?.commit;
      expect(commit).toMatch(/^[0-9a-f]{40}$/);
      // The ref the stop wrote is deleted from the remote; the branch is still at the base.
      run(origin, "update-ref", "-d", wipRef(THREAD));

      const { disk, stop } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "worker");
      const asked = { threadId: THREAD, cwd, url: URL, branch: "main", commit };
      // Before, the branch was put back in its place and said restored: the work gone unseen.
      const refused = yield* stop.restore!(asked);
      expect(refused.restored).toBe(false);
      expect(refused.note).toContain(wipRef(THREAD));
      expect(refused.note).toContain("fromBranch");
      expect(existsSync(cwd)).toBe(false);
      // A person takes the branch without it.
      const taken = yield* stop.restore!({ ...asked, fromBranch: true });
      expect(taken).toMatchObject({ restored: true, commit: base, source: "branch" });
      expect(taken.note).toContain("without the work");
      expect(run(cwd, "rev-parse", "HEAD").trim()).toBe(base);

      // A caught-up folder whose branch was pushed over since: the kept tip isn't in it either.
      const other = ThreadId.make("thread-2");
      const overCwd = join(disk, "worktrees", "over");
      const over = yield* stop.restore!({
        threadId: other,
        cwd: overCwd,
        url: URL,
        branch: "main",
        commit: "0".repeat(40),
        caughtUp: true,
      });
      expect(over.restored).toBe(false);
      expect(existsSync(overCwd)).toBe(false);
    }).pipe(Effect.scoped, live),
  );

  it.live("takes a caught-up folder's exact ref once its branch was pushed over", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      run(repo, "checkout", "--quiet", "-b", "gram/worker");
      run(repo, "add", "-A");
      run(repo, "commit", "--quiet", "-m", "all of it");
      run(repo, "push", "--quiet", "origin", "gram/worker");
      const kept = run(repo, "rev-parse", "HEAD").trim();
      // The branch is pushed over with another history; the kept commit is pushed back as the
      // thread's ref, exactly as the stop found it.
      run(repo, "checkout", "--quiet", "--orphan", "other");
      write(join(repo, "other.txt"), "other\n");
      run(repo, "add", "-A");
      run(repo, "commit", "--quiet", "-m", "pushed over");
      run(repo, "push", "--quiet", "--force", "origin", "HEAD:refs/heads/gram/worker");
      run(repo, "push", "--quiet", "origin", `${kept}:${wipRef(THREAD)}`);

      const { disk, stop } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "worker");
      // Before, refused as gone though the ref the refusal asks for was there.
      const restored = yield* stop.restore!({
        threadId: THREAD,
        cwd,
        url: URL,
        branch: "gram/worker",
        commit: kept,
        caughtUp: true,
      });
      expect(restored).toMatchObject({ restored: true, commit: kept, source: "ref" });
      expect(readFileSync(join(cwd, "new.txt"), "utf8")).toBe("untracked\n");
    }).pipe(Effect.scoped, live),
  );

  it.live("keeps a branch that is on the disk ahead of what was kept, and says so", () =>
    Effect.gen(function* () {
      const { repo } = yield* worktree;
      run(repo, "add", "-A");
      run(repo, "commit", "--quiet", "-m", "base");
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      // The machine's clone, a worker's worktree of it, and a stop with one commit unpushed.
      const cwd = join(repo, "..", "worker");
      run(repo, "worktree", "add", "--quiet", "-b", "gram/worker", cwd);
      write(join(cwd, "a.txt"), "one\n");
      run(cwd, "add", "-A");
      run(cwd, "commit", "--quiet", "-m", "first");
      const stop = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
        ensure: () => Effect.succeed({ path: realpathSync(repo) }),
      });
      const prepared = yield* stop.prepare({ checkouts: [{ threadId: THREAD, cwd }] });
      yield* stop.cancel;
      // Resumed on the same disk: another commit, never pushed. Then the folder alone is lost.
      write(join(cwd, "a.txt"), "two\n");
      run(cwd, "commit", "--quiet", "-am", "second");
      const second = run(cwd, "rev-parse", "HEAD").trim();
      rmSync(cwd, { recursive: true, force: true });

      const restored = yield* stop.restore!({
        threadId: THREAD,
        cwd,
        url: URL,
        branch: "gram/worker",
        commit: prepared.kept[0]?.commit,
      });
      expect(restored).toMatchObject({ restored: true, source: "ref" });
      expect(restored.note).toContain("is as it was");
      expect(run(repo, "rev-parse", "gram/worker").trim()).toBe(second);
      expect(run(cwd, "rev-parse", "HEAD").trim()).toBe(second);
      expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("two\n");
    }).pipe(Effect.scoped, live),
  );

  it.live("asks the machine's gate before anything is written in the folder", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      const proc = yield* Proc;
      const { disk, clone, stop: plain } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "deep", "worker");
      yield* keepAs(repo, cwd);
      yield* plain.restore!({
        threadId: ThreadId.make("thread-none"),
        cwd: join(disk, "none"),
        url: URL,
      });
      /** What was in the folder each time the gate was asked about it. */
      const seen: Array<ReadonlyArray<string>> = [];
      const gated = stopOn({
        proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
        ensure: () => Effect.sync(() => ({ path: realpathSync(clone) })),
        admit: (path) =>
          Effect.suspend(() => {
            seen.push(readdirSync(path));
            return Effect.fail({ message: "That folder isn't one a session may open." });
          }),
      });
      const refusedAt = yield* gated.restore!({ threadId: THREAD, cwd, url: URL }).pipe(
        Effect.flip,
      );
      expect(refusedAt.message).toContain("isn't one a session may open");
      // Asked once, of a folder with nothing in it, and nothing made for it is left.
      expect(seen).toEqual([[]]);
      expect(existsSync(join(disk, "worktrees"))).toBe(false);
      expect(run(clone, "worktree", "list").trim().split("\n")).toHaveLength(1);
    }).pipe(Effect.scoped, live),
  );

  it.live("makes a thread's folder again on another disk: its commits and uncommitted files", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      // A branch the remote never had, with a commit and work on top.
      run(repo, "checkout", "--quiet", "-b", "gram/worker");
      write(join(repo, "committed.txt"), "never pushed\n");
      run(repo, "add", "committed.txt");
      run(repo, "commit", "--quiet", "-m", "local only");
      const head = run(repo, "rev-parse", "HEAD").trim();
      const old = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
      });
      const prepared = yield* old.prepare({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      expect(prepared.kept[0]).toMatchObject({ pushed: true });

      // The disk is lost with the folder: it is put back where it was, from its own ref.
      removeDir(repo);
      const { disk, clone, asked, stop } = yield* replaced(origin);
      const cwd = repo;
      const restored = yield* stop.restore!({
        threadId: THREAD,
        cwd,
        url: URL,
        branch: "gram/worker",
      });
      expect(restored).toEqual({
        restored: true,
        commit: prepared.kept[0]?.commit,
        uncommitted: true,
        source: "ref",
      });
      expect(prepared.kept[0]).toMatchObject({ branch: "gram/worker" });
      expect(asked).toEqual([URL]);
      expect(run(cwd, "symbolic-ref", "--short", "HEAD").trim()).toBe("gram/worker");
      expect(run(cwd, "rev-parse", "HEAD").trim()).toBe(head);
      expect(run(cwd, "show", "HEAD:committed.txt")).toBe("never pushed\n");
      expect(readFileSync(join(cwd, "tracked.txt"), "utf8")).toBe("work in progress\n");
      expect(readFileSync(join(cwd, "new.txt"), "utf8")).toBe("untracked\n");
      const status = run(cwd, "status", "--porcelain");
      expect(status).toContain(" M tracked.txt");
      expect(status).toContain("?? new.txt");
      // It is a worktree of the machine's clone, whose own checkout is untouched.
      expect(run(clone, "worktree", "list")).toContain(cwd);
      expect(run(clone, "status", "--porcelain")).toBe("");

      // A folder that is there is never written over, and a thread nothing was kept of is said.
      expect(
        yield* stop.restore!({ threadId: THREAD, cwd, url: URL, branch: "gram/worker" }),
      ).toEqual({ restored: false, there: true, note: "Its folder is there already." });
      expect(
        yield* stop.restore!({
          threadId: ThreadId.make("thread-none"),
          cwd: join(disk, "worktrees", "none"),
          url: URL,
        }),
      ).toEqual({ restored: false, note: "Nothing was kept of it at the remote." });
      expect(existsSync(join(disk, "worktrees", "none"))).toBe(false);
      const bad = yield* stop.restore!({ threadId: THREAD, cwd: "relative/path", url: URL }).pipe(
        Effect.flip,
      );
      expect(bad.message).toContain("isn't a folder to restore");

      // The thread is gone for good: its kept work goes, from the folder that has it.
      expect(yield* stop.drop({ threadId: THREAD, cwd })).toEqual({ dropped: true });
      expect(run(origin, "for-each-ref", "--format=%(refname)", "refs/gram").trim()).toBe("");
      expect(yield* stop.drop({ threadId: THREAD, cwd })).toEqual({ dropped: false });
    }).pipe(Effect.scoped, live),
  );

  it.live("puts a folder back from the thread's one ref a host kept before each had its own", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      run(repo, "checkout", "--quiet", "-b", "gram/worker");
      // As a host built before folders had refs of their own kept it: the thread's one ref.
      const snapshot = yield* snapshotWip(repo, THREAD);
      expect(snapshot.ref).toBe(wipRef(THREAD));
      yield* pushWip(repo, snapshot, "origin", FILE);
      removeDir(repo);
      const { stop } = yield* replaced(origin);
      const asked = { threadId: THREAD, cwd: repo, url: URL, branch: "gram/worker" };
      // Not read with nothing to hold it to: it may be another folder's work of the thread.
      expect(yield* stop.restore!(asked)).toEqual({
        restored: false,
        note: "Nothing was kept of it at the remote.",
      });
      // Held to the commit the stop said it kept of this folder: put back.
      expect(yield* stop.restore!({ ...asked, commit: snapshot.commit })).toMatchObject({
        restored: true,
        commit: snapshot.commit,
        uncommitted: true,
        source: "ref",
      });
      expect(readFileSync(join(repo, "tracked.txt"), "utf8")).toBe("work in progress\n");
      expect(readFileSync(join(repo, "new.txt"), "utf8")).toBe("untracked\n");
      // Its next keep goes under the folder's own ref, and the old one goes with the thread.
      write(join(repo, "later.txt"), "more\n");
      const kept = yield* stop.keep({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      expect(kept).toMatchObject([{ ref: wipRef(THREAD, repo), pushed: true }]);
      expect(yield* stop.drop({ threadId: THREAD, cwd: repo })).toEqual({ dropped: true });
      expect(run(origin, "for-each-ref", "--format=%(refname)", "refs/gram").trim()).toBe("");
    }).pipe(Effect.scoped, live),
  );

  it.live(
    "checks a folder a resume before didn't finish putting back, never taking it as back",
    () =>
      Effect.gen(function* () {
        const { repo, origin } = yield* worktree;
        run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
        run(repo, "checkout", "--quiet", "-b", "gram/worker");
        write(join(repo, "committed.txt"), "never pushed\n");
        run(repo, "add", "committed.txt");
        run(repo, "commit", "--quiet", "-m", "local only");
        const head = run(repo, "rev-parse", "HEAD").trim();
        const { disk, clone, stop } = yield* replaced(origin);
        const cwd = join(disk, "worktrees", "worker");
        const empty = join(disk, "worktrees", "empty");
        const prepared = yield* keepAs(repo, cwd);
        const emptyKept = yield* keepAs(repo, empty);
        yield* stop.restore!({ threadId: ThreadId.make("thread-none"), cwd: clone, url: URL });
        // The host stopped part way: the worktree made at the branch's base, its work never in it.
        mkdirSync(join(disk, "worktrees"), { recursive: true });
        run(clone, "worktree", "add", "--quiet", "-b", "gram/worker", cwd, "origin/main");
        const asked = {
          threadId: THREAD,
          cwd,
          url: URL,
          branch: "gram/worker",
          commit: prepared.kept[0]?.commit,
        };
        // Before: there, and taken as back without its work.
        expect(yield* stop.restore!(asked)).toMatchObject({ restored: false, there: true });
        const checked = yield* stop.restore!({ ...asked, pending: true });
        expect(checked).toMatchObject({ restored: true, source: "ref" });
        expect(run(cwd, "rev-parse", "HEAD").trim()).toBe(head);
        expect(readFileSync(join(cwd, "tracked.txt"), "utf8")).toBe("work in progress\n");
        // An empty folder it left is made again; one that is somebody else's is refused.
        mkdirSync(empty);
        expect(
          yield* stop.restore!({
            ...asked,
            cwd: empty,
            branch: "gram/empty",
            commit: emptyKept.kept[0]?.commit,
            pending: true,
          }),
        ).toMatchObject({ restored: true });
        const other = join(disk, "worktrees", "other");
        mkdirSync(other);
        write(join(other, "notes.txt"), "mine\n");
        const refused = yield* stop.restore!({
          ...asked,
          cwd: other,
          branch: "gram/other",
          pending: true,
        }).pipe(Effect.flip);
        expect(refused.message).toContain("isn't a worktree of its repository");
        expect(readFileSync(join(other, "notes.txt"), "utf8")).toBe("mine\n");
      }).pipe(Effect.scoped, live),
  );

  it.live("puts work back in the machine's clone itself, for a thread that worked there", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      const old = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
      });
      yield* old.prepare({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      // The machine's clone was the thread's folder, and its disk is lost.
      removeDir(repo);
      const { clone, stop } = yield* replaced(origin, repo);
      // Its folder is the clone, which isn't there until the host clones again.
      const restored = yield* stop.restore!({
        threadId: THREAD,
        cwd: clone,
        url: URL,
        branch: "main",
      });
      expect(restored).toMatchObject({ restored: true, uncommitted: true });
      expect(readFileSync(join(clone, "new.txt"), "utf8")).toBe("untracked\n");
      expect(run(clone, "status", "--porcelain")).toContain(" M tracked.txt");
      // Asked again over exactly the work now there, as after an answer that was lost: done, not
      // refused. Before, the work it had just put back was taken for changes of its own.
      const asked = { threadId: THREAD, cwd: clone, url: URL, branch: "main" };
      expect(yield* stop.restore!(asked)).toMatchObject({ restored: true });
      expect(readFileSync(join(clone, "new.txt"), "utf8")).toBe("untracked\n");
      // Over changes that aren't the kept work: they go on a branch of their own, and the work
      // comes back over the folder.
      write(join(clone, "mine.txt"), "mine\n");
      const aside = /branch (aside\/main-\d{12})\.$/.exec((yield* stop.restore!(asked)).note!);
      expect(run(clone, "show", `${aside?.[1]}:mine.txt`)).toBe("mine\n");
    }).pipe(Effect.scoped, live),
  );

  it.live("finishes a worktree a host died making, on the branch its clone is on", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      const base = run(repo, "rev-parse", "HEAD").trim();
      const { disk, clone, stop } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "worker");
      const prepared = yield* keepAs(repo, cwd);
      yield* stop.restore!({ threadId: ThreadId.make("thread-none"), cwd: clone, url: URL });
      // The host died after adding the detached worktree, before its branch was set: the clone
      // is still on `main`, the branch the thread's work goes back on.
      mkdirSync(join(disk, "worktrees"), { recursive: true });
      run(clone, "worktree", "add", "--quiet", "--detach", cwd, base);
      const checked = yield* stop.restore!({
        threadId: THREAD,
        cwd,
        url: URL,
        branch: "main",
        commit: prepared.kept[0]?.commit,
        pending: true,
      });
      // Before, refused for good: "main is checked out in" the clone, at every retry.
      expect(checked).toMatchObject({ restored: true, source: "ref" });
      expect(run(cwd, "symbolic-ref", "--short", "HEAD").trim()).toBe("main");
      expect(readFileSync(join(cwd, "tracked.txt"), "utf8")).toBe("work in progress\n");
      expect(run(clone, "status", "--porcelain")).toBe("");
    }).pipe(Effect.scoped, live),
  );

  it.live("finishes a restore a host died writing, so the folder's next keep is pushed", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      run(repo, "checkout", "--quiet", "-b", "gram/worker");
      const { disk, stop } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "worker");
      const prepared = yield* keepAs(repo, cwd);
      const commit = prepared.kept[0]!.commit!;
      const asked = { threadId: THREAD, cwd, url: URL, branch: "gram/worker", commit };
      expect(yield* stop.restore!(asked)).toMatchObject({ restored: true });
      // As a host that died after writing the kept files, before the index went back to HEAD and
      // the remote's ref became the folder's lease.
      const tail = wipRef(THREAD, cwd).slice("refs/gram/wip/".length);
      run(cwd, "update-ref", "-d", `refs/gram/wip-lease/${tail}`);
      run(cwd, "update-ref", `refs/gram/wip-fetched/${tail}`, commit);
      run(cwd, "read-tree", commit);
      expect(yield* stop.restore!({ ...asked, pending: true })).toMatchObject({ restored: true });
      // What was staged comes back unstaged, as from a restore that finished.
      expect(run(cwd, "status", "--porcelain")).toContain(" M tracked.txt");
      // Before, the retry said restored and the next keep was refused at the remote.
      write(join(cwd, "later.txt"), "more work\n");
      expect(yield* stop.keep({ checkouts: [{ threadId: THREAD, cwd }] })).toMatchObject([
        { threadId: THREAD, cwd, pushed: true },
      ]);
    }).pipe(Effect.scoped, live),
  );

  it.live("keeps what was staged since, asked again after a restore that finished", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      run(repo, "checkout", "--quiet", "-b", "gram/worker");
      const { disk, stop } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "worker");
      const prepared = yield* keepAs(repo, cwd);
      const asked = {
        threadId: THREAD,
        cwd,
        url: URL,
        branch: "gram/worker",
        commit: prepared.kept[0]!.commit!,
      };
      expect(yield* stop.restore!(asked)).toMatchObject({ restored: true });
      // Its answer lost; meanwhile a hunk is staged that the files no longer show.
      write(join(cwd, "tracked.txt"), "staged only\n");
      run(cwd, "add", "tracked.txt");
      write(join(cwd, "tracked.txt"), "work in progress\n");
      expect(run(cwd, "status", "--porcelain")).toContain("MM tracked.txt");
      expect(yield* stop.restore!({ ...asked, pending: true })).toMatchObject({ restored: true });
      // Before, the index went back to HEAD and the staged hunk was gone.
      expect(run(cwd, "status", "--porcelain")).toContain("MM tracked.txt");
      expect(run(cwd, "show", ":tracked.txt")).toBe("staged only\n");
    }).pipe(Effect.scoped, live),
  );

  it.live("puts nothing back into a sparse checkout, which would leave kept files out", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      write(join(repo, "sub", "edit.txt"), "kept in sub\n");
      const prepared = yield* stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
      }).prepare({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      removeDir(repo);
      const { clone, stop } = yield* replaced(origin, repo);
      yield* stop.restore!({ threadId: ThreadId.make("thread-none"), cwd: clone, url: URL });
      run(clone, "sparse-checkout", "set", "--no-cone", "/*", "!/sub/");
      const refused = yield* stop.restore!({
        threadId: THREAD,
        cwd: clone,
        url: URL,
        branch: "main",
        commit: prepared.kept[0]?.commit,
      }).pipe(Effect.flip);
      // Before, restored, with `sub/edit.txt` never written.
      expect(refused.message).toContain("sparse");
      expect(run(clone, "status", "--porcelain")).toBe("");
    }).pipe(Effect.scoped, live),
  );

  it.live("puts back a thread that moved from another Gram, from that Gram's ref only", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      const old = stopOn({
        proc: yield* Proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
      });
      const prepared = yield* old.prepare({ checkouts: [{ threadId: THREAD, cwd: repo }] });
      const commit = prepared.kept[0]!.commit!;
      // The other Gram's machine wrote it under a namespace of its own; this host has none of it.
      const theirs = `refs/gram/wip/personal-ab12/${THREAD}`;
      run(origin, "update-ref", theirs, commit);
      run(origin, "update-ref", "-d", wipRef(THREAD, repo));
      const { disk, stop } = yield* replaced(origin);
      const at = (name: string) => join(disk, "worktrees", name);

      // Only a ref of this thread, with the commit it must name.
      const otherThread = yield* stop.restore!({
        threadId: THREAD,
        cwd: at("a"),
        url: URL,
        commit,
        ref: "refs/gram/wip/personal-ab12/thread-2",
      }).pipe(Effect.flip);
      expect(otherThread.message).toContain("isn't a ref of this thread");
      const noCommit = yield* stop.restore!({
        threadId: THREAD,
        cwd: at("a"),
        url: URL,
        ref: theirs,
      }).pipe(Effect.flip);
      expect(noCommit.message).toContain("isn't a ref of this thread");
      // A ref the remote doesn't have is nothing put back, never the branch in its place.
      expect(
        yield* stop.restore!({
          threadId: THREAD,
          cwd: at("a"),
          url: URL,
          branch: "main",
          commit,
          ref: `refs/gram/wip/laptop-cd34/${THREAD}`,
        }),
      ).toEqual({ restored: false, note: "Nothing was kept of it at the remote." });
      expect(existsSync(at("a"))).toBe(false);

      const restored = yield* stop.restore!({
        threadId: THREAD,
        cwd: at("moved"),
        url: URL,
        branch: "moved",
        commit,
        ref: theirs,
      });
      expect(restored).toMatchObject({ restored: true, commit, uncommitted: true, source: "ref" });
      expect(run(at("moved"), "symbolic-ref", "--short", "HEAD").trim()).toBe("moved");
      expect(readFileSync(join(at("moved"), "tracked.txt"), "utf8")).toBe("work in progress\n");
      expect(run(at("moved"), "status", "--porcelain")).toContain("?? new.txt");
    }).pipe(Effect.scoped, live),
  );

  it.live("leaves no folder behind where the machine's gate refuses the one it made", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      const proc = yield* Proc;
      const { disk, clone, stop: plain } = yield* replaced(origin);
      const cwd = join(disk, "worktrees", "worker");
      yield* keepAs(repo, cwd);
      const gated = stopOn({
        proc,
        busy: Effect.succeed(IDLE),
        admission: makeAdmission(),
        protocols: FILE,
        ensure: () => Effect.sync(() => ({ path: realpathSync(clone) })),
        admit: () => Effect.fail({ message: "That folder isn't one a session may open." }),
      });
      // Cloned by the ungated one first, so the gated one has a clone to work from.
      yield* plain.restore!({ threadId: ThreadId.make("thread-none"), cwd, url: URL });
      const refusedAt = yield* gated.restore!({
        threadId: THREAD,
        cwd,
        url: URL,
        branch: "gram/worker",
      }).pipe(Effect.flip);
      expect(refusedAt.message).toContain("isn't one a session may open");
      expect(existsSync(cwd)).toBe(false);
      expect(run(clone, "worktree", "list").trim().split("\n")).toHaveLength(1);
    }).pipe(Effect.scoped, live),
  );

  it.live("is asked over the host protocol, and refuses new work until it is cancelled", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      const proc = yield* Proc;
      const admission = makeAdmission();
      const { host, control } = yield* streamPair;
      const service: HostService = {
        hello: {
          protocol: HOST_PROTOCOL_VERSION,
          hostId: LOCAL_HOST_ID,
          capabilities: HOST_SERVES,
          features: HOST_FEATURES,
          platform: process.platform,
          pid: 4242,
        },
        files: filesOn(proc),
        reads: fileReadsOn(proc),
        attachments: yield* attachmentsOnHost(mkdtempSync(join(tmpdir(), "gram-stop-attached-"))),
        repos: reposOn(proc, "/nonexistent/gram-host-repos"),
        worktrees: yield* Worktrees,
        git: gitOn(proc),
        terminals: yield* terminalsOnHost,
        sessions: yield* sessionsOnHost(noAgents),
        scan: Effect.succeed({ listening: new Map(), children: new Map() }),
        admission,
        stop: stopOn({ proc, busy: Effect.succeed(IDLE), admission, protocols: FILE }),
      };
      yield* Effect.forkScoped(
        serveHost(yield* NodeSocket.fromDuplex(Effect.succeed(host)), service),
      );
      const connection = yield* connectHost(yield* NodeSocket.fromDuplex(Effect.succeed(control)));
      const open = connection.sessions
        .open({ handle: "h-1", agent: "claude", threadId: THREAD, cwd: repo })
        .pipe(Effect.flip);

      const prepared = yield* connection.stop.prepare({
        checkouts: [{ threadId: THREAD, cwd: repo }],
      });
      expect(prepared).toMatchObject({ idle: true, kept: [{ pushed: true }] });
      expect(run(origin, "rev-parse", wipRef(THREAD, repo)).trim()).toBe(prepared.kept[0]?.commit);
      expect((yield* open).message).toBe(STOPPING);

      yield* connection.stop.cancel;
      // Past the gate again: what it fails with now is the host having no agents.
      expect((yield* open).message).not.toBe(STOPPING);
      // Putting kept work back is offered, and a host with no clones to make says it can't.
      const cant = yield* connection.stop.restore!({
        threadId: THREAD,
        cwd: join(repo, "..", "elsewhere"),
        url: "https://git.example.test/acme/widgets.git",
      }).pipe(Effect.flip);
      expect(cant).toMatchObject({
        _tag: "HostFailed",
        message: "This host puts no kept work back.",
      });
      expect(yield* connection.stop.drop!({ threadId: THREAD, cwd: repo })).toEqual({
        dropped: true,
      });
      expect(run(origin, "for-each-ref", "--format=%(refname)", "refs/gram").trim()).toBe("");
    }).pipe(Effect.scoped, live),
  );

  it.live("reads a host built before the call as one that can't be readied", () =>
    Effect.gen(function* () {
      const proc = yield* Proc;
      const { host, control } = yield* streamPair;
      const service: HostService = {
        hello: {
          protocol: HOST_PROTOCOL_VERSION,
          hostId: LOCAL_HOST_ID,
          capabilities: HOST_SERVES,
          features: HOST_FEATURES,
          platform: process.platform,
          pid: 4242,
        },
        files: filesOn(proc),
        reads: fileReadsOn(proc),
        attachments: yield* attachmentsOnHost(mkdtempSync(join(tmpdir(), "gram-stop-attached-"))),
        repos: reposOn(proc, "/nonexistent/gram-host-repos"),
        worktrees: yield* Worktrees,
        git: gitOn(proc),
        terminals: yield* terminalsOnHost,
        sessions: yield* sessionsOnHost(noAgents),
        scan: Effect.succeed({ listening: new Map(), children: new Map() }),
      };
      yield* Effect.forkScoped(
        serveHost(yield* NodeSocket.fromDuplex(Effect.succeed(host)), service),
      );
      const connection = yield* connectHost(yield* NodeSocket.fromDuplex(Effect.succeed(control)));
      const refused = yield* Effect.flip(connection.stop.prepare({ checkouts: [] }));
      expect(refused._tag).toBe("HostFailed");
      // The connection is still good.
      expect(connection.gone()).toBe(false);
      yield* connection.stop.cancel;
    }).pipe(Effect.scoped, live),
  );
});

describe("a host's step held to its budget", () => {
  it.effect("is stopped past it, and the lock goes to the step waiting behind it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const stop = stopOn({
          proc: {} as never,
          busy: Effect.succeed(IDLE),
          admission: makeAdmission(),
          // A clone that never ends, as one whose remote stopped answering mid-transfer.
          ensure: () => Effect.never,
        });
        const restoring = yield* Effect.forkScoped(
          stop.restore!({
            threadId: THREAD,
            cwd: join(tmpdir(), "gram-budget-test", "widgets"),
            url: "https://git.example.test/acme/widgets.git",
          }),
        );
        // Waits for the lock behind it, as the machine's next keep would.
        const keeping = yield* Effect.forkScoped(stop.keep({ checkouts: [] }));
        yield* TestClock.adjust(HOST_RESTORE_MS - HOST_STEP_MARGIN_MS - 1_000);
        expect(keeping.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust(2_000);
        const failed = yield* Fiber.join(restoring).pipe(Effect.flip);
        expect(failed.message).toBe(
          "Putting the folder back took longer than 19 minutes on this machine, so it was stopped.",
        );
        expect(yield* Fiber.join(keeping)).toEqual([]);
      }),
    ),
  );
});
