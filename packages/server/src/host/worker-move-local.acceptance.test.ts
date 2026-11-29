// Acceptance for moving a worker to and from this computer, the one Gram runs on: its folder
// with what it hadn't committed and its agent's own conversation go as they do between two other
// machines, through this computer's own git, its projects' clones and its CLI's sessions folder.
//
// Synthetic: the fake agent, real git against a bare remote on disk, one host on a disk of its
// own over in-process streams, and this computer as a third disk.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { LOCAL_HOST_ID } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { hasGit, removeDir, run, tempDir } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { cloneIdentityOf } from "./repos.ts";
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

describe.skipIf(!hasGit)("moving a worker to and from this computer", () => {
  it.live("from this computer it carries on on a hosted machine, and leaves nothing here", () =>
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
      // Once its session is open there, this computer holds nothing of it: not its folder, not its
      // conversation, and what git ignores went with the folder.
      expect(first.closed).toBe(true);
      expect(moved.sourceKept).toBeUndefined();
      expect(existsSync(cwd)).toBe(false);
      expect(existsSync(sessionFileOn(here, cwd, sessionId))).toBe(false);
      const second = yield* sessionsOf(thread.id, 2);
      expect(second.options).toMatchObject({ resumeId: sessionId, cwd: there });
      expect(hostB.opened).toEqual([{ threadId: thread.id, cwd: there, resumeId: sessionId }]);
    }).pipe(Effect.scoped, Effect.provide(testLayer())),
  );

  it.live("to this computer it lands in its project's own clone, with its conversation", () =>
    Effect.gen(function* () {
      const { remote, a, here, hostA, mover } = yield* world();
      const project = cloneOn(here, remote.bare);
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
      expect(now).toMatchObject({ path: landed, repoRoot: project, branch: BRANCH });
      expect(now.hostId).toBeUndefined();
      expect(run(landed, "rev-parse", "HEAD").trim()).toBe(head);
      expect(readFileSync(join(landed, "feature.ts"), "utf8")).toBe("export const feature = 1;\n");
      expect(readFileSync(sessionFileOn(here, landed, sessionId), "utf8")).toContain(
        "build the feature",
      );
      // The session opens here, on the same conversation, and the machine it left lets go.
      const second = yield* sessionsOf(thread.id, 2);
      expect(second.options).toMatchObject({ resumeId: sessionId, cwd: landed });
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
});
