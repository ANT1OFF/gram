// Acceptance for moving a worker from one machine to another: its folder with what it hadn't
// committed, and its agent's own conversation, so it carries on there as the same thread; and
// what a move that is refused, or abandoned part way, leaves behind (nothing).
//
// Synthetic: the fake agent, real git against a bare remote on disk, two hosts on disks of their
// own speaking the host protocol over in-process streams, and each host's own sessions folder.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { describe, expect, it } from "@effect/vitest";
import {
  AgentUnavailable,
  HOST_PROTOCOL_VERSION,
  HostId,
  type ThreadId,
  type ThreadStatus,
} from "@gram/contracts";
import { type HostBusy, HostFailed, type HostFeature } from "@gram/contracts/host";
import { Proc, ProcLive, WorktreeError, Worktrees, WorktreesLive } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { hasGit, removeDir, run, tempDir, write } from "../git/test-repo.ts";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ServerConfig } from "../config.ts";
import { EventHub } from "../events/event-hub.ts";
import { encodeCwdExact } from "../orchestration/claude-project-path.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { AgentHosts } from "../runtime/agent-hosts.ts";
import { FakeAgentAdapter, FakeAgentControl, type FakeSession } from "../runtime/fake-agent.ts";
import { CheckoutService, TurnHooks } from "../runtime/hooks.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { UsageLimitReadings } from "../usage/limit-readings.ts";
import { makeAdmission } from "./admission.ts";
import { attachmentsOnHost, fileReadsOn } from "./file-reads.ts";
import { filesOn } from "./files.ts";
import { gitOn } from "./git.ts";
import { readHostConfig, writeJoined } from "./host-config.ts";
import { generateHostKey, hostIdOf } from "./machine-keys.ts";
import { memoryMachineStore } from "./paired-machines.ts";
import { HOST_FEATURES, HOST_SERVES, type HostService, serveHost } from "./protocol.ts";
import { RemoteHosts } from "./remote-hosts.ts";
import { cloneIdentityOf, reposOn } from "./repos.ts";
import { sessionCarryOn } from "./session-carry.ts";
import { sessionsOnHost } from "./sessions.ts";
import { keepThreadWork } from "./stop-resume.ts";
import { stopOn } from "./stop.ts";
import { terminalsOnHost } from "./terminals.ts";
import { streamPair } from "./test-stream.ts";
import { makeWorkerMove, type MovePlace } from "./worker-move.ts";
import { WorkerHosts } from "./worker-host.ts";

const ORIGIN = "https://gram.tailnet.ts.net";
const REMOTE = "https://git.example.test/acme/widgets.git";
const BRANCH = "feat-move";

/** The repository's remote: a bare repository on disk that `REMOTE` is rewritten to. */
const makeRemote = () => {
  const dir = tempDir();
  const seed = join(dir, "seed");
  mkdirSync(seed);
  run(seed, "init", "--quiet", "--initial-branch=main");
  run(seed, "config", "user.email", "test@example.test");
  run(seed, "config", "user.name", "Test");
  write(join(seed, "tracked.txt"), "as it began\n");
  write(join(seed, ".gitignore"), "build/\n");
  run(seed, "add", "-A");
  run(seed, "commit", "--quiet", "-m", "begin");
  const bare = join(dir, "widgets.git");
  run(dir, "init", "--bare", "--quiet", bare);
  run(seed, "push", "--quiet", bare, "HEAD:refs/heads/main");
  return { dir, bare };
};

/** A machine's disk: its host's own folder, where its clones go, and its agents' sessions folder. */
const makeDisk = (name: string) => {
  const dir = realpathSync(tempDir());
  const home = join(dir, "host");
  mkdirSync(home, { mode: 0o700 });
  return { name, dir, home, clone: join(home, "repos", "widgets"), claude: join(dir, "claude") };
};
type Disk = ReturnType<typeof makeDisk>;

/** The machine's clone of the repository, made the first time it is asked for, as a host makes one. */
const cloneOn = (disk: Disk, bare: string) => {
  if (!existsSync(disk.clone)) {
    mkdirSync(join(disk.home, "repos"), { recursive: true });
    run(disk.home, "clone", "--quiet", "--branch", "main", bare, disk.clone);
    run(disk.clone, "remote", "set-url", "origin", REMOTE);
    run(disk.clone, "config", `url.${bare}.insteadOf`, REMOTE);
    run(disk.clone, "config", "user.email", "test@example.test");
    run(disk.clone, "config", "user.name", "Test");
  }
  return realpathSync(disk.clone);
};

const sessionFileOn = (disk: Disk, cwd: string, sessionId: string) =>
  join(disk.claude, "projects", encodeCwdExact(cwd), `${sessionId}.jsonl`);

const joinMachine = (disk: Disk) =>
  Effect.gen(function* () {
    const hosts = yield* RemoteHosts;
    const key = generateHostKey();
    const code = new URLSearchParams(new URL(hosts.machines.mint(ORIGIN).url).hash.slice(1)).get(
      "code",
    )!;
    hosts.machines.join(ORIGIN, {
      code,
      name: disk.name,
      platform: "linux",
      publicKey: key.publicKey,
    });
    const id = hostIdOf(key.publicKey);
    hosts.machines.confirm(id);
    writeJoined(
      disk.home,
      { version: 1, origin: ORIGIN, hostId: id, name: disk.name },
      key.privateKeyPem,
    );
    return id;
  });

const eventually = <A, E, R>(label: string, check: Effect.Effect<A | undefined | false, E, R>) =>
  Effect.gen(function* () {
    for (let i = 0; i < 500; i++) {
      const value = yield* check;
      if (value !== undefined && value !== false) return value;
      yield* Effect.sleep("20 millis");
    }
    return yield* Effect.die(new Error(`timed out waiting for ${label}`));
  });

let pids = 7000;

/**
 * A host on `disk`: real git, the stop calls, the session carry over its own sessions folder, and
 * the fake agent, which here resumes a conversation only when its file is in that folder, as
 * Claude Code does. `failing.clone` makes its clone of the repository fail, and
 * `failing.restoresAfter` every folder it is asked to make after that many.
 */
const startHost = (
  disk: Disk,
  bare: string,
  options: { readonly features?: ReadonlyArray<HostFeature> } = {},
) =>
  Effect.gen(function* () {
    const remote = yield* RemoteHosts;
    const fake = yield* AgentHosts;
    const proc = yield* Proc;
    const worktrees = yield* Worktrees;
    const joined = readHostConfig(disk.home)!;
    const hostId = HostId.make(joined.hostId);
    const machine = remote.machines.get(hostId)!;
    const opened: Array<{
      readonly threadId: string;
      readonly cwd: string;
      readonly resumeId?: string;
    }> = [];
    const failing: {
      clone: boolean;
      restoresAfter: number | undefined;
      /** Its agent can't start a session. */
      open: boolean;
      /** Its agent finds no conversation, whatever files were placed. */
      blind: boolean;
    } = { clone: false, restoresAfter: undefined, open: false, blind: false };
    let restores = 0;
    const scope = yield* Scope.make();
    const ensure = () =>
      Effect.suspend(() =>
        failing.clone
          ? Effect.fail(
              new WorktreeError({
                reason: "failed",
                message: "the repository can't be reached from here",
                dirty: false,
              }),
            )
          : Effect.sync(() => ({ path: cloneOn(disk, bare) })),
      );
    const hasFile = (cwd: string, sessionId: string) =>
      existsSync(sessionFileOn(disk, existsSync(cwd) ? realpathSync(cwd) : cwd, sessionId));
    const service = yield* Effect.gen(function* () {
      const sessions = yield* sessionsOnHost(
        (kind) =>
          Effect.map(fake.get(kind), (agent) => ({
            ...agent,
            open: (open) =>
              Effect.suspend(() => {
                opened.push({
                  threadId: open.threadId,
                  cwd: open.cwd,
                  ...(open.resumeId === undefined ? {} : { resumeId: open.resumeId }),
                });
                if (failing.open)
                  return Effect.fail(
                    new AgentUnavailable({
                      agent: "claude",
                      message: "Claude Code isn't signed in",
                    }),
                  );
                return open.resumeId !== undefined &&
                  (failing.blind || !hasFile(open.cwd, open.resumeId))
                  ? Effect.fail(
                      new AgentUnavailable({
                        agent: "claude",
                        reason: "session-not-found",
                        message: `No conversation found with session ID: ${open.resumeId}`,
                      }),
                    )
                  : agent.open(open);
              }),
          })),
        () => Effect.die(new Error("no app tools in this test")),
      );
      const admission = makeAdmission();
      const busy = Effect.sync((): HostBusy => ({
        turns: sessions.busy(),
        terminals: 0,
        clones: 0,
        checks: 0,
      }));
      return {
        hello: {
          protocol: HOST_PROTOCOL_VERSION,
          hostId,
          capabilities: HOST_SERVES,
          features: options.features ?? HOST_FEATURES,
          platform: "linux",
          pid: pids++,
        },
        files: filesOn(proc),
        reads: fileReadsOn(proc),
        attachments: yield* attachmentsOnHost(mkdtempSync(join(tmpdir(), "gram-move-attached-"))),
        repos: { ...reposOn(proc, join(disk.home, "repos")), ensure },
        worktrees,
        git: gitOn(proc),
        terminals: yield* terminalsOnHost,
        sessions,
        sessionCarry: sessionCarryOn({
          claudeProjects: join(disk.claude, "projects"),
          codexSessions: () => undefined,
          staging: join(disk.home, "session-carry"),
        }),
        scan: Effect.succeed({ listening: new Map(), children: new Map() }),
        admission,
        stop: ((stop) => ({
          ...stop,
          restore: (request: Parameters<NonNullable<typeof stop.restore>>[0]) =>
            failing.restoresAfter !== undefined && restores++ >= failing.restoresAfter
              ? Effect.fail(new HostFailed({ message: "the disk is full" }))
              : stop.restore!(request),
        }))(stopOn({ proc, busy, admission, protocols: "file", ensure })),
      } satisfies HostService;
    }).pipe(Scope.provide(scope));
    const { host: hostEnd, control } = yield* streamPair.pipe(Scope.provide(scope));
    const serving = yield* Effect.forkIn(
      Effect.flatMap(NodeSocket.fromDuplex(Effect.succeed(hostEnd)), (socket) =>
        serveHost(socket, service),
      ),
      scope,
    );
    const socket = yield* NodeSocket.fromDuplex(Effect.succeed(control));
    yield* Effect.forkIn(remote.attach(remote.admit(machine, ORIGIN), socket), scope);
    yield* eventually(
      "the host online",
      remote.connection(hostId).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      ),
    );
    return {
      hostId,
      opened,
      failing,
      turns: () => service.sessions.busy(),
      end: Effect.gen(function* () {
        yield* Fiber.interrupt(serving);
        hostEnd.destroy();
        control.destroy();
        yield* Scope.close(scope, Exit.void);
        yield* eventually(
          "the host offline",
          remote.connection(hostId).pipe(
            Effect.as(false),
            Effect.orElseSucceed(() => true),
          ),
        );
      }),
    };
  });

const sessionsOf = (threadId: ThreadId, count: number) =>
  Effect.gen(function* () {
    const fake = yield* FakeAgentControl;
    return yield* eventually(
      `session ${count}`,
      Effect.sync((): FakeSession | undefined => {
        const mine = fake.sessions.filter((s) => s.options.threadId === threadId);
        return mine.length >= count ? mine[count - 1] : undefined;
      }),
    );
  });

const statusIs = (threadId: ThreadId, status: ThreadStatus) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    return yield* eventually(
      status,
      runtimes.status(threadId).pipe(Effect.map((now) => now === status)),
    );
  });

const testLayer = () => {
  const hosts = Layer.effect(
    WorkerHosts,
    Effect.gen(function* () {
      const base = yield* WorkerHosts;
      return WorkerHosts.of({
        ...base,
        placed: {
          ...base.placed,
          sessions: AgentHosts.of({
            get: (kind) =>
              Effect.map(base.placed.sessions.get(kind), (agent) => ({
                ...agent,
                open: (options) => {
                  const { appTools: _, ...rest } = options;
                  return agent.open(rest);
                },
              })),
          }),
        },
      });
    }),
  ).pipe(Layer.provide(WorkerHosts.layerLocalForTests));
  return AppToolRegistry.layer.pipe(
    Layer.provideMerge(ThreadRuntimes.layer),
    Layer.provideMerge(hosts),
    Layer.provideMerge(Layer.effect(RemoteHosts, RemoteHosts.make(memoryMachineStore()))),
    Layer.provideMerge(UsageLimitReadings.layer),
    Layer.provideMerge(EventHub.layer),
    Layer.provideMerge(ThreadStore.layerSqlite(":memory:")),
    Layer.provideMerge(FakeAgentAdapter),
    Layer.provideMerge(TurnHooks.layerNoop),
    Layer.provideMerge(CheckoutService.layerNoGit),
    Layer.provideMerge(ServerConfig.layer(TEST_CONFIG)),
    Layer.provideMerge(WorktreesLive.pipe(Layer.provideMerge(ProcLive))),
    Layer.orDie,
  );
};

/** Two machines joined to this Gram, their hosts started, and the remote they both clone. */
const world = (
  options: {
    readonly features?: ReadonlyArray<HostFeature>;
    /** How long a machine must have been away before it is taken as gone; the host's grace unless given. */
    readonly goneAfterMs?: number;
    readonly startedAt?: number;
    readonly wakeWithinMs?: number;
  } = {},
) =>
  Effect.gen(function* () {
    const remote = makeRemote();
    const a = makeDisk("old-box");
    const b = makeDisk("new-box");
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const dir of [remote.dir, a.dir, b.dir]) removeDir(dir);
      }),
    );
    const store = yield* ThreadStore;
    yield* joinMachine(a);
    yield* joinMachine(b);
    const hostA = yield* startHost(a, remote.bare);
    const hostB = yield* startHost(b, remote.bare, options);
    const mover = makeWorkerMove({
      hosts: yield* RemoteHosts,
      store,
      runtimes: yield* ThreadRuntimes,
      ...(options.goneAfterMs === undefined ? {} : { goneAfterMs: options.goneAfterMs }),
      ...(options.startedAt === undefined ? {} : { startedAt: options.startedAt }),
      ...(options.wakeWithinMs === undefined ? {} : { wakeWithinMs: options.wakeWithinMs }),
    });
    return { remote, a, b, hostA, hostB, mover };
  });

/**
 * A worker on the old machine, in a worktree of its clone on a branch of its own: one commit it
 * never pushed, a tracked file changed, a new file and an ignored one, and the conversation its
 * agent's CLI keeps there.
 */
const workedThread = (disk: Disk, bare: string, hostId: HostId) =>
  Effect.gen(function* () {
    const clone = cloneOn(disk, bare);
    const cwd = join(clone, ".worktrees", BRANCH);
    run(clone, "worktree", "add", "--quiet", "-b", BRANCH, cwd, "main");
    const runtimes = yield* ThreadRuntimes;
    const thread = yield* runtimes.create({
      projectRoot: clone,
      checkout: {
        kind: "worktree",
        path: cwd,
        branch: BRANCH,
        hostId,
        repoRoot: clone,
        cloneIdentity: cloneIdentityOf(REMOTE)!,
      },
      input: { text: "build the feature" },
    } as never);
    const first = yield* sessionsOf(thread.id, 1);
    yield* eventually(
      "the first send",
      Effect.sync(() => first.sent.length === 1),
    );
    write(join(cwd, "committed.txt"), "committed, never pushed\n");
    run(cwd, "add", "committed.txt");
    run(cwd, "commit", "--quiet", "-m", "a commit of its own");
    write(join(cwd, "tracked.txt"), "half done\n");
    write(join(cwd, "feature.ts"), "export const feature = 1;\n");
    write(join(cwd, "build", "out.js"), "built\n");
    yield* first.completeTurn("half way there");
    yield* statusIs(thread.id, "idle");
    const store = yield* ThreadStore;
    const sessionId = yield* eventually(
      "the conversation's id",
      store.getThread(thread.id).pipe(Effect.map((t) => t.agentSessionId)),
    );
    write(sessionFileOn(disk, cwd, sessionId), '{"type":"user","text":"build the feature"}\n');
    write(
      join(disk.claude, "projects", encodeCwdExact(cwd), sessionId, "subagents", "agent-1.jsonl"),
      '{"type":"assistant"}\n',
    );
    return { thread, first, sessionId, cwd, head: run(cwd, "rev-parse", "HEAD").trim() };
  });

const checkoutOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    return (yield* (yield* ThreadStore).getThread(threadId)).checkout;
  });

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
        { cwd, repoRoot: cloneOn(a, remote.bare) },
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
