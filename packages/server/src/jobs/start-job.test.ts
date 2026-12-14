import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { spawn as startChild } from "node:child_process";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { hasGit } from "../git/test-repo.ts";
import { Orchestration } from "../orchestration/service.ts";
import { allSent, inServer, sentCount } from "../orchestration/service-kit.ts";
import {
  atAutonomy,
  completeTurn,
  makeWorld,
  openOrchestrator,
  spawn,
  waitReal,
  waitSent,
  withServer,
} from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { startProcess } from "./process.ts";

describe.skipIf(!hasGit || process.platform === "win32")("worker jobs", () => {
  it.effect(
    "runs a Codex transport job for 40 simulated minutes with no polling turns and wakes promptly on exit",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const { thread, workspaceId } = yield* openOrchestrator(world);
          const session = yield* atAutonomy(thread, "full", {
            workerMode: "bypassPermissions",
            workerModels: [{ agent: "codex", model: "fake-opus", default: true }],
          });
          const worker = yield* spawn(session, { feature: "nextest", model: "codex:fake-opus" });
          expect(worker.thread.model.agent).toBe("codex");
          const id = worker.thread.id;
          const registry = yield* AppToolRegistry;
          const tool = registry
            .forTransport(id, "worker")
            .find((t) => t.descriptor.name === "start_job")!;
          const server = createServer();
          const connected = new Promise<Socket>((resolve) => server.once("connection", resolve));
          yield* Effect.promise(
            () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
          );
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              server.close();
            }),
          );
          const address = server.address();
          if (!address || typeof address === "string") throw new Error("No port");
          const script = `require("node:net").connect(${address.port},"127.0.0.1").on("end",()=>{console.log("finished");process.exitCode=7}).resume();`;
          const command = `printf 'FOO=privateValue\\nhttps://localhost/?boot=privateValue\\n'; exec "${process.execPath}" -e '${script}'`;
          const started = yield* tool.run({
            command,
            label: "nextest",
            expectedMinutes: 40,
            logPath: "test.log",
          });
          expect(started).toMatchObject({ pid: expect.any(Number) });
          const socket = yield* Effect.promise(() => connected);
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              socket.destroy();
            }),
          );
          yield* completeTurn(worker.session);
          yield* TestClock.adjust("40 minutes");
          const ledger = yield* (yield* Orchestration).ledger(workspaceId);
          const row = ledger.features.flatMap((f) => f.workers).find((w) => w.threadId === id);
          expect(row?.waitingOnAutomation).toBe(true);
          expect(row?.quiet).toBeUndefined();
          expect(worker.session.sent).toHaveLength(1);
          expect(yield* allSent(id)).toHaveLength(1);
          const at = performance.now();
          socket.end();
          const woken = yield* sentCount(id, 2);
          expect(performance.now() - at).toBeLessThan(10000);
          expect(woken).toHaveLength(2);
          const notice = woken[1]!;
          expect(notice).toContain("code 7");
          expect(notice).toContain("2400 s");
          expect(notice).toContain("finished");
          const stored = yield* (yield* ThreadStore).getThread(id);
          expect(stored.jobs?.[0]).toMatchObject({ state: "exited", code: 7 });
          const log = readFileSync(join(worker.thread.checkout.path, "test.log"), "utf8");
          expect(log).toContain("finished");
          expect([JSON.stringify(stored.jobs), log, notice].join("")).not.toContain("privateValue");
        }),
      ),
  );

  it.effect("asks once in Auto and preserves the outward gate even in Bypass", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { session } = yield* openOrchestrator(world);
        const { thread } = yield* spawn(session, { feature: "approval" });
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const registry = yield* AppToolRegistry;
        const tool = registry
          .forTransport(thread.id, "worker")
          .find((t) => t.descriptor.name === "start_job")!;
        for (const [mode, command] of [
          ["auto", "echo test"],
          ["bypassPermissions", "gh pr merge 42"],
        ] as const) {
          yield* runtimes.updateThread(thread.id, (row) => ({ ...row, mode }));
          const asked = yield* tool
            .run({ command, label: "check" })
            .pipe(Effect.flip, Effect.forkScoped);
          const [card] = yield* waitReal(
            "approval",
            store.listRequests(thread.id).pipe(Effect.map((all) => all.length === 1 && all)),
          );
          yield* runtimes.respond(thread.id, card!.id, {
            kind: "approval",
            decision: "deny",
            scope: "once",
          });
          expect((yield* Fiber.join(asked)).approvalRequired).toBe(true);
          expect((yield* store.getThread(thread.id)).jobs).toBeUndefined();
        }
      }),
    ),
  );

  it.effect("recovers a running record as lost after restart without rerunning the command", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const id = yield* withServer(
        world,
        Effect.gen(function* () {
          const { session } = yield* openOrchestrator(world);
          const worker = yield* spawn(session, { feature: "restart" });
          yield* completeTurn(worker.session);
          yield* (yield* ThreadRuntimes).updateThread(worker.thread.id, (row) => ({
            ...row,
            jobs: [
              {
                id: "interrupted",
                label: "tests",
                state: "running",
                host: "local",
                startedAt: 0,
                tail: "partial",
              },
            ],
          }));
          return worker.thread.id;
        }),
      );
      yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const session = yield* waitSent(id, 1);
          expect(session.sent[0]?.text).toContain("interrupted");
          expect(session.sent[0]?.text).toContain("partial");
          expect((yield* store.getThread(id)).jobs?.[0]?.state).toBe("lost");
        }),
      );
    }),
  );

  it.effect("reports an adopted process disappearing as lost and bounds the tail", () =>
    Effect.gen(function* () {
      const { repo: root } = yield* makeWorld;
      const logPath = "adopted.log";
      writeFileSync(
        join(root, logPath),
        "oldest\n" + ("line " + "x".repeat(220) + "\n").repeat(100) + "last line",
      );
      const child = startChild("/bin/cat", [], { stdio: ["pipe", "ignore", "ignore"] });
      const exited = once(child, "exit");
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          child.stdin.end();
        }),
      );
      const adopted = yield* startProcess({ root, pid: child.pid!, logPath });
      child.stdin.end();
      yield* Effect.promise(() => exited);
      const result = yield* adopted.ended;
      expect(result.state).toBe("lost");
      expect(result.code).toBeUndefined();
      expect(result.tail).toContain("last line");
      expect(result.tail).not.toContain("oldest");
      expect(result.tail.length).toBeLessThanOrEqual(4096);
      expect(result.tail.split("\n").length).toBeLessThanOrEqual(20);
    }),
  );

  it.effect("refuses a missing pid, an escaping cwd and an existing log", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const root = world.repo;
      writeFileSync(join(root, "existing.log"), "keep");
      for (const args of [
        { pid: 2147483647, logPath: "existing.log" },
        { command: "true", cwd: ".." },
        { command: "true", logPath: "existing.log" },
      ]) {
        yield* startProcess({ root, ...args }).pipe(Effect.flip);
      }
      expect(readFileSync(join(root, "existing.log"), "utf8")).toBe("keep");
    }),
  );
});
