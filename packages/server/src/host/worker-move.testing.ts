import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import {
  AgentUnavailable,
  HOST_PROTOCOL_VERSION,
  HostId,
  type ThreadId,
  type ThreadStatus,
} from "@gram/contracts";
import { type HostBusy, HostFailed, type HostFeature } from "@gram/contracts/host";
import {
  Proc,
  ProcLive,
  WorktreeError,
  Worktrees,
  WorktreesLive,
  tryRealPathSync,
} from "@gram/git";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { copyRepo } from "../git/test-template.ts";
import { removeDir, run, tempDir, write } from "../git/test-repo.ts";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ServerConfig } from "../config.ts";
import { EventHub } from "../events/event-hub.ts";
import { encodeCwdExact } from "../orchestration/claude-project-path.ts";
import { clonedTestStore } from "../persistence/test-database.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { AgentHosts } from "../runtime/agent-hosts.ts";
import { FakeAgentAdapter, FakeAgentControl, type FakeSession } from "../runtime/fake-agent.ts";
import { CheckoutService, TurnHooks } from "../runtime/hooks.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { UsageLimitReadings } from "../usage/limit-readings.ts";
import { makeAdmission } from "./admission.ts";
import { checkpointsOn } from "./checkpoints.ts";
import { attachmentsOnHost, fileReadsOn } from "./file-reads.ts";
import { cloneWorktrees } from "./clone-worktrees.ts";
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
import { stopOn } from "./stop.ts";
import { terminalsOnHost } from "./terminals.ts";
import { streamPair } from "./test-stream.ts";
import { localMoveEnd } from "./move-end.ts";
import { makeWorkerMove } from "./worker-move.ts";
import { WorkerHosts } from "./worker-host.ts";

export const ORIGIN = "https://gram.tailnet.ts.net";
export const REMOTE = "https://git.example.test/acme/widgets.git";
export const BRANCH = "feat-move";

const copyRemote = copyRepo((dir) => {
  const seed = join(dir, "seed");
  mkdirSync(seed);
  run(seed, "init", "--quiet", "--initial-branch=main");
  write(join(seed, "tracked.txt"), "as it began\n");
  write(join(seed, ".gitignore"), "build/\n");
  run(seed, "add", "-A");
  run(
    seed,
    "-c",
    "user.email=test@example.test",
    "-c",
    "user.name=Test",
    "commit",
    "--quiet",
    "-m",
    "begin",
  );
  const bare = join(dir, "widgets.git");
  run(dir, "init", "--bare", "--quiet", bare);
  run(seed, "push", "--quiet", bare, "HEAD:refs/heads/main");
  return bare;
});

/** Each machine clones from this world's own remote on disk. */
export const makeRemote = () => {
  const dir = tempDir();
  return { dir, bare: copyRemote(dir) };
};

/** A machine's disk: its host's own folder, where its clones go, and its agents' sessions folder. */
export const makeDisk = (name: string) => {
  const dir = tryRealPathSync(tempDir())!;
  const home = join(dir, "host");
  mkdirSync(home, { mode: 0o700 });
  return { name, dir, home, clone: join(home, "repos", "widgets"), claude: join(dir, "claude") };
};
type Disk = ReturnType<typeof makeDisk>;

/** The machine's clone of the repository, made the first time it is asked for, as a host makes one. */
export const cloneOn = (disk: Disk, bare: string) => {
  if (!existsSync(disk.clone)) {
    mkdirSync(join(disk.home, "repos"), { recursive: true });
    run(
      disk.home,
      "-c",
      "protocol.allow=never",
      "-c",
      "protocol.file.allow=always",
      "clone",
      "--quiet",
      "--branch",
      "main",
      "-c",
      "user.email=test@example.test",
      "-c",
      "user.name=Test",
      "-c",
      `url.${bare}.insteadOf=${REMOTE}`,
      REMOTE,
      disk.clone,
    );
    write(join(disk.clone, ".git", "info", "exclude"), "/.worktrees/\n");
  }
  return tryRealPathSync(disk.clone)!;
};

export const sessionFileOn = (disk: Disk, cwd: string, sessionId: string) =>
  join(disk.claude, "projects", encodeCwdExact(cwd), `${sessionId}.jsonl`);

export const joinMachine = (disk: Disk) =>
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

export const eventually = <A, E, R>(
  label: string,
  check: Effect.Effect<A | undefined | false, E, R>,
) =>
  Effect.gen(function* () {
    for (let i = 0; i < 500; i++) {
      const value = yield* check;
      if (value !== undefined && value !== false) return value;
      yield* Effect.sleep("20 millis");
    }
    return yield* Effect.die(new Error(`timed out waiting for ${label}`));
  });

export let pids = 7000;

/**
 * A host on `disk`: real git, the stop calls, the session carry over its own sessions folder, and
 * the fake agent, which here resumes a conversation only when its file is in that folder, as
 * Claude Code does. `failing.clone` makes its clone of the repository fail, and
 * `failing.restoresAfter` every folder it is asked to make after that many.
 */
export const startHost = (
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
      existsSync(sessionFileOn(disk, tryRealPathSync(cwd) ?? cwd, sessionId));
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
        worktrees: cloneWorktrees(proc, worktrees),
        git: gitOn(proc),
        checkpoints: checkpointsOn(proc),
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

export const sessionsOf = (threadId: ThreadId, count: number) =>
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

export const statusIs = (threadId: ThreadId, status: ThreadStatus) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    return yield* eventually(
      status,
      runtimes.status(threadId).pipe(Effect.map((now) => now === status)),
    );
  });

export const testLayer = () => {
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
    Layer.provideMerge(clonedTestStore),
    Layer.provideMerge(FakeAgentAdapter),
    Layer.provideMerge(TurnHooks.layerNoop),
    Layer.provideMerge(CheckoutService.layerNoGit),
    Layer.provideMerge(ServerConfig.layer(TEST_CONFIG)),
    Layer.provideMerge(WorktreesLive.pipe(Layer.provideMerge(ProcLive))),
    Layer.orDie,
  );
};

/**
 * The worker-move acceptance tests' world: two machines joined to this Gram, their hosts on disks
 * of their own speaking the host protocol over in-process streams, the bare remote they both
 * clone, and this computer as a third disk (`here`), a move's end in the server.
 */
export const world = (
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
    const here = makeDisk("this computer");
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const dir of [remote.dir, a.dir, b.dir, here.dir]) removeDir(dir);
      }),
    );
    const store = yield* ThreadStore;
    yield* joinMachine(a);
    yield* joinMachine(b);
    const hostA = yield* startHost(a, remote.bare);
    const hostB = yield* startHost(b, remote.bare, options);
    const local = localMoveEnd({
      proc: yield* Proc,
      worktrees: yield* Worktrees,
      projects: store.listProjects.pipe(Effect.orElseSucceed(() => [])),
      dataDir: here.home,
      protocols: "file",
      roots: {
        claudeProjects: join(here.claude, "projects"),
        codexSessions: () => undefined,
        staging: join(here.home, "session-carry"),
      },
    });
    const mover = makeWorkerMove({
      hosts: yield* RemoteHosts,
      store,
      runtimes: yield* ThreadRuntimes,
      local,
      ...(options.goneAfterMs === undefined ? {} : { goneAfterMs: options.goneAfterMs }),
      ...(options.startedAt === undefined ? {} : { startedAt: options.startedAt }),
      ...(options.wakeWithinMs === undefined ? {} : { wakeWithinMs: options.wakeWithinMs }),
    });
    return { remote, a, b, here, hostA, hostB, mover, local };
  });

/**
 * A worker on the old machine, in a worktree of its clone on a branch of its own: one commit it
 * never pushed, a tracked file changed, a new file and an ignored one, and the conversation its
 * agent's CLI keeps there. `hostId` absent, on this computer, recording no repository as a folder
 * here doesn't; `projectRoot` is its project's folder, the disk's own clone unless given.
 */
export const workedThread = (
  disk: Disk,
  bare: string,
  hostId: HostId | undefined,
  projectRoot?: string,
) =>
  Effect.gen(function* () {
    const clone = cloneOn(disk, bare);
    const cwd = join(clone, ".worktrees", BRANCH);
    run(clone, "worktree", "add", "--quiet", "-b", BRANCH, cwd, "main");
    const runtimes = yield* ThreadRuntimes;
    const thread = yield* runtimes.create({
      projectRoot: projectRoot ?? clone,
      checkout: {
        kind: "worktree",
        path: cwd,
        branch: BRANCH,
        base: "main",
        branchMade: true,
        repoRoot: clone,
        ...(hostId === undefined ? {} : { hostId, cloneIdentity: cloneIdentityOf(REMOTE)! }),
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

export const checkoutOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    return (yield* (yield* ThreadStore).getThread(threadId)).checkout;
  });
