// Whose words a thread holds that a task card of another thread started.
import { describe, expect, it } from "@effect/vitest";
import type { TaskChipData, TaskId, Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { ServerConfig } from "../../config.ts";
import { gitPlatformTest } from "../../git/platform.ts";
import { eventually, hasGit, makeRepo, removeDir, run, tempDir } from "../../git/test-repo.ts";
import { GitTurnHooksLive } from "../../git/turn-hooks.ts";
import { ServerCore } from "../../http/server.ts";
import { ThreadStore } from "../../persistence/thread-store.ts";
import { FakeAgentAdapter } from "../../runtime/fake-agent.ts";
import { threadHandlers } from "./threads.ts";
import { ActingPerson } from "../../embedding/person.ts";
import { makeDeviceTurns } from "../../device/turns.ts";
import {
  ADA,
  deviceKey,
  devicesOf,
  fakeDevice,
  ORIGIN,
  NUMBERS,
} from "../../device/device-tools.testing.ts";
import { TEST_CONFIG } from "../../runtime/test-harness.ts";

const TestLayer = ServerCore.pipe(
  Layer.provideMerge(FakeAgentAdapter),
  Layer.provideMerge(GitTurnHooksLive),
  Layer.provideMerge(gitPlatformTest()),
  Layer.provideMerge(ServerConfig.layer(TEST_CONFIG)),
  Layer.orDie,
);

/** A thread on a repo whose checkout has moved on from `main`, offering `chip`. */
const offering = (chip: Partial<TaskChipData>) =>
  Effect.gen(function* () {
    const dir = tempDir();
    yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(dir)));
    const repo = makeRepo(dir);
    run(repo, "switch", "-q", "-c", "feat/parent");
    fs.writeFileSync(nodePath.join(repo, "parent.txt"), "the parent's unmerged work\n");
    run(repo, "add", "-A");
    run(repo, "commit", "-qm", "parent work");

    const store = yield* ThreadStore;
    const project = yield* store.ensureProject({ root: repo, name: "repo" });
    const parent: Thread = {
      id: randomUUID() as ThreadId,
      projectId: project.id,
      title: "Parent",
      userNamed: true,
      model: { agent: "claude", model: "haiku" },
      mode: "acceptEdits",
      // Recorded when the thread was made; the session has switched branches since.
      checkout: { kind: "main", path: repo, branch: "main" },
      labels: [],
      pinned: false,
      parked: false,
      unread: false,
      createdAt: 0,
      lastActivityAt: 0,
    };
    yield* store.insertThread(parent);
    const task: TaskChipData = {
      id: randomUUID() as TaskId,
      title: "Follow up",
      prompt: "do the follow-up",
      status: "offered",
      ...chip,
    };
    yield* store.putTask(parent.id, "m-chip", task);
    return { repo, parent, task, head: run(repo, "rev-parse", "HEAD").trim() };
  });

/** Whether Ada, who clicked, may have the thread ask her computer with nobody there. */
const mayAsk = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* eventually("a turn", store.lastTurn(threadId).pipe(Effect.map((t) => t !== undefined)));
    const { device } = fakeDevice(deviceKey(), ADA, {}, ["read", "exec"], {
      apps: [NUMBERS],
      standing: true,
    });
    const turns = makeDeviceTurns({ devices: devicesOf([device]), origin: ORIGIN, store });
    return (yield* turns.standing(threadId)).turn !== undefined;
  });

describe.skipIf(!hasGit)("a thread started from another's task card", () => {
  it.live.each([
    ["everyone's words the other holds", ["u-bo", undefined], true, false],
    ["its person's alone, where the other holds no more", [ADA.id], false, true],
  ] as const)("holds %s", ([, people, unknown, may]) =>
    Effect.gen(function* () {
      const { parent, task } = yield* offering({ prompt: "Run the tests on the Mac." });
      const store = yield* ThreadStore;
      yield* store.addThreadWords(parent.id, { people });
      const handlers = yield* threadHandlers;
      const started = yield* handlers["task.accept"]({ threadId: parent.id, taskId: task.id }).pipe(
        Effect.provideService(ActingPerson, ADA.id),
      );
      expect(yield* mayAsk(started.id)).toBe(may);
      const words = yield* store.threadWords(started.id);
      expect(words.unknown).toBe(unknown);
      expect(words.people).toContain(ADA.id);
      expect(words.people.includes("u-bo")).toBe(unknown);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );
});
