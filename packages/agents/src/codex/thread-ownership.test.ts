import { describe, expect, it } from "@effect/vitest";
import { ProfileId, ThreadId, type AgentUnavailable } from "@gram/contracts";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Deferred from "effect/Deferred";
import * as Redacted from "effect/Redacted";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Clock from "effect/Clock";
import * as TestClock from "effect/testing/TestClock";
import type { AgentSession } from "../host.ts";
import { GatewayKeyProvider } from "../gateway.ts";
import { CodexHost, CodexHostLayer } from "./session.ts";
import { CodexServers, CodexServersLive, type CodexServer } from "./servers.ts";
import type { CodexRpc } from "./rpc.ts";
import { makeThreadOwnership } from "./thread-ownership.ts";

const fixture = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gram-thread-owner-")));
  const binary = join(root, "codex"),
    shell = join(root, "shell");
  writeFileSync(
    binary,
    `#!${process.execPath}\n${readFileSync(new URL("../../fixtures/thread-ownership/codex-cli.cjs", import.meta.url), "utf8")}`,
  );
  const logPath = join(root, "protocol.jsonl");
  writeFileSync(logPath, "");
  const env = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: root,
    CODEX_HOME: root,
    GRAM_OWNER_LOG: logPath,
  };
  writeFileSync(
    shell,
    `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(
      `\0__SB_PROBE__\0${binary}\n\0__SB_ENV__\0${Object.entries(env)
        .map(([k, v]) => `${k}=${v}\0`)
        .join("")}`,
    )});`,
  );
  chmodSync(binary, 0o755);
  chmodSync(shell, 0o755);
  const keys = Layer.succeed(GatewayKeyProvider)({
    credentials: (id) =>
      Effect.succeed({
        profile: {
          id,
          name: "Invented gateway",
          baseURL: "https://gateway.example.invalid",
          keyRef: "invented",
          models: [],
        },
        key: Redacted.make("invented-key"),
      }),
  });
  return {
    root,
    binary,
    shell,
    keys,
    mode: (mode: string) => writeFileSync(join(root, "invented-close-mode"), mode),
    log: () =>
      readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(
          (line) =>
            JSON.parse(line) as {
              pid: number;
              home: string;
              msg: {
                method?: string;
                params?: { threadId?: string };
                released?: string;
                opened?: string;
              };
            },
        ),
  };
};
const identity = (session: AgentSession) =>
  session.events.pipe(
    Stream.filter((e) => e.type === "identity"),
    Stream.take(1),
    Stream.runCollect,
    Effect.map((events) => {
      const e = events[0];
      if (e?.type !== "identity") throw new Error("Missing invented identity");
      return e.agentSessionId;
    }),
  );
const closeScope = (scope: Scope.Closeable) => Scope.close(scope, Exit.void);
const sessionScope = Effect.acquireRelease(Scope.make(), closeScope);
const options = { threadId: ThreadId.make("invented-gram-thread"), cwd: "/invented/repo" };

const withHost = <A, E>(
  body: (
    f: ReturnType<typeof fixture>,
  ) => Effect.Effect<A, E, CodexHost | CodexServers | Scope.Scope>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(fixture),
    (f) =>
      body(f).pipe(
        Effect.scoped,
        Effect.provide(
          CodexHostLayer().pipe(
            Layer.provideMerge(
              CodexServersLive({
                binaryPath: f.binary,
                shell: f.shell,
                startupTimeoutMs: 2000,
                threadCloseTimeoutMs: 150,
                gatewayHome: () => Effect.succeed(join(f.root, "gateway-home")),
              }),
            ),
            Layer.provide(f.keys),
          ),
        ),
      ),
    (f) => Effect.sync(() => rmSync(f.root, { recursive: true, force: true })),
  );
const control = (server: CodexServer, action: string, id = "") =>
  server.rpc.request("thread/read", { threadId: `${action}:${id}` });
// A retired child stops only after its last held session closes. Subscribe before releasing it.
const releaseSibling = (server: CodexServer, scope: Scope.Closeable) =>
  Effect.gen(function* () {
    const exited = yield* Deferred.make<void>();
    yield* server.subscribe("retirement-exit-observer", {
      message: () => {},
      exit: () => Deferred.doneUnsafe(exited, Effect.void),
    });
    yield* closeScope(scope);
    yield* Deferred.await(exited).pipe(Effect.timeout("2 seconds"));
  });
const openSession = (resumeId?: string) =>
  Effect.gen(function* () {
    const scope = yield* sessionScope;
    const session = yield* (yield* CodexHost)
      .open({ ...options, ...(resumeId === undefined ? {} : { resumeId }) })
      .pipe(Effect.provideService(Scope.Scope, scope));
    return { scope, session, id: yield* identity(session) };
  });
const heldPair = Effect.gen(function* () {
  const first = yield* openSession();
  const sibling = yield* openSession();
  const servers = yield* CodexServers;
  const old = yield* servers.acquire(undefined, "user");
  return { first, sibling, old, servers };
});
const worker = (name: string) => ({
  ...options,
  threadId: ThreadId.make(`invented-worker-${name}`),
  audience: "worker" as const,
});
const plain = (name: string) => ({
  ...options,
  threadId: ThreadId.make(`invented-plain-${name}`),
  audience: "plain" as const,
});
const pidsOf = (f: ReturnType<typeof fixture>, method: string) =>
  f
    .log()
    .filter((row) => row.msg.method === method)
    .map((row) => row.pid);
const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Subscribes now, so the returned wait sees the server's exit even if it comes first. */
const exitOf = (server: CodexServer) =>
  Effect.gen(function* () {
    const exited = yield* Deferred.make<void>();
    yield* server.subscribe("exit-observer", {
      message: () => {},
      exit: () => {
        Deferred.doneUnsafe(exited, Effect.void);
      },
    });
    return Deferred.await(exited).pipe(Effect.timeout("5 seconds"));
  });
const refused = (effect: Effect.Effect<unknown, AgentUnavailable, Scope.Scope>, detail?: string) =>
  effect.pipe(
    Effect.scoped,
    Effect.flip,
    Effect.tap((error) =>
      Effect.sync(() => {
        expect(error.message).toContain("Resume was refused");
        if (detail !== undefined) expect(error.message).toContain(detail);
      }),
    ),
  );

// Actual CodexHostLayer + CodexServersLive + child stdio, never a mock ownership registry.
describe.skipIf(process.platform === "win32")("Codex provider thread ownership", () => {
  for (const mode of ["persistence-failure", "silent-persistence-failure"]) {
    it.live(`retains the writer fence after ${mode} emits thread/closed`, () =>
      withHost((f) =>
        Effect.gen(function* () {
          const host = yield* CodexHost;
          const { first, sibling, old, servers } = yield* heldPair;
          f.mode(mode);
          yield* servers.retire(undefined);
          yield* closeScope(first.scope);
          yield* control(old, "await-unsubscribe", first.id);
          yield* control(old, "barrier");
          // Matching close has arrived, but the invented shared recorder still owns its writer.
          expect(
            JSON.parse(readFileSync(join(f.root, `invented-writer-${first.id}.json`), "utf8")).pid,
          ).toBe(f.log().find((row) => row.msg.method === "thread/start")!.pid);
          yield* refused(
            host.open({ ...options, resumeId: first.id }),
            "thread/closed does not prove writer release",
          );
          expect(f.log().filter((row) => row.msg.method === "thread/resume")).toHaveLength(0);
          yield* sibling.session.send({
            text: "held sibling still works after failed persistence",
          });
          yield* releaseSibling(old, sibling.scope);
          expect(yield* identity(yield* host.open({ ...options, resumeId: first.id }))).toBe(
            first.id,
          );
        }),
      ),
    );
  }

  it.live("retains even normal close until owner exit while preserving its held sibling", () =>
    withHost((f) =>
      Effect.gen(function* () {
        const host = yield* CodexHost;
        const { first, sibling, old, servers } = yield* heldPair;
        yield* servers.retire(undefined);
        yield* closeScope(first.scope);
        yield* control(old, "await-unsubscribe", first.id);
        yield* control(old, "barrier");
        yield* refused(
          host.open({ ...options, resumeId: first.id }),
          "thread/closed does not prove writer release",
        );
        yield* sibling.session.send({ text: "still held" });
        yield* releaseSibling(old, sibling.scope);
        const resumed = yield* host.open({ ...options, resumeId: first.id });
        expect(yield* identity(resumed)).toBe(first.id);
        const log = f.log();
        const originalPid = log.find((row) => row.msg.method === "thread/start")!.pid;
        const close = log.findIndex((row) => row.msg.released === first.id);
        const reopen = log.findIndex(
          (row) => row.pid !== originalPid && row.msg.method === "thread/resume",
        );
        expect(close).toBeGreaterThan(-1);
        expect(reopen).toBeGreaterThan(close);
        expect(log.some((row) => row.pid === originalPid && row.msg.method === "turn/start")).toBe(
          true,
        );
      }),
    ),
  );

  for (const mode of ["delayed", "notLoaded", "notSubscribed", "unknown", "error", "no-reply"]) {
    it.live(`retains refusal after ${mode} unsubscribe even after a late matching close`, () =>
      withHost((f) =>
        Effect.gen(function* () {
          const host = yield* CodexHost;
          const { first, sibling, old, servers } = yield* heldPair;
          f.mode(mode);
          yield* servers.retire(undefined);
          yield* closeScope(first.scope);
          yield* control(old, "await-unsubscribe", first.id);
          const next = yield* servers.acquire(undefined, "user");
          yield* refused(host.open({ ...options, resumeId: first.id }));
          expect(f.log().filter((row) => row.msg.method === "thread/resume")).toHaveLength(0);
          yield* sibling.session.send({ text: "still held" });
          // An acknowledgement from another child or for another thread does not release this fence.
          yield* control(next, "stale", first.id);
          yield* control(old, "stale", "unrelated-thread");
          yield* refused(host.open({ ...options, resumeId: first.id }));
          yield* control(old, "close", first.id);
          yield* refused(
            host.open({ ...options, resumeId: first.id }),
            "thread/closed does not prove writer release",
          );
          yield* releaseSibling(old, sibling.scope);
          expect(yield* identity(yield* host.open({ ...options, resumeId: first.id }))).toBe(
            first.id,
          );
        }),
      ),
    );
  }

  it.live("a rested thread takes its next message while another thread stays at work", () =>
    withHost((f) =>
      Effect.gen(function* () {
        const host = yield* CodexHost;
        const restedScope = yield* sessionScope;
        const rested = yield* host
          .open(plain("rested"))
          .pipe(Effect.provideService(Scope.Scope, restedScope));
        const id = yield* identity(rested);
        const busy = yield* host.open(plain("busy"));
        const busyId = yield* identity(busy);
        yield* closeScope(restedScope);

        const resumed = yield* host.open({ ...plain("rested"), resumeId: id });
        expect(yield* identity(resumed)).toBe(id);
        yield* resumed.send({ text: "the next message" });
        yield* busy.send({ text: "still at work" });

        const log = f.log();
        const pidOf = (method: string, threadId: string) =>
          log.find((row) => row.msg.method === method && row.msg.params?.threadId === threadId)
            ?.pid;
        const openedBy = (threadId: string) => log.find((row) => row.msg.opened === threadId)?.pid;
        // The busy thread kept its app-server; the rested one's writer was gone before its resume.
        expect(pidOf("turn/start", busyId)).toBe(openedBy(busyId));
        expect(pidOf("thread/resume", id)).not.toBe(openedBy(id));
        expect(log.some((row) => row.msg.released === id)).toBe(true);
      }),
    ),
  );

  it.live("a rejected fork leaves no app-server of its own running", () =>
    withHost((f) =>
      Effect.gen(function* () {
        const host = yield* CodexHost;
        for (const attempt of ["one", "two", "three"]) {
          const error = yield* host
            .open({ ...plain(attempt), resumeId: "invented-missing", fork: true })
            .pipe(Effect.scoped, Effect.flip);
          expect(error.message).toContain("no rollout found");
        }
        const pids = new Set(pidsOf(f, "thread/fork"));
        expect(pids.size).toBe(3);
        expect([...pids].filter(isRunning)).toEqual([]);
      }),
    ),
  );

  it.live("a connector sign-in inside one thread reaches every open thread's app-server", () =>
    withHost((f) =>
      Effect.gen(function* () {
        const host = yield* CodexHost;
        const servers = yield* CodexServers;
        const id = yield* identity(yield* host.open(plain("signing-in")));
        const other = yield* host.open(plain("other"));
        yield* identity(other);
        const closedScope = yield* sessionScope;
        yield* host.open(plain("closed")).pipe(Effect.provideService(Scope.Scope, closedScope));
        yield* closeScope(closedScope);
        const signingIn = yield* servers.acquire(undefined, "user", plain("signing-in").threadId);
        yield* control(signingIn, "sign-in", id);

        const [first, second] = pidsOf(f, "thread/start");
        yield* Effect.sleep(10).pipe(
          Effect.repeat({ until: () => pidsOf(f, "config/mcpServer/reload").length >= 2 }),
          Effect.timeoutOption("1 second"),
        );
        expect(pidsOf(f, "config/mcpServer/reload").toSorted()).toEqual([first, second].toSorted());
        expect(pidsOf(f, "turn/interrupt")).toEqual([]);
        yield* other.send({ text: "still open" });
      }),
    ),
  );

  it.live("a connector sign-in leaves threads on another home alone", () =>
    withHost((f) =>
      Effect.gen(function* () {
        const host = yield* CodexHost;
        const servers = yield* CodexServers;
        yield* host.open({ ...plain("gateway"), codexHome: "gateway" });
        const id = yield* identity(yield* host.open(plain("signing-in")));
        const [, signingInPid] = pidsOf(f, "thread/start");
        const gateway = yield* servers.acquire(undefined, "gateway", plain("gateway").threadId);
        const signingIn = yield* servers.acquire(undefined, "user", plain("signing-in").threadId);
        yield* control(signingIn, "sign-in", id);
        yield* Effect.sleep(10).pipe(
          Effect.repeat({
            until: () => pidsOf(f, "config/mcpServer/reload").includes(signingInPid!),
          }),
          Effect.timeout("2 seconds"),
        );
        // Answered in order, so a reload sent to the gateway's app-server is in the log by now.
        yield* control(gateway, "barrier");
        expect(pidsOf(f, "config/mcpServer/reload")).toEqual([signingInPid]);
      }),
    ),
  );

  it.live("a cancelled wait for the previous app-server leaves no new one running", () =>
    withHost((f) =>
      Effect.gen(function* () {
        const host = yield* CodexHost;
        const { first, sibling } = yield* heldPair;
        const [ownerPid] = pidsOf(f, "thread/start");
        yield* closeScope(first.scope);
        const waiting = yield* Deferred.make<void>();
        const opening = yield* host
          .open({
            ...plain("restarted"),
            resumeId: first.id,
            waitForPreviousSession: {
              onWait: Deferred.succeed(waiting, undefined).pipe(Effect.asVoid),
            },
          })
          .pipe(Effect.scoped, Effect.forkScoped);
        yield* Deferred.await(waiting);
        yield* Fiber.interrupt(opening);
        const started = pidsOf(f, "initialize");
        expect(started).toHaveLength(2);
        expect(started.filter(isRunning)).toEqual([ownerPid]);
        yield* sibling.session.send({ text: "still held" });
      }),
    ),
  );

  it.live("counts multiple Gram scopes on one thread across retirement", () =>
    withHost((f) =>
      Effect.gen(function* () {
        const host = yield* CodexHost;
        const { first, sibling, old, servers } = yield* heldPair;
        const second = yield* openSession(first.id);
        yield* servers.retire(undefined);
        yield* closeScope(first.scope);
        yield* control(old, "barrier");
        expect(f.log().filter((row) => row.msg.method === "thread/unsubscribe")).toHaveLength(0);
        yield* refused(host.open({ ...options, resumeId: first.id }), "1 Gram scope");
        yield* second.session.send({ text: "same thread still held" });
        yield* closeScope(second.scope);
        yield* refused(host.open({ ...options, resumeId: first.id }));
        yield* releaseSibling(old, sibling.scope);
        expect(yield* identity(yield* host.open({ ...options, resumeId: first.id }))).toBe(
          first.id,
        );
        expect(
          f
            .log()
            .filter(
              (row) =>
                row.msg.method === "thread/unsubscribe" && row.msg.params?.threadId === first.id,
            ),
        ).toHaveLength(1);
      }),
    ),
  );

  it.live("ordinary close retires the exact child only after its last same-thread scope", () =>
    withHost((f) =>
      Effect.gen(function* () {
        const host = yield* CodexHost;
        const { first, sibling, old, servers } = yield* heldPair;
        const second = yield* openSession(first.id);
        yield* closeScope(first.scope);
        yield* control(old, "barrier");
        expect(yield* old.configCurrent).toBe(true);
        expect(f.log().filter((row) => row.msg.method === "thread/unsubscribe")).toHaveLength(0);
        yield* second.session.send({ text: "remaining same-thread scope works" });
        yield* closeScope(second.scope);
        yield* control(old, "await-unsubscribe", first.id);
        expect(yield* old.configCurrent).toBe(false);
        const replacement = yield* servers.acquire(undefined, "user");
        expect(replacement).not.toBe(old);
        yield* refused(host.open({ ...options, resumeId: first.id }));
        yield* sibling.session.send({ text: "held sibling survives ordinary retirement" });
        yield* releaseSibling(old, sibling.scope);
        expect(yield* replacement.configCurrent).toBe(true);
        expect(yield* identity(yield* host.open({ ...options, resumeId: first.id }))).toBe(
          first.id,
        );
        expect(
          f
            .log()
            .filter(
              (row) =>
                row.msg.method === "thread/unsubscribe" && row.msg.params?.threadId === first.id,
            ),
        ).toHaveLength(1);
      }),
    ),
  );

  it.live(
    "serializes concurrent replacement resumes across owner exit and shares their references",
    () =>
      withHost((f) =>
        Effect.gen(function* () {
          const { first, sibling, old, servers } = yield* heldPair;
          f.mode("delayed");
          yield* servers.retire(undefined);
          yield* closeScope(first.scope);
          yield* control(old, "await-unsubscribe", first.id);
          const host = yield* CodexHost;
          yield* control(old, "close", first.id);
          yield* Effect.all(
            [
              refused(host.open({ ...options, resumeId: first.id })),
              refused(host.open({ ...options, resumeId: first.id })),
            ],
            { concurrency: "unbounded" },
          );
          expect(f.log().filter((row) => row.msg.method === "thread/resume")).toHaveLength(0);
          const one = yield* Effect.forkScoped(openSession(first.id));
          const two = yield* Effect.forkScoped(openSession(first.id));
          yield* releaseSibling(old, sibling.scope);
          const a = yield* Fiber.join(one),
            b = yield* Fiber.join(two);
          expect(a.id).toBe(first.id);
          expect(b.id).toBe(first.id);
          const log = f.log();
          const closed = log.findIndex((row) => row.msg.released === first.id);
          expect(
            log.filter((row, index) => row.msg.method === "thread/resume" && index > closed),
          ).toHaveLength(2);
          const next = yield* servers.acquire(undefined, "user");
          yield* closeScope(a.scope);
          yield* control(next, "barrier");
          expect(
            f
              .log()
              .filter(
                (row) =>
                  row.msg.method === "thread/unsubscribe" && row.msg.params?.threadId === first.id,
              ),
          ).toHaveLength(1);
          yield* b.session.send({ text: "remaining reference" });
        }),
      ),
  );

  it.live("does not cancel pending provider unload by resuming on the same child", () =>
    withHost((f) =>
      Effect.gen(function* () {
        const host = yield* CodexHost;
        const { first, sibling, old, servers } = yield* heldPair;
        f.mode("delayed");
        // A close sent while still active is stale for the later close lifecycle.
        yield* control(old, "stale", first.id);
        yield* closeScope(first.scope);
        yield* control(old, "await-unsubscribe", first.id);
        yield* refused(host.open({ ...options, resumeId: first.id }));
        expect(f.log().filter((row) => row.msg.method === "thread/resume")).toHaveLength(0);
        yield* control(old, "close", first.id);
        yield* refused(host.open({ ...options, resumeId: first.id }));
        yield* servers.retire(undefined);
        yield* releaseSibling(old, sibling.scope);
        expect(yield* identity(yield* host.open({ ...options, resumeId: first.id }))).toBe(
          first.id,
        );
      }),
    ),
  );

  it.live("reserves a reference while resume is in flight so close cannot unsubscribe it", () =>
    withHost((f) =>
      Effect.gen(function* () {
        const { first, old } = yield* heldPair;
        yield* control(old, "hold-resume");
        const pending = yield* Effect.forkScoped(openSession(first.id));
        yield* control(old, "await-resume");
        yield* closeScope(first.scope);
        yield* control(old, "barrier");
        expect(f.log().filter((row) => row.msg.method === "thread/unsubscribe")).toHaveLength(0);
        yield* control(old, "release-resume");
        const resumed = yield* Fiber.join(pending);
        expect(resumed.id).toBe(first.id);
        yield* resumed.session.send({ text: "after concurrent close" });
        yield* closeScope(resumed.scope);
        yield* control(old, "await-unsubscribe", first.id);
        expect(
          f
            .log()
            .filter(
              (row) =>
                row.msg.method === "thread/unsubscribe" && row.msg.params?.threadId === first.id,
            ),
        ).toHaveLength(1);
      }),
    ),
  );

  it.live("owning child exit releases pending closures without a close notification", () =>
    withHost((f) =>
      Effect.gen(function* () {
        const host = yield* CodexHost;
        const { first, old, servers } = yield* heldPair;
        f.mode("no-reply");
        const exited = yield* Deferred.make<void>();
        yield* old.subscribe("exit-observer", {
          message: () => {},
          exit: () => {
            Deferred.doneUnsafe(exited, Effect.void);
          },
        });
        yield* servers.retire(undefined);
        yield* closeScope(first.scope);
        yield* control(old, "await-unsubscribe", first.id);
        yield* control(old, "exit").pipe(Effect.ignore);
        yield* Deferred.await(exited);
        expect(yield* identity(yield* host.open({ ...options, resumeId: first.id }))).toBe(
          first.id,
        );
      }),
    ),
  );

  it.live("observes child exit between the open reply and ownership/listener registration", () =>
    withHost(() =>
      Effect.gen(function* () {
        const servers = yield* CodexServers;
        const old = yield* servers.acquire(undefined, "user");
        const exited = yield* Deferred.make<void>();
        yield* old.subscribe("exit-observer", {
          message: () => {},
          exit: () => {
            Deferred.doneUnsafe(exited, Effect.void);
          },
        });
        let id = "";
        const result = yield* old
          .openThread(
            undefined,
            Effect.gen(function* () {
              const started = yield* old.rpc.request("thread/start", { cwd: options.cwd });
              id = started.thread.id;
              yield* control(old, "exit").pipe(Effect.ignore);
              yield* Deferred.await(exited);
              return started;
            }),
          )
          .pipe(Effect.flip);
        expect(result.message).toContain("exited during open");
        const lateExit = yield* Deferred.make<void>();
        yield* old.subscribe(id, {
          message: () => {},
          exit: () => {
            Deferred.doneUnsafe(lateExit, Effect.void);
          },
        });
        yield* Deferred.await(lateExit);
        expect(yield* identity(yield* (yield* CodexHost).open({ ...options, resumeId: id }))).toBe(
          id,
        );
      }),
    ),
  );

  it.live("keeps equal thread ids independent on separate physical homes", () =>
    withHost((f) =>
      Effect.gen(function* () {
        const host = yield* CodexHost;
        const { first, old } = yield* heldPair;
        f.mode("delayed");
        // Closing this scope retires its child; the held sibling keeps its writer alive.
        // Explicit retirement would also reset discovery and repeat the shell/version probes.
        yield* closeScope(first.scope);
        expect(yield* old.configCurrent).toBe(false);
        yield* control(old, "await-unsubscribe", first.id);
        const other = yield* host.open({ ...options, resumeId: first.id, codexHome: "gateway" });
        expect(yield* identity(other)).toBe(first.id);
        yield* other.send({ text: "independent home" });
        yield* refused(host.open({ ...options, resumeId: first.id, codexHome: "user" }));
        const resumeHomes = f
          .log()
          .filter((row) => row.msg.method === "thread/resume")
          .map((row) => row.home);
        expect(resumeHomes).toEqual([join(f.root, "gateway-home")]);
      }),
    ),
  );

  it.live("resolves a home alias before fencing another server identity", () =>
    withHost((f) =>
      Effect.gen(function* () {
        const host = yield* CodexHost;
        const { first } = yield* heldPair;
        symlinkSync(f.root, join(f.root, "gateway-home"));
        yield* refused(
          host.open({ ...options, resumeId: first.id, codexHome: "gateway" }),
          "Gram scope",
        );
        expect(f.log().filter((row) => row.msg.method === "thread/resume")).toHaveLength(0);
      }),
    ),
  );

  it.live(
    "owns a successfully opened thread even when post-open confinement validation fails",
    () =>
      withHost((f) =>
        Effect.gen(function* () {
          const host = yield* CodexHost;
          const { first, sibling, old, servers } = yield* heldPair;
          const failedScope = yield* sessionScope;
          const error = yield* host
            .open({ ...options, confineWrites: true })
            .pipe(Effect.provideService(Scope.Scope, failedScope), Effect.flip);
          expect(error.message).toContain("kept alpha on");
          const id = f
            .log()
            .filter((row) => row.msg.opened !== undefined)
            .at(-1)!.msg.opened!;
          yield* closeScope(failedScope);
          yield* control(old, "await-unsubscribe", id);
          yield* refused(host.open({ ...options, resumeId: id }));
          yield* servers.retire(undefined);
          yield* closeScope(first.scope);
          yield* releaseSibling(old, sibling.scope);
          expect(yield* identity(yield* host.open({ ...options, resumeId: id }))).toBe(id);
        }),
      ),
  );

  it.live(
    "an unsettled resume cannot use a close notification as proof that a later writer won't load",
    () =>
      withHost((f) =>
        Effect.gen(function* () {
          const host = yield* CodexHost;
          const { first, old, servers } = yield* heldPair;
          yield* control(old, "hold-resume");
          const clock = yield* TestClock.make();
          const opening = yield* host
            .open({ ...options, resumeId: first.id })
            .pipe(Effect.provideService(Clock.Clock, clock), Effect.flip, Effect.forkScoped);
          // The child has loaded its writer and withheld the reply. Advance only that timeout,
          // after the handshake, rather than spending two real seconds of the test's five.
          yield* control(old, "await-resume");
          yield* clock.adjust("2 seconds");
          const error = yield* Fiber.join(opening);
          expect(error.message).toContain("provider open gave no answer");
          yield* servers.retire(undefined);
          yield* closeScope(first.scope);
          // The failed open reserved a reference in its scope. Closing that scope must not weaken the fence.
          // Use a separate bounded scope for another unsettled open to exercise its cleanup explicitly.
          yield* control(old, "release-resume");
          const unknownScope = yield* sessionScope;
          yield* refused(
            host
              .open({ ...options, resumeId: first.id })
              .pipe(Effect.provideService(Scope.Scope, unknownScope)),
          );
          yield* closeScope(unknownScope);
          yield* control(old, "stale", first.id);
          yield* refused(host.open({ ...options, resumeId: first.id }));
          const exited = yield* Deferred.make<void>();
          yield* old.subscribe("exit-observer", {
            message: () => {},
            exit: () => {
              Deferred.doneUnsafe(exited, Effect.void);
            },
          });
          yield* control(old, "exit").pipe(Effect.ignore);
          yield* Deferred.await(exited);
          expect(yield* identity(yield* host.open({ ...options, resumeId: first.id }))).toBe(
            first.id,
          );
          expect(f.log().filter((row) => row.msg.method === "thread/resume")).toHaveLength(2);
        }),
      ),
  );

  it.live(
    "a new open with unknown identity retires its app-server and fences only resumes until it exits",
    () =>
      withHost(() =>
        Effect.gen(function* () {
          const host = yield* CodexHost;
          const { first, sibling, old } = yield* heldPair;
          yield* control(old, "hold-open");
          const error = yield* host.open(options).pipe(Effect.scoped, Effect.flip);
          expect(error.message).toContain("provider open gave no answer");
          expect(yield* old.configCurrent).toBe(false);
          // The provider names every new thread afresh, so the unnamed one can't be a new open's.
          expect(yield* identity(yield* host.open(options))).not.toBe("");
          // It could be the one being resumed, so a resume still waits for its app-server.
          yield* refused(host.open({ ...options, resumeId: first.id }), "unknown identity");
          yield* sibling.session.send({ text: "held sibling still works" });
          const exited = yield* Deferred.make<void>();
          yield* old.subscribe("exit-observer", {
            message: () => {},
            exit: () => {
              Deferred.doneUnsafe(exited, Effect.void);
            },
          });
          yield* closeScope(first.scope);
          yield* closeScope(sibling.scope);
          // Retired, it stops once its last session closes, and that exit lifts the fence.
          yield* Deferred.await(exited).pipe(Effect.timeout("5 seconds"));
          expect(yield* identity(yield* host.open({ ...options, resumeId: first.id }))).toBe(
            first.id,
          );
        }),
      ),
  );

  it.live(
    "a worker's own app-server stops when its open gets no answer or its session closes, blocking no other",
    () =>
      withHost((f) =>
        Effect.gen(function* () {
          const host = yield* CodexHost;
          const servers = yield* CodexServers;

          const doneScope = yield* sessionScope;
          const done = yield* host
            .open(worker("done"))
            .pipe(Effect.provideService(Scope.Scope, doneScope));
          yield* identity(done);
          const doneServer = yield* servers.acquire(
            undefined,
            "user",
            ThreadId.make("invented-worker-done"),
          );
          const doneExit = yield* exitOf(doneServer);

          const failing = yield* servers.acquire(
            undefined,
            "user",
            ThreadId.make("invented-worker-failing"),
          );
          const failingExit = yield* exitOf(failing);
          yield* control(failing, "hold-open");
          const error = yield* host.open(worker("failing")).pipe(Effect.scoped, Effect.flip);
          expect(error.message).toContain("provider open gave no answer");
          yield* failingExit;

          // Two new workers open side by side after it, each on its own app-server.
          const [one, two] = yield* Effect.all(
            [
              host.open(worker("one")).pipe(Effect.flatMap(identity)),
              host.open(worker("two")).pipe(Effect.flatMap(identity)),
            ],
            { concurrency: "unbounded" },
          );
          expect(one).not.toBe(two);
          const starts = f.log().filter((row) => row.msg.opened !== undefined);
          expect(new Set(starts.map((row) => row.pid)).size).toBe(starts.length);

          // A finished worker's session closing (as archiving it does) stops its app-server.
          yield* closeScope(doneScope);
          yield* doneExit;
        }),
      ),
  );

  it.live("does not share ownership across credential identities using the same home", () =>
    withHost((f) =>
      Effect.gen(function* () {
        const host = yield* CodexHost;
        const { first } = yield* heldPair;
        yield* refused(
          host.open({
            ...options,
            resumeId: first.id,
            codexHome: "user",
            model: {
              agent: "codex",
              model: "invented-model",
              profileId: ProfileId.make("invented-gateway"),
            },
          }),
          "Gram scope",
        );
        expect(f.log().filter((row) => row.msg.method === "thread/resume")).toHaveLength(0);
      }),
    ),
  );
});

const opened = (id: string) => Effect.succeed({ thread: { id } });
const standInChild = () =>
  spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
// The process ends, but nothing reports its exit to the registry, which still holds its fences.
const endUnnoticed = (child: ReturnType<typeof spawn>) =>
  Effect.callback<void>((resume) => {
    child.once("exit", () => resume(Effect.void));
    child.kill("SIGKILL");
  });
describe.skipIf(process.platform === "win32")(
  "Codex thread ownership with a vanished owner",
  () => {
    const quietRpc = { request: () => Effect.never } as unknown as CodexRpc;
    it.effect("takes over a thread whose owning app-server process is gone", () =>
      Effect.gen(function* () {
        const run = yield* FiberSet.makeRuntime();
        const ownership = makeThreadOwnership(150, 2000, (effect) => {
          run(effect);
        });
        const child = standInChild();
        const stale = ownership.owner("/invented/home", quietRpc, child.pid, () => {});
        yield* stale.open("invented-thread", opened("invented-thread"));
        yield* endUnnoticed(child);
        const next = ownership.owner("/invented/home", quietRpc, process.pid, () => {});
        const started = yield* next.open("invented-thread", opened("invented-thread"));
        expect(started.thread.id).toBe("invented-thread");
      }).pipe(Effect.scoped),
    );

    it.live("drops an unknown-identity fence whose owning process ended unnoticed", () =>
      Effect.gen(function* () {
        const run = yield* FiberSet.makeRuntime();
        const ownership = makeThreadOwnership(150, 100, (effect) => {
          run(effect);
        });
        const child = standInChild();
        const stale = ownership.owner("/invented/home", quietRpc, child.pid, () => {});
        const unanswered = yield* stale
          .open(undefined, Effect.never as Effect.Effect<{ thread: { id: string } }>)
          .pipe(Effect.scoped, Effect.flip);
        expect(unanswered.message).toContain("provider open gave no answer");
        const next = ownership.owner("/invented/home", quietRpc, process.pid, () => {});
        const fresh = yield* next.open(undefined, opened("invented-new")).pipe(Effect.scoped);
        expect(fresh.thread.id).toBe("invented-new");
        const fenced = yield* next
          .open("invented-old", opened("invented-old"))
          .pipe(Effect.scoped, Effect.flip);
        expect(fenced.message).toContain("unknown identity");
        yield* endUnnoticed(child);
        const resumed = yield* next
          .open("invented-old", opened("invented-old"))
          .pipe(Effect.scoped);
        expect(resumed.thread.id).toBe("invented-old");
        expect(yield* next.open(undefined, opened("invented-newer")).pipe(Effect.scoped)).toEqual({
          thread: { id: "invented-newer" },
        });
      }),
    );
  },
);
