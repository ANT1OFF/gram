// A machine that never says where its mirror of the shared folder is holds nobody up: after a
// deadline the thread's places carry on with the folder here and no mirror path.
import { describe, expect, it } from "@effect/vitest";
import { HostId, type Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkerHost } from "../host/worker-host.ts";
import { sharedOnHost } from "./host-shared.ts";
import { boundedRound, ROUND_DEADLINE, sharedMirrors } from "./shared-mirrors.ts";
import { makeSharedFolders, SHARED_SYNC_EVERY, SHARED_OPEN_WAIT } from "./shared-folders.ts";

const REMOTE = HostId.make("machine-1");
const WS = WorkspaceId.make("ws-1");

describe("a thread's shared folder on a machine that stalls", () => {
  it.effect("is placed without the machine's mirror once the deadline passes", () =>
    Effect.gen(function* () {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "gram-shared-stall-")));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
      );
      const asked = yield* Deferred.make<void>();
      const host = {
        id: REMOTE,
        shared: { open: () => Effect.andThen(Deferred.succeed(asked, undefined), Effect.never) },
      } as unknown as WorkerHost;
      const folders = yield* makeSharedFolders(join(dir, "data"), {
        get: () => Effect.succeed(host),
      });
      const thread = {
        id: ThreadId.make("t-1"),
        workspaceId: WS,
        checkout: { kind: "worktree", path: "/work", hostId: REMOTE },
      } as unknown as Thread;
      const placing = yield* Effect.forkScoped(folders.placesOf(thread));
      yield* Deferred.await(asked);
      yield* Effect.yieldNow;
      yield* TestClock.adjust(SHARED_OPEN_WAIT);
      // Before this change it waited for the machine for ever, and so did the reads behind it.
      const places = yield* Fiber.join(placing);
      expect(places?.here).toBe(join(dir, "data", "shared", WS));
      expect(places?.there).toBeUndefined();
    }).pipe(Effect.scoped),
  );
});

it.effect("retries a stalled machine listing and sends what the last comparison missed", () => {
  const warnings: unknown[] = [];
  const logger = Logger.make(({ fiber }) => {
    warnings.push(fiber.getRef(References.CurrentLogAnnotations));
  });
  return Effect.gen(function* () {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "gram-shared-retry-")));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 })),
    );
    const plain = sharedOnHost(join(dir, "host"));
    const stalled = yield* Deferred.make<void>();
    const sent = yield* Deferred.make<void>();
    let lists = 0;
    const shared = {
      ...plain,
      list: (id: WorkspaceId) =>
        Effect.suspend(() => {
          lists++;
          if (lists === 2)
            return Effect.andThen(Deferred.succeed(stalled, undefined), Effect.never);
          return plain.list(id);
        }),
      read: (...args: Parameters<typeof plain.read>) =>
        plain.read(...args).pipe(Effect.tap(() => Deferred.succeed(sent, undefined))),
    };
    const folders = yield* makeSharedFolders(join(dir, "data"), {
      get: () => Effect.succeed({ id: REMOTE, shared } as unknown as WorkerHost),
    });
    const thread = {
      id: ThreadId.make("t-1"),
      role: "orchestrator",
      workspaceId: WS,
      checkout: { kind: "main", path: "/work", hostId: REMOTE },
    } as unknown as Thread;
    const home = yield* folders.forSession(thread);
    writeFileSync(join(home!, "new.txt"), "after the comparison");
    yield* TestClock.adjust(SHARED_SYNC_EVERY);
    yield* Deferred.await(stalled);
    expect(yield* folders.statusOf(thread)).toMatchObject({ owedUp: 0, checkedAt: 0 });
    yield* TestClock.adjust(ROUND_DEADLINE);
    yield* TestClock.adjust(SHARED_SYNC_EVERY);
    yield* Deferred.await(sent);
    expect(lists).toBe(3);
    expect(warnings).toContainEqual(
      expect.objectContaining({
        hostId: REMOTE,
        workspaceId: WS,
        step: expect.stringMatching(/^(host listing|both listings)$/),
      }),
    );
    const places = yield* folders.placesOf(thread);
    yield* places!.inStep;
    expect(readFileSync(join(places!.here, "new.txt"), "utf8")).toBe("after the comparison");
  }).pipe(Effect.scoped, Effect.provide(Logger.layer([logger])));
});

it.effect("lets a large file keep arriving while writes are completing", () =>
  Effect.gen(function* () {
    const transfer = yield* Effect.forkScoped(
      boundedRound(new Map(), REMOTE, WS, (progress) =>
        Effect.gen(function* () {
          progress.writes++;
          yield* Effect.sleep("1 minute");
          progress.writes++;
          yield* Effect.sleep("90 seconds");
          return "copied";
        }),
      ),
    );
    yield* TestClock.adjust("150 seconds");
    expect(yield* Fiber.join(transfer)).toBe("copied");
  }).pipe(Effect.scoped),
);

it.effect("starts comparing a previous mirror again when it comes back after five minutes", () =>
  Effect.gen(function* () {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "gram-shared-back-")));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 })),
    );
    const plain = sharedOnHost(join(dir, "host"));
    let online = true;
    let attempts = 0;
    const folders = yield* makeSharedFolders(join(dir, "data"), {
      get: () =>
        Effect.sync(() => {
          attempts++;
          return { id: REMOTE, shared: online ? plain : undefined } as unknown as WorkerHost;
        }),
    });
    const thread = {
      id: ThreadId.make("t-1"),
      workspaceId: WS,
      checkout: { kind: "main", path: "/work", hostId: REMOTE },
    } as unknown as Thread;
    yield* folders.forSession(thread);
    attempts = 0;
    online = false;
    yield* TestClock.adjust("6 minutes");
    expect(attempts).toBe(60);
    online = true;
    yield* folders.placesOf(thread);
    yield* TestClock.adjust(SHARED_SYNC_EVERY);
    expect(attempts).toBe(62);
  }).pipe(Effect.scoped),
);

it.effect("compares again, unasked, once a machine it had stopped comparing joins", () =>
  Effect.gen(function* () {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "gram-shared-joins-")));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 })),
    );
    const plain = sharedOnHost(join(dir, "host"));
    let online = true;
    let listed = yield* Deferred.make<void>();
    const shared = {
      ...plain,
      list: (id: WorkspaceId) =>
        Effect.suspend(() => Effect.andThen(Deferred.succeed(listed, undefined), plain.list(id))),
    };
    const folders = yield* makeSharedFolders(join(dir, "data"), {
      get: () =>
        Effect.sync(
          () => ({ id: REMOTE, shared: online ? shared : undefined }) as unknown as WorkerHost,
        ),
    });
    yield* folders.forSession({
      id: ThreadId.make("t-1"),
      workspaceId: WS,
      checkout: { kind: "main", path: "/work", hostId: REMOTE },
    } as unknown as Thread);
    online = false;
    yield* TestClock.adjust("6 minutes");
    yield* folders.compareBack;
    yield* TestClock.adjust("6 minutes");
    listed = yield* Deferred.make<void>();
    online = true;
    yield* folders.compareBack;
    yield* TestClock.adjust(SHARED_SYNC_EVERY);
    yield* Deferred.await(listed);
  }).pipe(Effect.scoped),
);

it.effect("allows longer comparisons per machine and workspace until one completes", () =>
  Effect.gen(function* () {
    let finish = false;
    const { round } = yield* sharedMirrors(new Map(), SHARED_SYNC_EVERY, () =>
      finish ? Effect.succeed({ cut: false, unsent: 0, completed: true as const }) : Effect.never,
    );
    const stall = (minutes: number, host = REMOTE, workspace = WS) =>
      Effect.gen(function* () {
        const timed = yield* Effect.forkScoped(
          round(host, workspace).pipe(Effect.andThen(Clock.currentTimeMillis)),
        );
        const start = yield* Clock.currentTimeMillis;
        yield* TestClock.adjust("15 minutes");
        expect((yield* Fiber.join(timed)) - start).toBe(minutes * 60_000);
      });
    yield* stall(2);
    yield* stall(2, HostId.make("other-machine"));
    yield* stall(2, REMOTE, WorkspaceId.make("other-workspace"));
    for (const minutes of [4, 8, 15, 15]) yield* stall(minutes);
    finish = true;
    yield* round(REMOTE, WS);
    finish = false;
    yield* stall(2);
  }).pipe(Effect.scoped),
);
