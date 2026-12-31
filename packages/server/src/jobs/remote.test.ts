import { describe, expect, it } from "@effect/vitest";
import { HostId, HostUnavailable, ThreadId } from "@gram/contracts";
import { HostFailed } from "@gram/contracts/host";
import * as Stream from "effect/Stream";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as Fiber from "effect/Fiber";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { folderGate } from "../host/folders.ts";
import { jobsOn, type HostJobsConnection } from "../host/jobs.ts";
import { sessionsOnHost } from "../host/sessions.ts";
import { scriptedAgent } from "../host/sessions.testing.ts";
import { exitGate } from "./test-exit-gate.ts";
import { remoteProcess } from "./remote.ts";

const hostId = HostId.make("m-build");
const threadId = ThreadId.make("worker");
const request = { id: randomUUID(), threadId, handle: "session", root: "/work", command: "true" };
const hello = {
  hostId,
  protocol: 1,
  capabilities: [],
  platform: "linux",
  pid: 42,
  bootId: "firstBoot",
  diskId: "sameDisk",
};
const gone = Effect.fail(new HostUnavailable({ hostId, message: "offline" }));

describe("a joined machine job", () => {
  it.effect("reopens the live tail after a redial and scrubs before publication", () =>
    Effect.gen(function* () {
      const left = yield* Deferred.make<void>();
      const done = yield* Deferred.make<void>();
      const first: HostJobsConnection = {
        start: () => Effect.succeed(42),
        wait: () => Deferred.await(left).pipe(Effect.andThen(gone)),
        tail: () => Stream.make("TEST_TOKEN=privateValue\nfirst"),
      };
      const next: HostJobsConnection = {
        start: () => Effect.die("must not replay"),
        wait: () =>
          Deferred.await(done).pipe(
            Effect.as({ state: "exited" as const, code: 0, tail: "complete" }),
          ),
        tail: (ref) => {
          expect(ref).toEqual({ id: request.id, threadId });
          return Stream.make("second");
        },
      };
      let jobs = first;
      const lines: string[] = [];
      const job = yield* remoteProcess(
        { get: () => Effect.succeed({ id: hostId, process: hello, jobs }) },
        hostId,
        request,
        () => () => {},
        (text) =>
          Effect.sync(() => {
            lines.push(text);
          }),
      );
      const result = yield* Effect.forkScoped(job.ended);
      yield* TestClock.adjust("1 second");
      expect(lines).toEqual(["[redacted]\nfirst"]);
      jobs = next;
      yield* Deferred.succeed(left, undefined);
      yield* TestClock.adjust("1 second");
      expect(lines).toEqual(["[redacted]\nfirst", "second"]);
      yield* Deferred.succeed(done, undefined);
      expect(yield* Fiber.join(result)).toMatchObject({
        state: "exited",
        code: 0,
        tail: "complete",
      });
    }),
  );
  it.effect.each(["disconnect", "refused", "lost"] as const)(
    "retains the last scrubbed preview across empty messages and host loss (%s)",
    (mode) =>
      Effect.gen(function* () {
        const end = yield* Deferred.make<void>();
        const jobs: HostJobsConnection = {
          start: () => Effect.succeed(42),
          wait: () =>
            Effect.gen(function* () {
              yield* Deferred.await(end);
              if (mode === "disconnect") return yield* gone;
              if (mode === "refused")
                return yield* Effect.fail(new HostFailed({ message: "unknown" }));
              return { state: "lost" as const, tail: "" };
            }),
          tail: () => Stream.make("early", "TEST_TOKEN=privateValue\nlast output", ""),
        };
        const lines: string[] = [];
        const job = yield* remoteProcess(
          { get: () => Effect.succeed({ id: hostId, process: hello, jobs }) },
          hostId,
          request,
          () => () => {},
          (text) =>
            Effect.sync(() => {
              lines.push(text);
            }),
        );
        const result = yield* Effect.forkScoped(job.ended);
        yield* TestClock.adjust("1 second");
        yield* Deferred.succeed(end, undefined);
        yield* TestClock.adjust("9 seconds");
        expect(yield* Fiber.join(result)).toEqual({
          state: "lost",
          tail: "[redacted]\nlast output",
        });
        expect(lines).toEqual(["early", "[redacted]\nlast output"]);
      }),
  );
  it.effect.each([true, false])(
    "reattaches without replay after a disconnect (lost start reply %s)",
    (lostAck) =>
      Effect.gen(function* () {
        let starts = 0;
        const first: HostJobsConnection = {
          start: () => {
            starts++;
            return lostAck ? gone : Effect.succeed(42);
          },
          wait: () => gone,
        };
        const next: HostJobsConnection = {
          start: () => Effect.die("must not replay"),
          wait: (wait) => {
            expect(wait).toEqual({ id: request.id, threadId });
            return Effect.succeed({
              state: "exited",
              code: 3,
              tail: "TEST_TOKEN=hidden\nFAIL src/remote.test.ts",
            });
          },
        };
        let jobs = first;
        let changed: (() => void) | undefined;
        const job = yield* remoteProcess(
          { get: () => Effect.succeed({ id: hostId, process: hello, jobs }) },
          hostId,
          request,
          (watch) => {
            changed = watch;
            return () => {
              changed = undefined;
            };
          },
        );
        const end = yield* Effect.forkScoped(job.ended);
        yield* TestClock.adjust("1 second");
        expect(changed).toBeDefined();
        jobs = next;
        changed!();
        expect(yield* Fiber.join(end)).toMatchObject({
          state: "exited",
          code: 3,
          tail: "[redacted]\nFAIL src/remote.test.ts",
        });
        expect(starts).toBe(1);
        expect(changed).toBeUndefined();
      }),
  );
  it.effect.each([{ bootId: "restarted" }, { diskId: "different" }])(
    "reports a replaced machine as lost (%o)",
    (replacement) =>
      Effect.gen(function* () {
        let first = true;
        const jobs = { start: () => Effect.succeed(42), wait: () => gone };
        const hosts = {
          get: () =>
            Effect.succeed(
              first
                ? { id: hostId, process: hello, jobs }
                : {
                    id: hostId,
                    process: { ...hello, ...replacement },
                    jobs: { ...jobs, wait: () => Effect.die("wrong host") },
                  },
            ),
        };
        const job = yield* remoteProcess(hosts, hostId, request, () => () => {});
        first = false;
        expect(yield* job.ended).toEqual({ state: "lost", tail: "" });
      }),
  );
  it.effect("reports a reclaimed machine as lost after the reconnect window", () =>
    Effect.gen(function* () {
      let online = true;
      const jobs = { start: () => Effect.succeed(42), wait: () => gone };
      const job = yield* remoteProcess(
        { get: () => (online ? Effect.succeed({ id: hostId, process: hello, jobs }) : gone) },
        hostId,
        request,
        () => () => {},
      );
      online = false;
      const end = yield* Effect.forkScoped(job.ended);
      yield* TestClock.adjust("8 seconds");
      expect(yield* Fiber.join(end)).toEqual({ state: "lost", tail: "" });
    }),
  );
  it.effect("refuses an old host and treats an unknown job as lost", () =>
    Effect.gen(function* () {
      expect(
        yield* Effect.flip(
          remoteProcess({ get: () => Effect.succeed({ id: hostId }) }, hostId, request, undefined),
        ),
      ).toBeInstanceOf(Error);
      const jobs = {
        start: () => Effect.succeed(42),
        wait: () => Effect.fail(new HostFailed({ message: "unknown" })),
      };
      const job = yield* remoteProcess(
        { get: () => Effect.succeed({ id: hostId, process: hello, jobs }) },
        hostId,
        request,
        undefined,
      );
      expect(yield* job.ended).toEqual({ state: "lost", tail: "" });
    }),
  );
  it.live("waits for an in-flight launch without blocking another launch until exit", () =>
    Effect.gen(function* () {
      if (process.platform === "win32") return;
      const root = realpathSync(mkdtempSync(join(tmpdir(), "gram-job-start-")));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => rmSync(root, { recursive: true, force: true })),
      );
      const gate = folderGate({
        home: root,
        hostHome: join(root, "host"),
        hostRepos: join(root, "repos"),
        agentHomes: [],
      });
      const agent = yield* scriptedAgent("claude", "host");
      const sessions = yield* sessionsOnHost(() => Effect.succeed(agent.host));
      yield* sessions.open({
        handle: request.handle,
        threadId,
        agent: "claude",
        cwd: root,
        audience: "worker",
      });
      const entered = yield* Deferred.make<void>();
      const proceed = yield* Deferred.make<void>();
      const jobs = yield* jobsOn(
        sessions,
        {
          ...gate,
          admit: (...args) =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(proceed)),
              Effect.andThen(gate.admit(...args)),
            ),
        },
        [],
      );
      const exit = yield* exitGate;
      const script = `require("node:net").connect(${exit.port},"127.0.0.1").on("end",()=>console.log("finished")).resume();`;
      const run = { ...request, root, command: `exec "${process.execPath}" -e '${script}'` };
      const start = yield* Effect.forkScoped(jobs.start(run));
      yield* Deferred.await(entered);
      const waiting = yield* Effect.forkScoped(jobs.wait(run), { startImmediately: true });
      expect(waiting.pollUnsafe()).toBeUndefined();
      yield* Deferred.succeed(proceed, undefined);
      expect(yield* Fiber.join(start)).toBeGreaterThan(0);
      expect(
        yield* Stream.runCollect(jobs.tail({ ...run, threadId: ThreadId.make("other") })),
      ).toEqual([]);
      const socket = yield* Effect.promise(() => exit.connected);
      const other = { ...request, root, id: randomUUID() };
      yield* jobs.start(other);
      expect(yield* jobs.wait(other)).toMatchObject({ state: "exited", code: 0 });
      expect(waiting.pollUnsafe()).toBeUndefined();
      socket.end();
      expect(yield* Fiber.join(waiting)).toMatchObject({
        state: "exited",
        code: 0,
        tail: "finished",
      });
    }).pipe(Effect.scoped),
  );
  it.live("starts a solo thread's command in its own checkout, and not a read-only session's", () =>
    Effect.gen(function* () {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "gram-solo-job-")));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => rmSync(root, { recursive: true, force: true })),
      );
      const gate = folderGate({
        home: root,
        hostHome: join(root, "host"),
        hostRepos: join(root, "repos"),
        agentHomes: [],
      });
      const agent = yield* scriptedAgent("claude", "host");
      const sessions = yield* sessionsOnHost(() => Effect.succeed(agent.host));
      const jobs = yield* jobsOn(sessions, gate, []);
      const solo = { threadId, agent: "claude", cwd: root, audience: "plain" } as const;
      const run = (handle: string) => ({ ...request, id: randomUUID(), root, handle });
      yield* sessions.open({ ...solo, handle: "solo" });
      const own = run("solo");
      yield* jobs.start(own);
      expect(yield* jobs.wait(own)).toMatchObject({ state: "exited", code: 0 });

      const confined = { threadId: ThreadId.make("confined"), handle: "confined" };
      const lead = { threadId: ThreadId.make("lead"), handle: "lead" };
      yield* sessions.open({ ...solo, ...confined, confineWrites: true });
      yield* sessions.open({ ...solo, ...lead, audience: "orchestrator" });
      for (const refused of [
        { ...run("confined"), ...confined },
        { ...run("lead"), ...lead },
        { ...run("solo"), threadId: ThreadId.make("other") },
        { ...run("solo"), root: join(root, "repos") },
      ])
        expect(yield* Effect.flip(jobs.start(refused))).toBeInstanceOf(HostFailed);
      // Watching a process that already runs stays a worker's.
      const scope = (adopting: boolean) =>
        sessions.workerJobScope!("solo", threadId, root, adopting);
      yield* scope(false);
      expect(yield* Effect.flip(scope(true))).toBeInstanceOf(HostFailed);
    }).pipe(Effect.scoped),
  );
  it.live(
    "ties launch to the live worker and its checkout and retains only that worker's result",
    () =>
      Effect.gen(function* () {
        const home = realpathSync(mkdtempSync(join(tmpdir(), "gram-host-job-")));
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => rmSync(home, { recursive: true, force: true })),
        );
        const root = join(home, "checkout");
        const protectedFolder = join(root, "protected");
        mkdirSync(protectedFolder, { recursive: true });
        const gate = folderGate({
          home,
          hostHome: join(home, "host"),
          hostRepos: join(home, "repos"),
          agentHomes: [protectedFolder],
        });
        const agent = yield* scriptedAgent("claude", "host");
        const sessions = yield* sessionsOnHost(() => Effect.succeed(agent.host));
        const jobs = yield* jobsOn(sessions, gate, []);
        const { handle } = request;
        const other = ThreadId.make("other");
        const run = { ...request, root };
        yield* sessions.open({ handle, threadId, agent: "claude", cwd: root, audience: "worker" });
        for (const invalid of [
          { threadId: other },
          { handle: "stale" },
          { root: home },
          { cwd: protectedFolder },
          { logPath: "protected/output.log" },
          { cwd: ".." },
        ]) {
          expect(yield* Effect.flip(jobs.start({ ...run, ...invalid }))).toBeInstanceOf(HostFailed);
        }
        for (const invalid of [
          { threadId: other },
          { handle: "stale" },
          { root: home },
          { target: { kind: "fileExists" as const, path: "protected/result.txt" } },
          { target: { kind: "processExited" as const, pid: process.pid } },
        ]) {
          const observation = {
            root,
            handle,
            threadId,
            target: { kind: "fileExists" as const, path: "waiting" },
            ...invalid,
          };
          expect(yield* Effect.flip(jobs.observe(observation))).toBeInstanceOf(HostFailed);
        }
        expect(jobs.running()).toBe(0);
        if (process.platform !== "win32") {
          expect(yield* jobs.start(run)).toBeGreaterThan(0);
          expect(yield* Effect.flip(jobs.start(run))).toBeInstanceOf(HostFailed);
          expect(yield* Effect.flip(jobs.wait({ id: run.id, threadId: other }))).toBeInstanceOf(
            HostFailed,
          );
          yield* sessions.close(handle);
          expect(yield* jobs.wait(run)).toMatchObject({ state: "exited", code: 0 });
          expect(yield* Effect.flip(jobs.start({ ...run, id: randomUUID() }))).toBeInstanceOf(
            HostFailed,
          );
        }
      }).pipe(Effect.scoped),
  );
});
