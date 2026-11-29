// Acceptance for moving a worker from one machine to another: its folder with what it hadn't
// committed, and its agent's own conversation, so it carries on there as the same thread; and
// what a move that is refused, or abandoned part way, leaves behind (nothing).
//
// Synthetic: the fake agent, real git against a bare remote on disk, two hosts on disks of their
// own speaking the host protocol over in-process streams, and each host's own sessions folder.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { hasGit, run, write } from "../git/test-repo.ts";
import { encodeCwdExact } from "../orchestration/claude-project-path.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { HOST_FEATURES } from "./protocol.ts";
import { RemoteHosts } from "./remote-hosts.ts";
import { keepThreadWork } from "./stop-resume.ts";
import { makeWorkerMove, type MovePlace } from "./worker-move.ts";
import {
  BRANCH,
  checkoutOf,
  cloneOn,
  eventually,
  sessionFileOn,
  sessionsOf,
  startHost,
  statusIs,
  testLayer,
  workedThread,
  world,
} from "./worker-move.testing.ts";

describe.skipIf(!hasGit)("moving a worker to another machine", () => {
  it.live("it carries on there with what it hadn't committed and the same conversation", () =>
    Effect.gen(function* () {
      const { remote, a, b, hostA, hostB, mover } = yield* world();
      const { thread, first, sessionId, cwd, head } = yield* workedThread(
        a,
        remote.bare,
        hostA.hostId,
      );

      const moved = yield* mover.move({ threadId: thread.id, to: hostB.hostId, key: "k1" });

      expect(moved).toMatchObject({
        moved: true,
        from: "old-box",
        to: "new-box",
        session: "carried",
      });
      const now = yield* checkoutOf(thread.id);
      const there = join(cloneOn(b, remote.bare), ".worktrees", BRANCH);
      expect(now).toMatchObject({ hostId: hostB.hostId, path: there, branch: BRANCH });
      // Its work came: the commit it never pushed, and what it hadn't committed, as uncommitted.
      expect(run(there, "rev-parse", "HEAD").trim()).toBe(head);
      expect(readFileSync(join(there, "tracked.txt"), "utf8")).toBe("half done\n");
      expect(readFileSync(join(there, "feature.ts"), "utf8")).toBe("export const feature = 1;\n");
      expect(run(there, "status", "--porcelain")).toContain("feature.ts");
      // What git ignores stayed behind.
      expect(existsSync(join(there, "build", "out.js"))).toBe(false);
      // Its conversation's files are where the new machine's CLI reads them, byte for byte.
      expect(readFileSync(sessionFileOn(b, there, sessionId), "utf8")).toBe(
        '{"type":"user","text":"build the feature"}\n',
      );
      expect(
        existsSync(
          join(
            b.claude,
            "projects",
            encodeCwdExact(there),
            sessionId,
            "subagents",
            "agent-1.jsonl",
          ),
        ),
      ).toBe(true);
      // The old machine holds nothing of it any more, and its session there is closed.
      expect(existsSync(cwd)).toBe(false);
      expect(existsSync(sessionFileOn(a, cwd, sessionId))).toBe(false);
      expect(first.closed).toBe(true);
      expect(moved.sourceKept).toBeUndefined();
      expect(
        (yield* (yield* ThreadStore).getThread(thread.id)).relocated?.sourceHeld,
      ).toBeUndefined();

      // One session, on the new machine, resumed on the same conversation in its new folder.
      const second = yield* sessionsOf(thread.id, 2);
      expect(second.options).toMatchObject({ resumeId: sessionId, cwd: there });
      expect(hostB.opened).toEqual([{ threadId: thread.id, cwd: there, resumeId: sessionId }]);
      expect(hostA.opened).toHaveLength(1);
      yield* second.emit({ type: "status", status: "idle" });
      yield* statusIs(thread.id, "idle");

      // Its next message goes there, once, with Gram's note of the move ahead of it.
      const runtimes = yield* ThreadRuntimes;
      yield* runtimes.send(thread.id, { text: "carry on" });
      const sent = yield* eventually(
        "the message on the new machine",
        Effect.sync(() => second.sent.find((input) => input.text.endsWith("carry on"))),
      );
      expect(sent.text).toContain("was moved from old-box to new-box");
      expect(first.sent).toHaveLength(1);
      expect(hostA.turns()).toBe(0);

      // Asked again with the same key, nothing is done twice.
      const again = yield* mover.move({ threadId: thread.id, to: hostB.hostId, key: "k1" });
      expect(again.moved).toBe(false);
      expect(hostB.opened).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a move the new machine can't complete leaves the worker working where it was", () =>
    Effect.gen(function* () {
      const { remote, a, b, hostA, hostB, mover } = yield* world();
      const { thread, sessionId, cwd, head } = yield* workedThread(a, remote.bare, hostA.hostId);
      const before = yield* checkoutOf(thread.id);
      let gaveUp = 0;
      const place = Effect.succeed<MovePlace>({ giveUp: Effect.sync(() => void gaveUp++) });

      // The new machine can't clone the repository: nothing is made there.
      hostB.failing.clone = true;
      const refused = yield* mover
        .move({ threadId: thread.id, to: hostB.hostId, place })
        .pipe(Effect.flip);
      expect(refused.message).toContain("couldn't clone the repository");
      hostB.failing.clone = false;
      expect(gaveUp).toBe(1);

      // It works in a second folder too. The first is made on the new machine, the second can't
      // be: the first is taken back, and so is the place it held.
      const clone = cloneOn(a, remote.bare);
      const second = join(clone, ".worktrees", "feat-move-b");
      run(clone, "worktree", "add", "--quiet", "-b", "feat-move-b", second, "main");
      write(join(second, "other.ts"), "export const other = 1;\n");
      const store = yield* ThreadStore;
      const both = yield* store.updateThread(thread.id, (now) => ({
        ...now,
        extraCheckouts: [{ ...now.checkout, path: second, branch: "feat-move-b" }],
        additionalDirectories: [second],
      }));
      hostB.failing.restoresAfter = 1;
      const abandoned = yield* mover
        .move({ threadId: thread.id, to: hostB.hostId, place })
        .pipe(Effect.flip);
      expect(abandoned.message).toContain("the disk is full");
      hostB.failing.restoresAfter = undefined;
      expect(gaveUp).toBe(2);

      // The thread is where it was, with its folders and its conversation as they were.
      expect(yield* checkoutOf(thread.id)).toEqual(before);
      expect(yield* store.getThread(thread.id)).toEqual(both);
      expect(readFileSync(join(second, "other.ts"), "utf8")).toBe("export const other = 1;\n");
      expect(run(cwd, "rev-parse", "HEAD").trim()).toBe(head);
      expect(readFileSync(join(cwd, "feature.ts"), "utf8")).toBe("export const feature = 1;\n");
      expect(readFileSync(join(cwd, "build", "out.js"), "utf8")).toBe("built\n");
      expect(existsSync(sessionFileOn(a, cwd, sessionId))).toBe(true);
      // Nothing of it is left on the machine it didn't move to.
      const there = join(cloneOn(b, remote.bare), ".worktrees", BRANCH);
      expect(existsSync(there)).toBe(false);
      expect(existsSync(join(cloneOn(b, remote.bare), ".worktrees", "feat-move-b"))).toBe(false);
      expect(existsSync(join(b.claude, "projects"))).toBe(false);
      expect(existsSync(join(b.home, "session-carry", thread.id))).toBe(false);
      expect(hostB.opened).toEqual([]);

      // And it works on, on the old machine, in the same conversation.
      const runtimes = yield* ThreadRuntimes;
      yield* runtimes.send(thread.id, { text: "carry on here" });
      const next = yield* sessionsOf(thread.id, 2);
      expect(next.options).toMatchObject({ resumeId: sessionId, cwd });
      expect(hostA.opened).toHaveLength(2);
      yield* next.completeTurn("still here");
      yield* statusIs(thread.id, "idle");

      // Once the new machine can take both, both folders move, each on the branch Gram gave it.
      const moved = yield* mover.move({ threadId: thread.id, to: hostB.hostId });
      expect(moved.folders.map((folder) => folder.to)).toEqual([
        there,
        join(cloneOn(b, remote.bare), ".worktrees", "feat-move-b"),
      ]);
      const after = yield* store.getThread(thread.id);
      expect(after.extraCheckouts).toMatchObject([
        { hostId: hostB.hostId, path: moved.folders[1]!.to, branch: "feat-move-b" },
      ]);
      expect(after.additionalDirectories).toEqual([moved.folders[1]!.to]);
      expect(readFileSync(join(moved.folders[1]!.to, "other.ts"), "utf8")).toBe(
        "export const other = 1;\n",
      );
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a worker in the middle of a turn isn't moved, and nothing of it is kept or made", () =>
    Effect.gen(function* () {
      const { remote, a, b, hostA, hostB, mover } = yield* world();
      const { thread, first, cwd } = yield* workedThread(a, remote.bare, hostA.hostId);
      const before = yield* checkoutOf(thread.id);
      const runtimes = yield* ThreadRuntimes;
      yield* runtimes.send(thread.id, { text: "a long step" });
      yield* statusIs(thread.id, "running");

      const refused = yield* mover
        .move({ threadId: thread.id, to: hostB.hostId })
        .pipe(Effect.flip);

      expect(refused.message).toContain("middle of a turn");
      expect(yield* checkoutOf(thread.id)).toEqual(before);
      expect(first.closed).toBe(false);
      expect(yield* runtimes.status(thread.id)).toBe("running");
      expect(run(remote.bare, "for-each-ref", "refs/gram")).toBe("");
      expect(existsSync(join(b.home, "repos"))).toBe(false);
      expect(existsSync(cwd)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a worker with work in the background isn't moved: that work ends where it runs", () =>
    Effect.gen(function* () {
      const { remote, a, b, hostA, hostB, mover } = yield* world();
      const { thread, first } = yield* workedThread(a, remote.bare, hostA.hostId);
      const before = yield* checkoutOf(thread.id);
      yield* first.emit({
        type: "backgroundTasks",
        tasks: [{ taskId: "t1", kind: "shell", description: "bun run check", startedAt: 0 }],
      });
      yield* Effect.sleep("300 millis");
      const refused = yield* mover
        .move({ threadId: thread.id, to: hostB.hostId })
        .pipe(Effect.flip);
      expect(refused.message).toContain("in the background");
      expect(yield* checkoutOf(thread.id)).toEqual(before);
      expect(first.closed).toBe(false);
      expect(existsSync(join(b.home, "repos"))).toBe(false);

      // Once it has ended, the worker moves.
      yield* first.emit({ type: "backgroundTasks", tasks: [] });
      const moved = yield* eventually(
        "the move",
        mover
          .move({ threadId: thread.id, to: hostB.hostId })
          .pipe(Effect.orElseSucceed(() => undefined)),
      );
      expect(moved.moved).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live(
    "a conversation the new machine can't take still moves, as a new session that says so",
    () =>
      Effect.gen(function* () {
        const { remote, a, b, hostA, hostB, mover } = yield* world({
          features: HOST_FEATURES.filter((feature) => feature !== "session-carry"),
        });
        const { thread, sessionId, cwd } = yield* workedThread(a, remote.bare, hostA.hostId);

        const moved = yield* mover.move({ threadId: thread.id, to: hostB.hostId });

        expect(moved).toMatchObject({ moved: true, session: "rebuilt" });
        expect(moved.sessionNote).toContain("doesn't carry conversations");
        const there = join(cloneOn(b, remote.bare), ".worktrees", BRANCH);
        expect(readFileSync(join(there, "feature.ts"), "utf8")).toBe("export const feature = 1;\n");
        // The old machine keeps the conversation's file: nothing took it.
        expect(existsSync(sessionFileOn(a, cwd, sessionId))).toBe(true);
        // The new session opens fresh, never as a resume that would fail, and reads the recent turns.
        const second = yield* sessionsOf(thread.id, 2);
        expect(second.options.resumeId).toBeUndefined();
        yield* second.emit({ type: "status", status: "idle" });
        yield* statusIs(thread.id, "idle");
        const runtimes = yield* ThreadRuntimes;
        yield* runtimes.send(thread.id, { text: "carry on" });
        const sent = yield* eventually(
          "the message on the new machine",
          Effect.sync(() => second.sent.find((input) => input.text.endsWith("carry on"))),
        );
        expect(sent.text).toContain("this is a new session");
        expect(sent.text).toContain("build the feature");
      }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a machine is lost when Gram has seen it gone, never on the caller's word", () =>
    Effect.gen(function* () {
      const { remote, a, b, hostA, hostB, mover } = yield* world();
      const { thread, first, cwd } = yield* workedThread(a, remote.bare, hostA.hostId);
      const before = yield* checkoutOf(thread.id);
      const runtimes = yield* ThreadRuntimes;
      yield* runtimes.send(thread.id, { text: "a long step" });
      yield* statusIs(thread.id, "running");
      write(join(cwd, "feature.ts"), "export const feature = 2; // newer than any keep\n");
      const lost = () =>
        mover.move({ threadId: thread.id, to: hostB.hostId, source: "gone" }).pipe(Effect.flip);

      // Its machine is connected: it isn't lost, whoever says so. The turn runs on, untouched.
      expect((yield* lost()).message).toContain("is connected, so it isn't lost");
      expect(yield* runtimes.status(thread.id)).toBe("running");
      expect(first.closed).toBe(false);
      expect(yield* checkoutOf(thread.id)).toEqual(before);
      expect(existsSync(join(b.home, "repos"))).toBe(false);

      // Its connection just dropped: its host keeps the session for minutes yet, so not yet.
      yield* hostA.end;
      // Its host keeps it three minutes, and Gram waits a minute past that.
      expect((yield* lost()).message).toContain("hasn't been without a connection for 4 minutes");
      expect(yield* checkoutOf(thread.id)).toEqual(before);
      expect(existsSync(join(b.home, "repos"))).toBe(false);
      expect(readFileSync(join(cwd, "feature.ts"), "utf8")).toContain("newer than any keep");
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("the machine it left keeps everything until its session is open on the new one", () =>
    Effect.gen(function* () {
      const { remote, a, b, hostA, hostB, mover } = yield* world();
      const { thread, sessionId, cwd } = yield* workedThread(a, remote.bare, hostA.hostId);
      const store = yield* ThreadStore;

      // The new machine's agent can't start. The thread is there, and says so; nothing is removed.
      hostB.failing.open = true;
      const moved = yield* mover.move({ threadId: thread.id, to: hostB.hostId });
      expect(moved.moved).toBe(true);
      expect(moved.sourceKept).toContain("isn't open on new-box yet");
      yield* statusIs(thread.id, "error");
      expect(readFileSync(join(cwd, "build", "out.js"), "utf8")).toBe("built\n");
      expect(existsSync(sessionFileOn(a, cwd, sessionId))).toBe(true);
      expect((yield* store.getThread(thread.id)).relocated?.sourceHeld).toEqual([
        { cwd, repoRoot: cloneOn(a, remote.bare), commit: expect.stringMatching(/^[0-9a-f]{40}$/) },
      ]);
      // A later look, with it still not open, removes nothing either.
      expect(yield* mover.release(thread.id)).toContain("isn't open on new-box yet");
      expect(existsSync(cwd)).toBe(true);

      // Its agent starts, but finds no conversation there: the thread goes on in a new session
      // that says so, the folders go, and the conversation's files stay where they were.
      hostB.failing.open = false;
      hostB.failing.blind = true;
      const runtimes = yield* ThreadRuntimes;
      yield* runtimes.send(thread.id, { text: "carry on" });
      const opened = yield* eventually(
        "a session on the new machine",
        Effect.gen(function* () {
          const fake = yield* FakeAgentControl;
          return fake.sessions
            .slice(1)
            .find(
              (each) => each.options.threadId === thread.id && each.options.resumeId === undefined,
            );
        }),
      );
      const sent = yield* eventually(
        "the message on the new machine",
        Effect.sync(() => opened.sent.find((input) => input.text.endsWith("carry on"))),
      );
      expect(sent.text).toContain("this is a new session");
      expect((yield* store.getThread(thread.id)).relocated).toMatchObject({ session: "rebuilt" });
      yield* opened.completeTurn("on the new machine");
      yield* statusIs(thread.id, "idle");
      expect(yield* mover.release(thread.id)).toBeUndefined();
      expect(existsSync(cwd)).toBe(false);
      expect(existsSync(sessionFileOn(a, cwd, sessionId))).toBe(true);
      expect((yield* store.getThread(thread.id)).relocated?.sourceHeld).toBeUndefined();
      const there = join(cloneOn(b, remote.bare), ".worktrees", BRANCH);
      expect(readFileSync(join(there, "feature.ts"), "utf8")).toBe("export const feature = 1;\n");
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("from a machine that is gone, it comes back as its work was last kept", () =>
    Effect.gen(function* () {
      const { remote, a, b, hostA, hostB, mover } = yield* world({ goneAfterMs: 0 });
      const { thread, cwd, head } = yield* workedThread(a, remote.bare, hostA.hostId);
      const store = yield* ThreadStore;
      // The periodic keep reached the remote; what was written after it did not.
      const kept = yield* keepThreadWork(
        { hosts: yield* RemoteHosts },
        hostA.hostId,
        yield* store.getThread(thread.id),
      );
      expect(kept).toMatchObject([{ cwd, pushed: true }]);
      write(join(cwd, "feature.ts"), "export const feature = 2; // never kept\n");
      yield* hostA.end;

      const moved = yield* mover.move({ threadId: thread.id, to: hostB.hostId, source: "gone" });

      expect(moved).toMatchObject({ moved: true, session: "rebuilt" });
      expect(moved.folders).toMatchObject([{ kept: "lastKeep", savedAt: expect.any(Number) }]);
      const there = join(cloneOn(b, remote.bare), ".worktrees", BRANCH);
      expect(run(there, "rev-parse", "HEAD").trim()).toBe(head);
      expect(readFileSync(join(there, "feature.ts"), "utf8")).toBe("export const feature = 1;\n");
      expect((yield* store.getThread(thread.id)).relocated).toMatchObject({
        sourceGone: true,
        workSavedAt: expect.any(Number),
      });
      // Nothing was asked of the lost machine, and no session opens until the thread is sent to:
      // continuing is the caller's step. Its next message opens one on the new machine alone,
      // told when its work was last saved.
      expect(hostB.opened).toEqual([]);
      const runtimes = yield* ThreadRuntimes;
      yield* runtimes.send(thread.id, { text: "carry on" });
      const second = yield* sessionsOf(thread.id, 2);
      expect(hostB.opened).toEqual([{ threadId: thread.id, cwd: there }]);
      const sent = yield* eventually(
        "the message on the new machine",
        Effect.sync(() => second.sent.find((input) => input.text.endsWith("carry on"))),
      );
      expect(sent.text).toContain("was lost, so your work is as it was last saved");
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );
  it.live("a machine that hasn't dialled in since this Gram started isn't lost yet", () =>
    Effect.gen(function* () {
      // This Gram started just now: the machine's drop it remembers is older than that, and it may
      // have been there while this Gram was down.
      const { remote, a, b, hostA, hostB, mover } = yield* world({
        goneAfterMs: 300,
        startedAt: Date.now() + 60_000,
      });
      const { thread } = yield* workedThread(a, remote.bare, hostA.hostId);
      const before = yield* checkoutOf(thread.id);
      yield* keepThreadWork(
        { hosts: yield* RemoteHosts },
        hostA.hostId,
        yield* (yield* ThreadStore).getThread(thread.id),
      );
      yield* hostA.end;
      // A Gram that has run all along counts from when it saw the machine go.
      const all = makeWorkerMove({
        hosts: yield* RemoteHosts,
        store: yield* ThreadStore,
        runtimes: yield* ThreadRuntimes,
        goneAfterMs: 300,
      });
      const lost = () => all.move({ threadId: thread.id, to: hostB.hostId, source: "gone" });
      expect((yield* lost().pipe(Effect.flip)).message).toContain("Move it as lost in");
      yield* Effect.sleep("400 millis");

      // Long enough for it, not for a Gram that started since.
      const refused = yield* mover
        .move({ threadId: thread.id, to: hostB.hostId, source: "gone" })
        .pipe(Effect.flip);
      expect(refused.message).toContain("since this Gram started");
      expect(yield* checkoutOf(thread.id)).toEqual(before);
      expect(existsSync(join(b.home, "repos"))).toBe(false);

      const moved = yield* lost();
      expect(moved).toMatchObject({ moved: true, session: "rebuilt" });
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a stopped machine is started for a move, and is never taken as lost", () =>
    Effect.gen(function* () {
      const { remote, a, b, hostA, hostB, mover } = yield* world({ goneAfterMs: 0 });
      const { thread, sessionId, cwd } = yield* workedThread(a, remote.bare, hostA.hostId);
      const hosts = yield* RemoteHosts;
      // Stopped when idle, its disk kept, as this Gram stops a hosted machine.
      hosts.stops.stopped(hostA.hostId, [thread.id]);
      yield* hostA.end;

      const lost = yield* mover
        .move({ threadId: thread.id, to: hostB.hostId, source: "gone" })
        .pipe(Effect.flip);
      expect(lost.message).toContain("is stopped with its disk kept, so it isn't lost");
      expect(existsSync(join(b.home, "repos"))).toBe(false);

      // Moved as it is, the machine is wanted until it is back, and its work is kept then.
      const moving = yield* Effect.forkScoped(
        mover.move({ threadId: thread.id, to: hostB.hostId }),
      );
      yield* eventually(
        "the machine wanted",
        Effect.sync(() => hosts.stops.wanted(hostA.hostId)),
      );
      yield* startHost(a, remote.bare);
      const moved = yield* Fiber.join(moving);

      expect(moved).toMatchObject({ moved: true, session: "carried" });
      expect(moved.folders).toMatchObject([{ kept: "now" }]);
      const there = join(cloneOn(b, remote.bare), ".worktrees", BRANCH);
      expect(readFileSync(join(there, "feature.ts"), "utf8")).toBe("export const feature = 1;\n");
      expect(readFileSync(sessionFileOn(b, there, sessionId), "utf8")).toContain(
        "build the feature",
      );
      expect(hosts.stops.wanted(hostA.hostId)).toBe(false);
      expect(existsSync(cwd)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live(
    "a stopped machine that isn't started in time refuses the move, and may then be lost",
    () =>
      Effect.gen(function* () {
        const { remote, a, hostA, hostB, mover } = yield* world({
          goneAfterMs: 0,
          wakeWithinMs: 300,
        });
        const { thread } = yield* workedThread(a, remote.bare, hostA.hostId);
        // Its work was kept at the remote, as a stop keeps it.
        yield* keepThreadWork(
          { hosts: yield* RemoteHosts },
          hostA.hostId,
          yield* (yield* ThreadStore).getThread(thread.id),
        );
        (yield* RemoteHosts).stops.stopped(hostA.hostId, [thread.id]);
        yield* hostA.end;

        const live = yield* mover.move({ threadId: thread.id, to: hostB.hostId }).pipe(Effect.flip);
        expect(live.message).toContain("wasn't started within 1 minute.");
        const moved = yield* mover.move({ threadId: thread.id, to: hostB.hostId, source: "gone" });
        expect(moved).toMatchObject({ moved: true, sourceKept: expect.any(String) });
      }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live(
    "a move made before a session opened is owed on by the next, and paid when one does",
    () =>
      Effect.gen(function* () {
        const { remote, a, b, hostA, hostB, mover } = yield* world();
        const { thread, sessionId, cwd } = yield* workedThread(a, remote.bare, hostA.hostId);
        const store = yield* ThreadStore;

        // To the new machine, whose agent can't start: the old one holds its folder.
        hostB.failing.open = true;
        const first = yield* mover.move({ threadId: thread.id, to: hostB.hostId });
        expect(first.sourceKept).toContain("isn't open on new-box yet");
        yield* statusIs(thread.id, "error");
        const onB = (yield* checkoutOf(thread.id)).path;

        // A hand-over its machines' provider hasn't confirmed holds the next move back.
        yield* store.updateThread(thread.id, (t) => ({
          ...t,
          relocated: { ...t.relocated!, handOver: { machine: "old-box", branches: [] } },
        }));
        const held = yield* mover.move({ threadId: thread.id, to: hostA.hostId }).pipe(Effect.flip);
        expect(held.message).toContain("isn't settled yet");
        expect((yield* checkoutOf(thread.id)).path).toBe(onB);

        // Settled at the next ask, it moves back, owing both machines it left their folders.
        const back = yield* mover.move({
          threadId: thread.id,
          to: hostA.hostId,
          settle: (t) =>
            store
              .updateThread(t.id, (now) => {
                const { handOver: _done, ...rest } = now.relocated!;
                return { ...now, relocated: rest };
              })
              .pipe(Effect.asVoid, Effect.orDie),
        });
        // Its old folder there, an older copy holding its branch, was cleared for the work it
        // brings, and so was the older copy of its conversation, which would have refused the newer.
        expect(back).toMatchObject({ moved: true, session: "carried" });
        expect(yield* checkoutOf(thread.id)).toMatchObject({ hostId: hostA.hostId, path: cwd });
        expect(readFileSync(join(cwd, "feature.ts"), "utf8")).toBe("export const feature = 1;\n");
        expect(existsSync(join(cwd, "build", "out.js"))).toBe(false);
        yield* statusIs(thread.id, "idle");
        expect(yield* mover.release(thread.id)).toBeUndefined();

        // Its session opened back on the old machine: the new machine's folder and conversation
        // went, and the conversation it carries on in stays.
        expect(existsSync(onB)).toBe(false);
        expect(existsSync(sessionFileOn(b, onB, sessionId))).toBe(false);
        expect(readFileSync(sessionFileOn(a, cwd, sessionId), "utf8")).toContain(
          "build the feature",
        );
        const after = (yield* store.getThread(thread.id)).relocated;
        expect(after?.sourceHeld).toBeUndefined();
        expect(after?.earlierHeld).toBeUndefined();
      }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("a folder another thread works in is never removed for a move", () =>
    Effect.gen(function* () {
      const { remote, a, hostA, hostB, mover } = yield* world();
      const { thread, cwd } = yield* workedThread(a, remote.bare, hostA.hostId);
      const store = yield* ThreadStore;
      hostB.failing.open = true;
      yield* mover.move({ threadId: thread.id, to: hostB.hostId });
      // Someone opens a thread in the folder it left, before the old machine lets it go.
      const runtimes = yield* ThreadRuntimes;
      const other = yield* runtimes.create({
        projectRoot: cloneOn(a, remote.bare),
        checkout: { kind: "worktree", path: cwd, branch: BRANCH, hostId: hostA.hostId },
      } as never);
      expect((yield* store.getThread(other.id)).checkout.path).toBe(cwd);
      hostB.failing.open = false;
      yield* runtimes.send(thread.id, { text: "carry on" });
      yield* statusIs(thread.id, "running");

      expect(yield* mover.release(thread.id)).toBeUndefined();
      expect(readFileSync(join(cwd, "feature.ts"), "utf8")).toBe("export const feature = 1;\n");
      expect((yield* store.getThread(thread.id)).relocated?.sourceHeld).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );
});
