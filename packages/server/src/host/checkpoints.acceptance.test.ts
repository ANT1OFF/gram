// A thread on another machine, branched and taken back: its files are saved around its turns and
// put back by that machine, over the host protocol.
//
// Synthetic: the fake agent, real git against a bare remote on disk, and a host on a disk of its
// own speaking the host protocol over in-process streams.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import type { Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { hasGit, run, write } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { filesOfPoint, prepareBranchPlace } from "../runtime/branch-place.ts";
import { makeThreadCreator } from "../runtime/create-in-checkout.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { restoreCheckpoints } from "../runtime/turn-files.ts";
import { HOST_FEATURES } from "./protocol.ts";
import {
  eventually,
  sessionFileOn,
  sessionsOf,
  statusIs,
  testLayer,
  workedThread,
  world,
} from "./worker-move.testing.ts";
import { WorkerHosts } from "./worker-host.ts";

const textOf = (cwd: string, name: string) => {
  const path = join(cwd, name);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
};

/** A second turn, which changes a file and commits it. */
const secondTurn = (thread: Thread, cwd: string) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const session = yield* sessionsOf(thread.id, 1);
    yield* runtimes.send(thread.id, { text: "now finish it" });
    yield* eventually(
      "the second ask",
      Effect.sync(() => session.sent.length === 2),
    );
    write(join(cwd, "tracked.txt"), "finished\n");
    write(join(cwd, "later.txt"), "later\n");
    run(cwd, "add", "-A");
    run(cwd, "commit", "--quiet", "-m", "finished");
    yield* session.completeTurn("all of it");
    yield* statusIs(thread.id, "idle");
  });

const placeFor = (threadId: ThreadId, messageId: string, branch: string) =>
  Effect.gen(function* () {
    const hosts = yield* WorkerHosts;
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const { prepare } = makeThreadCreator({ store, checkouts: hosts.placed.checkouts, runtimes });
    const point = yield* runtimes.branchPoint(threadId, messageId, undefined);
    return { point, place: yield* prepareBranchPlace({ hosts, store, prepare }, point, branch) };
  });

describe.skipIf(!hasGit)("a point of a thread on another machine", () => {
  it.live("is branched with its files and its session, in a worktree of that machine", () =>
    Effect.gen(function* () {
      const { remote, a, hostA } = yield* world();
      const { thread, sessionId, cwd, head } = yield* workedThread(a, remote.bare, hostA.hostId);
      yield* secondTurn(thread, cwd);
      const store = yield* ThreadStore;
      const runtimes = yield* ThreadRuntimes;
      const reply = (yield* store.listMessages(thread.id))[1]!;

      const { point, place } = yield* placeFor(thread.id, reply.id, "thread/one");
      expect(point.conversation).toBe("kept");
      expect(place.files).toBe("point");
      expect(place.checkout).toMatchObject({ hostId: hostA.hostId, branch: "thread/one" });
      const there = place.checkout.path;
      expect(there).not.toBe(cwd);
      // The commit it was at then, with what it hadn't committed, and nothing of the next turn.
      expect(run(there, "rev-parse", "HEAD").trim()).toBe(head);
      expect(textOf(there, "tracked.txt")).toBe("half done\n");
      expect(textOf(there, "feature.ts")).toBe("export const feature = 1;\n");
      expect(textOf(there, "later.txt")).toBeUndefined();
      expect(textOf(cwd, "tracked.txt")).toBe("finished\n");

      write(sessionFileOn(a, there, sessionId), "{}\n");
      const child = yield* runtimes.branch(point, {
        id: "thread-branched" as ThreadId,
        projectRoot: place.projectRoot,
        place: { checkout: place.checkout },
        files: place.files,
        input: { text: "another way" },
      });
      const session = yield* sessionsOf(child.id, 1);
      expect(session.options).toMatchObject({ cwd: there, resumeId: sessionId, fork: true });
      expect(hostA.opened.at(-1)).toEqual({
        threadId: child.id,
        cwd: there,
        resumeId: sessionId,
      });
      yield* eventually(
        "its first message",
        Effect.sync(() => session.sent.length === 1),
      );
      yield* session.completeTurn("done");
      yield* statusIs(child.id, "idle");
    }).pipe(Effect.provide(testLayer())),
  );

  it.live("is gone back to, with its files put back there", () =>
    Effect.gen(function* () {
      const { remote, a, hostA } = yield* world();
      const { thread, cwd } = yield* workedThread(a, remote.bare, hostA.hostId);
      yield* secondTurn(thread, cwd);
      const hosts = yield* WorkerHosts;
      const store = yield* ThreadStore;
      const runtimes = yield* ThreadRuntimes;
      const [, reply] = yield* store.listMessages(thread.id);

      const point = yield* runtimes.rewindPoint(thread.id, reply!.id);
      const saved = yield* filesOfPoint(hosts, point);
      expect(saved).toHaveLength(1);
      yield* runtimes.rewindTo(point, {
        put: restoreCheckpoints(hosts, saved!),
        back: Effect.void,
      });

      expect(textOf(cwd, "tracked.txt")).toBe("half done\n");
      expect(textOf(cwd, "later.txt")).toBeUndefined();
      // What git ignores is left as it is.
      expect(textOf(cwd, join("build", "out.js"))).toBe("built\n");
      expect((yield* store.listMessages(thread.id)).map(({ id }) => id).at(-1)).toBe(reply!.id);
      expect(yield* runtimes.status(thread.id)).toBe("cold");
    }).pipe(Effect.provide(testLayer())),
  );

  it.live("leaves no saved files on the machine once it is closed, with its worktree kept", () =>
    Effect.gen(function* () {
      const { remote, a, hostA } = yield* world();
      const { thread, cwd } = yield* workedThread(a, remote.bare, hostA.hostId);
      const runtimes = yield* ThreadRuntimes;
      const saved = () => run(cwd, "for-each-ref", "--format=%(refname)", "refs/gram/checkpoints/");
      yield* runtimes.filesSettled(thread.id);
      expect(saved()).toContain(thread.id);
      yield* runtimes.close(thread.id);
      expect(existsSync(cwd)).toBe(true);
      expect(saved()).toBe("");
    }).pipe(Effect.provide(testLayer())),
  );

  it.live("has no saved files where the machine's host is too old, and a branch says so", () =>
    Effect.gen(function* () {
      const { remote, b, hostB } = yield* world({
        features: HOST_FEATURES.filter((feature) => feature !== "checkpoints"),
      });
      const { thread, cwd } = yield* workedThread(b, remote.bare, hostB.hostId);
      yield* secondTurn(thread, cwd);
      const hosts = yield* WorkerHosts;
      const store = yield* ThreadStore;
      const runtimes = yield* ThreadRuntimes;
      const [, reply] = yield* store.listMessages(thread.id);

      const back = yield* runtimes.rewindPoint(thread.id, reply!.id);
      expect(yield* filesOfPoint(hosts, back)).toBeUndefined();
      const { place } = yield* placeFor(thread.id, reply!.id, "thread/two");
      expect(place.files).toBe("latest");
      // The branch as it is now, from the commit it never pushed.
      expect(textOf(place.checkout.path, "tracked.txt")).toBe("finished\n");
      yield* place.remove;
      expect(existsSync(place.checkout.path)).toBe(false);
    }).pipe(Effect.provide(testLayer())),
  );
});
