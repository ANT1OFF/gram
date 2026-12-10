// Acceptance for moving a worker to and from this computer, the one Gram runs on: its folder
// with what it hadn't committed and its agent's own conversation go as they do between two other
// machines, through this computer's own git, its projects' clones and its CLI's sessions folder.
//
// Synthetic: the fake agent, real git against a bare remote on disk, one host on a disk of its
// own over in-process streams, and this computer as a third disk.

import {
  appendFileSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  symlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { arrivedUntrusted, InvalidState, LOCAL_HOST_ID } from "@gram/contracts";
import { isUntrustedWorktree, markUntrustedWorktree, trustWorktree } from "@gram/git";
import * as Effect from "effect/Effect";
import { hasGit, machineRewrites, removeDir, run, tempDir, write } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { relocatedText } from "../runtime/relocated-note.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { trustArrived } from "./move-end.ts";
import { RemoteHosts } from "./remote-hosts.ts";
import { cloneIdentityOf } from "./repos.ts";
import { makeWorkerMove } from "./worker-move.ts";
import {
  BRANCH,
  checkoutOf,
  cloneOn,
  eventually,
  REMOTE,
  sessionFileOn,
  sessionsOf,
  statusIs,
  testLayer,
  workedThread,
  world,
} from "./worker-move.testing.ts";

/** Moved up while the other machine's agent can't start, `change` done here, then opened there. */
const heldThenOpened = (change: (cwd: string, clone: string) => void) =>
  Effect.gen(function* () {
    const { remote, here, hostB, mover } = yield* world();
    const { thread, cwd } = yield* workedThread(here, remote.bare, undefined);
    hostB.failing.open = true;
    yield* mover.move({ threadId: thread.id, to: hostB.hostId });
    change(cwd, cloneOn(here, remote.bare));
    hostB.failing.open = false;
    yield* (yield* ThreadRuntimes).send(thread.id, { text: "carry on" });
    yield* statusIs(thread.id, "running");
    const said = yield* mover.release(thread.id);
    expect(
      (yield* (yield* ThreadStore).getThread(thread.id)).relocated?.sourceHeld,
    ).toBeUndefined();
    return { said: said ?? "", cwd };
  });

describe.skipIf(!hasGit)("moving a worker to and from this computer", () => {
  it.live("from this computer it carries on on a hosted machine, and leaves no folder here", () =>
    Effect.gen(function* () {
      const { remote, here, b, hostB, mover } = yield* world();
      const { thread, first, sessionId, cwd, head } = yield* workedThread(
        here,
        remote.bare,
        undefined,
      );
      // A folder here records no repository: its project's origin says which it is.
      expect((yield* checkoutOf(thread.id)).cloneIdentity).toBeUndefined();

      const moved = yield* mover.move({ threadId: thread.id, to: hostB.hostId });

      expect(moved).toMatchObject({
        moved: true,
        from: "this computer",
        to: "new-box",
        session: "carried",
      });
      const there = join(cloneOn(b, remote.bare), ".worktrees", BRANCH);
      expect(yield* checkoutOf(thread.id)).toMatchObject({
        hostId: hostB.hostId,
        path: there,
        branch: BRANCH,
        cloneIdentity: cloneIdentityOf(REMOTE),
      });
      expect(run(there, "rev-parse", "HEAD").trim()).toBe(head);
      expect(readFileSync(join(there, "tracked.txt"), "utf8")).toBe("half done\n");
      expect(readFileSync(join(there, "feature.ts"), "utf8")).toBe("export const feature = 1;\n");
      expect(readFileSync(sessionFileOn(b, there, sessionId), "utf8")).toContain(
        "build the feature",
      );
      // Once its session is open there, its folder here is gone, and what git ignores with it; its
      // conversation file in the person's own CLI home here stays.
      expect(first.closed).toBe(true);
      expect(moved.sourceKept).toBeUndefined();
      expect(existsSync(cwd)).toBe(false);
      expect(existsSync(sessionFileOn(here, cwd, sessionId))).toBe(true);
      const second = yield* sessionsOf(thread.id, 2);
      expect(second.options).toMatchObject({ resumeId: sessionId, cwd: there });
      expect(hostB.opened).toEqual([{ threadId: thread.id, cwd: there, resumeId: sessionId }]);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("from this computer it owes the provider its one branch, at the tip the remote has", () =>
    Effect.gen(function* () {
      const { remote, here, hostB, mover } = yield* world();
      const { thread, cwd } = yield* workedThread(here, remote.bare, undefined);
      // The machine sends the repository's URL to the remote on disk, in its own git config.
      const undo = machineRewrites([[remote.bare, REMOTE]]);
      yield* Effect.addFinalizer(() => Effect.sync(undo));
      // The computer pushed its branch, with the person's own sign-in, and has commits since.
      run(cwd, "push", "--quiet", "origin", `${BRANCH}:${BRANCH}`);
      const tip = run(cwd, "rev-parse", `refs/remotes/origin/${BRANCH}`).trim();
      write(join(cwd, "later.txt"), "after the push\n");
      run(cwd, "add", "later.txt");
      run(cwd, "commit", "--quiet", "-m", "after the push");

      const moved = yield* mover.move({
        threadId: thread.id,
        to: hostB.hostId,
        place: Effect.succeed({ movedUp: true, giveUp: Effect.void }),
      });

      expect(moved.moved).toBe(true);
      expect((yield* (yield* ThreadStore).getThread(thread.id)).relocated?.handOver).toEqual({
        machine: "this computer",
        up: true,
        branches: [{ repository: "git.example.test/acme/widgets", branch: BRANCH, head: tip }],
      });
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live(
    "moved up with a pull request's branch the card approved, it moves nothing once that changed",
    () =>
      Effect.gen(function* () {
        const { remote, here, hostB, mover } = yield* world();
        const { thread } = yield* workedThread(here, remote.bare, undefined);
        const approvedUp = {
          repository: "github.com/acme/widgets",
          branch: BRANCH,
          head: "c".repeat(40),
          pullRequest: 7,
        };
        // The provider stopped taking a pull request's branch between the card and the move.
        const refused = yield* mover
          .move({
            threadId: thread.id,
            to: hostB.hostId,
            approvedUp,
            place: Effect.succeed({ movedUp: true, giveUp: Effect.void }),
          })
          .pipe(Effect.flip);
        expect(refused.message).toBe(
          "Nothing was moved: its machines' provider no longer takes a pull request's branch with a move up. Move it again to approve what it is now.",
        );
        // It still takes one, but the branch read again isn't what the card approved (here, no
        // pull request's branch can be named at all): refused the same way, saying so.
        const changed = yield* mover
          .move({
            threadId: thread.id,
            to: hostB.hostId,
            approvedUp,
            place: Effect.succeed({
              movedUp: true,
              movedUpPullRequests: true,
              giveUp: Effect.void,
            }),
          })
          .pipe(Effect.flip);
        expect(changed.message).toBe(
          "Nothing was moved: its pull request's branch can no longer be handed over. Move it again to approve what it is now.",
        );
        const after = yield* (yield* ThreadStore).getThread(thread.id);
        expect(after.checkout.path).toBe(thread.checkout.path);
        expect(after.relocated).toBeUndefined();
        // Refused before its work was kept: nothing of it went to the remote.
        expect(run(remote.bare, "for-each-ref", "refs/gram").trim()).toBe("");
      }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("moved up without its branch, its agent reads why it can't push from there", () =>
    Effect.gen(function* () {
      const { remote, here, hostB, mover } = yield* world();
      const { thread } = yield* workedThread(here, remote.bare, undefined);
      const stays = `You can't push ${BRANCH} (acme/widgets#7) from here: ask to be moved back.`;

      yield* mover.move({ threadId: thread.id, to: hostB.hostId, pushStays: stays });

      const relocated = (yield* (yield* ThreadStore).getThread(thread.id)).relocated!;
      expect(relocated.omitted).toContain(stays);
      expect(relocatedText(relocated, relocated.fromPath)).toContain(stays);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("to this computer it lands in its project's own clone, with its conversation", () =>
    Effect.gen(function* () {
      const { remote, a, here, hostA, mover } = yield* world();
      const project = cloneOn(here, remote.bare);
      // A clone no Gram worktree was made in yet: the move keeps `.worktrees` out of its status.
      write(join(project, ".git", "info", "exclude"), "");
      const { thread, sessionId, cwd, head } = yield* workedThread(
        a,
        remote.bare,
        hostA.hostId,
        project,
      );

      const moved = yield* mover.move({ threadId: thread.id, to: LOCAL_HOST_ID });

      expect(moved).toMatchObject({
        moved: true,
        from: "old-box",
        to: "this computer",
        session: "carried",
      });
      const landed = join(project, ".worktrees", BRANCH);
      const now = yield* checkoutOf(thread.id);
      // It opens as untrusted: what a shared machine wrote in it never configures an agent here.
      expect(now).toMatchObject({
        path: landed,
        repoRoot: project,
        branch: BRANCH,
        untrusted: true,
      });
      // The project's own checkout is as it was, on main and clean, `.worktrees` kept out of it.
      expect(run(project, "symbolic-ref", "--short", "HEAD").trim()).toBe("main");
      expect(run(project, "status", "--porcelain")).toBe("");
      expect(now.hostId).toBeUndefined();
      expect(run(landed, "rev-parse", "HEAD").trim()).toBe(head);
      expect(readFileSync(join(landed, "feature.ts"), "utf8")).toBe("export const feature = 1;\n");
      expect(readFileSync(sessionFileOn(here, landed, sessionId), "utf8")).toContain(
        "build the feature",
      );
      // The session opens here, on the same conversation, without the folder's own settings, and
      // the machine it left lets go.
      const second = yield* sessionsOf(thread.id, 2);
      expect(second.options).toMatchObject({
        resumeId: sessionId,
        cwd: landed,
        untrustedTree: true,
      });
      yield* statusIs(thread.id, "idle");
      expect(yield* mover.release(thread.id)).toBeUndefined();
      expect(existsSync(cwd)).toBe(false);
      expect(existsSync(sessionFileOn(a, cwd, sessionId))).toBe(false);
      const runtimes = yield* ThreadRuntimes;
      yield* runtimes.send(thread.id, { text: "carry on" });
      const sent = yield* eventually(
        "the message here",
        Effect.sync(() => second.sent.find((input) => input.text.endsWith("carry on"))),
      );
      expect(sent.text).toContain("was moved from old-box to this computer");
      yield* second.completeTurn("here now");
      yield* statusIs(thread.id, "idle");

      // Untrusted until the person trusts it: then its next session loads the folder's settings.
      const store = yield* ThreadStore;
      expect(arrivedUntrusted(yield* store.getThread(thread.id))).toBe(true);
      yield* trustArrived(runtimes, yield* store.getThread(thread.id));
      expect(isUntrustedWorktree(landed)).toBe(false);
      expect(arrivedUntrusted(yield* store.getThread(thread.id))).toBe(false);
      yield* runtimes.send(thread.id, { text: "with its settings" });
      const third = yield* sessionsOf(thread.id, 3);
      expect(third.options.cwd).toBe(landed);
      expect(third.options.untrustedTree).toBeUndefined();
      expect(
        (yield* (yield* ThreadStore).getThread(thread.id)).relocated?.sourceHeld,
      ).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("this computer is never taken as lost", () =>
    Effect.gen(function* () {
      const { remote, here, hostB, mover } = yield* world({ goneAfterMs: 0 });
      const local = yield* workedThread(here, remote.bare, undefined);
      const lost = yield* mover
        .move({ threadId: local.thread.id, to: hostB.hostId, source: "gone" })
        .pipe(Effect.flip);
      expect(lost.message).toContain("isn't lost");
      expect((yield* checkoutOf(local.thread.id)).path).toBe(local.cwd);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a worker whose repository has no project here isn't moved to this computer", () =>
    Effect.gen(function* () {
      const { remote, a, hostA, mover } = yield* world();
      // Its project here is a folder that is no clone of its repository.
      const other = tempDir();
      const away = yield* workedThread(a, remote.bare, hostA.hostId, other);
      const before = yield* checkoutOf(away.thread.id);
      const refused = yield* mover
        .move({ threadId: away.thread.id, to: LOCAL_HOST_ID })
        .pipe(Effect.flip);
      expect(refused.message).toContain("no project that is a clone of that repository");
      expect(yield* checkoutOf(away.thread.id)).toEqual(before);
      expect(existsSync(away.cwd)).toBe(true);
      removeDir(other);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );
  it.live("a folder here that changed after its work was kept is left, and said", () =>
    Effect.gen(function* () {
      const { remote, here, hostB, mover } = yield* world();
      const { thread, cwd } = yield* workedThread(here, remote.bare, undefined);
      // Moved up to a machine whose agent can't start: this computer still holds the folder.
      hostB.failing.open = true;
      const moved = yield* mover.move({ threadId: thread.id, to: hostB.hostId });
      expect(moved.sourceKept).toContain("isn't open on new-box yet");
      // The person goes on by hand in the folder still here.
      write(join(cwd, "by-hand.txt"), "written after the keep\n");
      write(join(cwd, "tracked.txt"), "changed after the keep\n");

      hostB.failing.open = false;
      const runtimes = yield* ThreadRuntimes;
      yield* runtimes.send(thread.id, { text: "carry on" });
      yield* statusIs(thread.id, "running");
      const said = yield* mover.release(thread.id);

      expect(said).toContain(`${cwd} was left on this computer: it has changed since`);
      expect(readFileSync(join(cwd, "by-hand.txt"), "utf8")).toBe("written after the keep\n");
      expect(
        (yield* (yield* ThreadStore).getThread(thread.id)).relocated?.sourceHeld,
      ).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a folder here that holds another repository is left: its own work doesn't move", () =>
    Effect.gen(function* () {
      const { remote, here, hostB, mover } = yield* world();
      const { thread, cwd } = yield* workedThread(here, remote.bare, undefined);
      // A clone the agent made in its folder, with a commit of its own that is on no remote.
      const inner = join(cwd, "vendor-lib");
      run(cwd, "init", "--quiet", "--initial-branch=main", inner);
      run(inner, "config", "user.email", "test@example.test");
      run(inner, "config", "user.name", "Test");
      write(join(inner, "lib.ts"), "export const lib = 1;\n");
      run(inner, "add", "-A");
      run(inner, "commit", "--quiet", "-m", "only here");
      const only = run(inner, "rev-parse", "HEAD").trim();

      const moved = yield* mover.move({ threadId: thread.id, to: hostB.hostId });

      expect(moved.sourceKept).toContain("holds another repository");
      expect(run(inner, "rev-parse", "HEAD").trim()).toBe(only);
      expect(
        (yield* (yield* ThreadStore).getThread(thread.id)).relocated?.sourceHeld,
      ).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a folder here that isn't in its project's .worktrees is never removed by a move", () =>
    Effect.gen(function* () {
      const { remote, here, hostB, mover } = yield* world();
      const clone = cloneOn(here, remote.bare);
      // A worktree the person made by hand beside the clone, and a worker in it.
      const beside = join(here.dir, "by-hand");
      run(clone, "worktree", "add", "--quiet", "-b", "feat-beside", beside, "main");
      const runtimes = yield* ThreadRuntimes;
      const thread = yield* runtimes.create({
        projectRoot: clone,
        checkout: { kind: "worktree", path: beside, branch: "feat-beside", repoRoot: clone },
        input: { text: "work beside" },
      } as never);
      const first = yield* sessionsOf(thread.id, 1);
      yield* first.completeTurn("done here");
      yield* statusIs(thread.id, "idle");

      const moved = yield* mover.move({ threadId: thread.id, to: hostB.hostId });

      expect(moved.sourceKept).toContain("isn't a folder Gram made in its project's .worktrees");
      expect(existsSync(beside)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a folder here another thread works in stays when its worker moves up", () =>
    Effect.gen(function* () {
      const { remote, here, hostB, mover } = yield* world();
      const { thread, cwd } = yield* workedThread(here, remote.bare, undefined);
      hostB.failing.open = true;
      yield* mover.move({ threadId: thread.id, to: hostB.hostId });
      const runtimes = yield* ThreadRuntimes;
      yield* runtimes.create({
        projectRoot: cloneOn(here, remote.bare),
        checkout: {
          kind: "worktree",
          path: cwd,
          branch: BRANCH,
          repoRoot: cloneOn(here, remote.bare),
        },
      } as never);
      hostB.failing.open = false;
      yield* runtimes.send(thread.id, { text: "carry on" });
      yield* statusIs(thread.id, "running");

      expect(yield* mover.release(thread.id)).toBeUndefined();
      expect(readFileSync(join(cwd, "feature.ts"), "utf8")).toBe("export const feature = 1;\n");
      expect(
        (yield* (yield* ThreadStore).getThread(thread.id)).relocated?.sourceHeld,
      ).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("moving down takes the branch Gram gave it, never one the other machine says", () =>
    Effect.gen(function* () {
      const { remote, a, here, hostA, mover } = yield* world();
      const project = cloneOn(here, remote.bare);
      const { thread, cwd } = yield* workedThread(a, remote.bare, hostA.hostId, project);
      // On the machine it runs on, its folder is now on main.
      run(cloneOn(a, remote.bare), "checkout", "--quiet", "--detach");
      run(cwd, "checkout", "--quiet", "-B", "main");
      const before = yield* checkoutOf(thread.id);

      const refused = yield* mover
        .move({ threadId: thread.id, to: LOCAL_HOST_ID })
        .pipe(Effect.flip);

      expect(refused.message).toContain(`is on main there, not on ${BRANCH}`);
      expect(yield* checkoutOf(thread.id)).toEqual(before);
      expect(run(project, "symbolic-ref", "--short", "HEAD").trim()).toBe("main");
      expect(run(project, "rev-parse", "main").trim()).toBe(
        run(project, "rev-parse", "origin/main").trim(),
      );
      expect(existsSync(join(project, ".worktrees"))).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("moving down never takes the branch from a folder here that has it checked out", () =>
    Effect.gen(function* () {
      const { remote, a, here, hostA, mover } = yield* world();
      const project = cloneOn(here, remote.bare);
      const { thread } = yield* workedThread(a, remote.bare, hostA.hostId, project);
      // The person has the worker's branch checked out in the project, clean, to look at it.
      run(project, "fetch", "--quiet", "origin");
      run(project, "checkout", "--quiet", "-b", BRANCH, "origin/main");
      const before = yield* checkoutOf(thread.id);

      const refused = yield* mover
        .move({ threadId: thread.id, to: LOCAL_HOST_ID })
        .pipe(Effect.flip);

      expect(refused.message).toContain(`${BRANCH} is checked out in ${project} on this computer`);
      expect(run(project, "symbolic-ref", "--short", "HEAD").trim()).toBe(BRANCH);
      expect(yield* checkoutOf(thread.id)).toEqual(before);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live(
    "moving down makes its folder under .worktrees by a plain name, whatever the other machine called it",
    () =>
      Effect.gen(function* () {
        const { remote, a, here, hostA, mover } = yield* world();
        const project = cloneOn(here, remote.bare);
        const { thread } = yield* workedThread(a, remote.bare, hostA.hostId, project);
        // Its folder there has a name a path could read as a way out of `.worktrees`.
        const odd = join(cloneOn(a, remote.bare), ".worktrees", "a\\..\\..");
        run(cloneOn(a, remote.bare), "worktree", "move", (yield* checkoutOf(thread.id)).path, odd);
        yield* (yield* ThreadStore).updateThread(thread.id, (t) => ({
          ...t,
          checkout: { ...t.checkout, path: odd },
        }));

        yield* mover.move({ threadId: thread.id, to: LOCAL_HOST_ID });

        const landed = (yield* checkoutOf(thread.id)).path;
        expect(dirname(landed)).toBe(join(project, ".worktrees"));
        expect(basename(landed)).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
        expect(run(project, "symbolic-ref", "--short", "HEAD").trim()).toBe("main");
      }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );
  it.live(
    "up, on there, and back down: its conversation comes back, the one left here set aside",
    () =>
      Effect.gen(function* () {
        const { remote, here, b, hostB, mover } = yield* world();
        const { thread, sessionId, cwd } = yield* workedThread(here, remote.bare, undefined);
        yield* mover.move({ threadId: thread.id, to: hostB.hostId });
        const there = (yield* checkoutOf(thread.id)).path;
        yield* statusIs(thread.id, "idle");
        expect(yield* mover.release(thread.id)).toBeUndefined();
        // It goes on there: its conversation there is newer than the copy left here.
        const later = '{"type":"user","text":"done on the hosted machine"}\n';
        appendFileSync(sessionFileOn(b, there, sessionId), later);

        const back = yield* mover.move({ threadId: thread.id, to: LOCAL_HOST_ID });

        expect(back).toMatchObject({ moved: true, session: "carried" });
        expect((yield* checkoutOf(thread.id)).path).toBe(cwd);
        expect(readFileSync(sessionFileOn(here, cwd, sessionId), "utf8")).toContain(
          "done on the hosted machine",
        );
        // The copy that was left here is kept beside it, renamed, never dropped.
        const bucket = dirname(sessionFileOn(here, cwd, sessionId));
        expect(
          readdirSync(bucket).some((name) => name.startsWith(`${sessionId}.jsonl.before-move-`)),
        ).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live(
    "back down while a folder here is still held, that folder stays until a session opens here",
    () =>
      Effect.gen(function* () {
        const { remote, here, hostB, mover, local } = yield* world();
        const { thread, cwd } = yield* workedThread(here, remote.bare, undefined);
        hostB.failing.open = true;
        yield* mover.move({ threadId: thread.id, to: hostB.hostId });
        const runtimes = yield* ThreadRuntimes;

        // A move back that fails after its folder here was made: the held one, with what git
        // ignores, is as it was, and the new one is gone again.
        const failing = makeWorkerMove({
          hosts: yield* RemoteHosts,
          store: yield* ThreadStore,
          runtimes,
          local: {
            ...local,
            forThread: (t) => ({
              ...local.forThread!(t),
              markUntrusted: () =>
                Effect.fail(new InvalidState({ message: "the disk is read-only" })),
            }),
          },
        });
        const refused = yield* failing
          .move({ threadId: thread.id, to: LOCAL_HOST_ID })
          .pipe(Effect.flip);
        expect(refused.message).toContain("the disk is read-only");
        expect(readFileSync(join(cwd, "build", "out.js"), "utf8")).toBe("built\n");
        expect(readFileSync(join(cwd, "feature.ts"), "utf8")).toBe("export const feature = 1;\n");
        expect(readdirSync(join(cwd, ".."))).toEqual([basename(cwd)]);

        // Moved back for real: a new folder beside it takes the branch, its session opens here, and
        // only then does the held folder, unchanged, go.
        const back = yield* mover.move({ threadId: thread.id, to: LOCAL_HOST_ID });
        expect(back.moved).toBe(true);
        const landed = (yield* checkoutOf(thread.id)).path;
        expect(landed).not.toBe(cwd);
        expect(run(landed, "symbolic-ref", "--short", "HEAD").trim()).toBe(BRANCH);
        expect(readFileSync(join(landed, "feature.ts"), "utf8")).toBe(
          "export const feature = 1;\n",
        );
        expect(yield* runtimes.status(thread.id)).not.toBe("error");
        expect(existsSync(cwd)).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live(
    "a folder made here is marked untrusted in itself, and only the person's trust lifts it",
    () =>
      Effect.gen(function* () {
        const { remote, a, here, hostA, mover } = yield* world();
        const project = cloneOn(here, remote.bare);
        const { thread } = yield* workedThread(a, remote.bare, hostA.hostId, project);
        yield* mover.move({ threadId: thread.id, to: LOCAL_HOST_ID });
        const landed = (yield* checkoutOf(thread.id)).path;
        // Whatever opens it next, a thread made in that worktree included, reads it as untrusted.
        expect(isUntrustedWorktree(landed)).toBe(true);
        trustWorktree(landed);
        expect(isUntrustedWorktree(landed)).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("moving down with no branch on record is refused, never the other machine's word", () =>
    Effect.gen(function* () {
      const { remote, a, here, hostA, mover } = yield* world();
      const project = cloneOn(here, remote.bare);
      const { thread } = yield* workedThread(a, remote.bare, hostA.hostId, project);
      yield* (yield* ThreadStore).updateThread(thread.id, (t) => {
        const { branch: _none, ...checkout } = t.checkout;
        return { ...t, checkout };
      });
      const refused = yield* mover
        .move({ threadId: thread.id, to: LOCAL_HOST_ID })
        .pipe(Effect.flip);
      expect(refused.message).toContain("Gram recorded no branch for its folder");
      expect(existsSync(join(project, ".worktrees"))).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a folder here with commits since its keep is left, though its files are the same", () =>
    Effect.gen(function* () {
      const { said, cwd } = yield* heldThenOpened((folder) => {
        run(folder, "add", "-A");
        run(folder, "commit", "--quiet", "-m", "committed by hand after the keep");
      });
      expect(said).toContain("it has commits made after its work was kept");
      expect(existsSync(cwd)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a folder here reached through a link is left, and so is what the link points at", () =>
    Effect.gen(function* () {
      let moved = "";
      const { said, cwd } = yield* heldThenOpened((folder, clone) => {
        moved = join(dirname(clone), "moved-by-hand");
        run(clone, "worktree", "move", folder, moved);
        symlinkSync(moved, folder);
      });
      expect(said).toContain("a link stands at its path");
      expect(existsSync(join(moved, "feature.ts"))).toBe(true);
      expect(lstatSync(cwd).isSymbolicLink()).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a locked folder here is left", () =>
    Effect.gen(function* () {
      const { said, cwd } = yield* heldThenOpened((folder, clone) => {
        run(clone, "worktree", "lock", folder);
      });
      expect(said).toContain("it is locked");
      expect(existsSync(cwd)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a folder here holding a repository in an ignored folder is left", () =>
    Effect.gen(function* () {
      const { said, cwd } = yield* heldThenOpened((folder) => {
        const inner = join(folder, "build", "vendored");
        run(folder, "init", "--quiet", inner);
      });
      expect(said).toContain("holds another repository");
      expect(existsSync(join(cwd, "build", "vendored", ".git"))).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a folder here whose name isn't plain is left, though it is in .worktrees", () =>
    Effect.gen(function* () {
      const { remote, here, hostB, mover } = yield* world();
      const clone = cloneOn(here, remote.bare);
      const odd = join(clone, ".worktrees", "odd name");
      run(clone, "worktree", "add", "--quiet", "-b", "feat-odd", odd, "main");
      const runtimes = yield* ThreadRuntimes;
      const thread = yield* runtimes.create({
        projectRoot: clone,
        checkout: { kind: "worktree", path: odd, branch: "feat-odd", repoRoot: clone },
        input: { text: "work in an odd folder" },
      } as never);
      const first = yield* sessionsOf(thread.id, 1);
      yield* first.completeTurn("done here");
      yield* statusIs(thread.id, "idle");

      const moved = yield* mover.move({ threadId: thread.id, to: hostB.hostId });

      expect(moved.sourceKept).toContain("isn't a folder Gram made in its project's .worktrees");
      expect(existsSync(odd)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );
  it.live("trust never lifts a fork's head the thread is put in after its move", () =>
    Effect.gen(function* () {
      const { remote, a, here, hostA, mover } = yield* world();
      const project = cloneOn(here, remote.bare);
      const { thread } = yield* workedThread(a, remote.bare, hostA.hostId, project);
      yield* mover.move({ threadId: thread.id, to: LOCAL_HOST_ID });
      const runtimes = yield* ThreadRuntimes;
      const store = yield* ThreadStore;
      yield* trustArrived(runtimes, yield* store.getThread(thread.id));
      // A fork's pull request head here, marked as its checkout marks it, and the thread moved in.
      const fork = join(project, ".worktrees", "fork-pr");
      run(project, "worktree", "add", "--quiet", "-b", "fork-pr", fork, "main");
      markUntrustedWorktree(fork);
      yield* runtimes.moveCheckout(thread.id, {
        kind: "worktree",
        path: fork,
        branch: "fork-pr",
        repoRoot: project,
        untrusted: true,
      });
      const now = yield* store.getThread(thread.id);
      expect(arrivedUntrusted(now)).toBe(false);

      const refused = yield* trustArrived(runtimes, now).pipe(Effect.flip);

      expect(refused.message).toContain("a fork's pull request stays untrusted");
      expect(isUntrustedWorktree(fork)).toBe(true);
      expect((yield* checkoutOf(thread.id)).untrusted).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live(
    "a folder untrusted before it went up isn't trusted by the person when it comes back",
    () =>
      Effect.gen(function* () {
        const { remote, here, hostB, mover } = yield* world();
        const { thread, cwd } = yield* workedThread(here, remote.bare, undefined);
        // The thread's folder here is a fork's pull request head: untrusted on record and marked.
        markUntrustedWorktree(cwd);
        const store = yield* ThreadStore;
        yield* store.updateThread(thread.id, (t) => ({
          ...t,
          checkout: { ...t.checkout, untrusted: true },
        }));
        yield* mover.move({ threadId: thread.id, to: hostB.hostId });
        yield* statusIs(thread.id, "idle");
        yield* mover.release(thread.id);
        yield* mover.move({ threadId: thread.id, to: LOCAL_HOST_ID });
        const back = yield* store.getThread(thread.id);

        expect(back.checkout.untrusted).toBe(true);
        expect(arrivedUntrusted(back)).toBe(false);
        expect(
          (yield* trustArrived(yield* ThreadRuntimes, back).pipe(Effect.flip)).message,
        ).toContain("stays untrusted");
        expect(isUntrustedWorktree(back.checkout.path)).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live(
    "down untrusted, up again, and back: the folder that came here is trustable each time",
    () =>
      Effect.gen(function* () {
        const { remote, a, here, hostA, hostB, mover } = yield* world();
        const project = cloneOn(here, remote.bare);
        const { thread } = yield* workedThread(a, remote.bare, hostA.hostId, project);
        yield* mover.move({ threadId: thread.id, to: LOCAL_HOST_ID });
        yield* statusIs(thread.id, "idle");
        yield* mover.release(thread.id);
        // Up again without the person trusting it: "untrusted until trusted" was this computer's mark.
        yield* mover.move({ threadId: thread.id, to: hostB.hostId });
        expect((yield* checkoutOf(thread.id)).untrusted).toBeUndefined();
        yield* statusIs(thread.id, "idle");
        yield* mover.release(thread.id);
        yield* mover.move({ threadId: thread.id, to: LOCAL_HOST_ID });
        expect(arrivedUntrusted(yield* (yield* ThreadStore).getThread(thread.id))).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live(
    "a folder here with an installed dependency's repository in node_modules still goes",
    () =>
      Effect.gen(function* () {
        const { said, cwd } = yield* heldThenOpened((folder, clone) => {
          // Installs git ignores at the folder's top, one of them a clone: no one's work.
          appendFileSync(join(clone, ".git", "info", "exclude"), "node_modules/\n");
          run(folder, "init", "--quiet", join(folder, "node_modules", "a-git-dependency"));
        });
        expect(said).toBe("");
        expect(existsSync(cwd)).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );
});
