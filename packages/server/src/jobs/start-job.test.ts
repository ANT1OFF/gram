import { describe, expect, it } from "@effect/vitest";
import { CENSOR, WorkerJob } from "@gram/contracts";
import * as Schema from "effect/Schema";
import { vi } from "vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { execFile, spawn as startChild } from "node:child_process";
import { once } from "node:events";
import { exitGate } from "./test-exit-gate.ts";
import { closeSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { realPathSync } from "@gram/git";
import { adoptableIdentity } from "./adoption.ts";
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
import { filterOutput, startProcess, scrubLine } from "./process.ts";

describe.skipIf(!hasGit || process.platform === "win32")("worker jobs", () => {
  it("filters proxy credentials at every chunk boundary without hiding ordinary output", () => {
    const env = {
      HTTPS_PROXY: "http://user:p%40ss@EXAMPLE.test:80",
      HTTP_PROXY: "*",
      ALL_PROXY: "abc",
      NO_PROXY: "localhost",
      no_proxy: "*",
      SSL_CERT_FILE: "/ca.pem",
    };
    const basic = Buffer.from("user:p@ss").toString("base64");
    const safe = "abc * http://localhost:3000 /ca.pem";
    const text = [
      env.HTTPS_PROXY,
      "http://user:p%40ss@example.test/",
      "user:p%40ss",
      "user:p@ss",
      "Proxy-Authorization: Basic " + basic,
      safe,
    ].join("\n");
    const bytes = Buffer.from(text);
    for (let split = 0; split <= bytes.length; split++) {
      const out: Buffer[] = [];
      const write = filterOutput(env, (chunk) => out.push(chunk));
      write(bytes.subarray(0, split));
      write(bytes.subarray(split), true);
      expect(Buffer.concat(out).toString()).toBe(
        "[redacted]\n[redacted]\n[redacted]\n[redacted]\nProxy-Authorization: Basic [redacted]\n" +
          safe,
      );
    }
  });

  it.effect(
    "passes only the host-provided egress proxy and CA settings and hides credentials",
    () =>
      Effect.gen(function* () {
        const { repo: root } = yield* makeWorld;
        const settings = {
          HTTP_PROXY: "http://plain.test:8000",
          HTTPS_PROXY: "http://user:private%21Value@secure.test",
          ALL_PROXY: "socks5://all.test",
          NO_PROXY: "localhost",
          http_proxy: "http://lower.test",
          https_proxy: "http://secure.test",
          all_proxy: "socks5://lower.test",
          no_proxy: "*",
          SSL_CERT_FILE: "/ca.pem",
          SSL_CERT_DIR: "/certs",
          NODE_EXTRA_CA_CERTS: "/extra.pem",
          REQUESTS_CA_BUNDLE: "/bundle.pem",
        };
        const excluded = [
          "UNLISTED_PROXY",
          "HTTPS_PROXY_TOKEN",
          "NODE_EXTRA_CA_CERTS_FILE",
          "ssl_cert_file",
        ];
        try {
          for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
          for (const name of excluded) vi.stubEnv(name, "unlisted");
          const command = [
            ...excluded.map((name) => `test -z "$${name}" || exit 1`),
            ...Object.entries(settings).map(
              ([name, value]) => `test "$${name}" = '${value}' || exit 2; echo "$${name}"`,
            ),
            "echo 'user:private!Value'",
            "echo 'http://localhost:3000'",
          ].join("\n");
          const child = yield* startProcess({ root, command, logPath: "network.log" });
          const result = yield* child.ended;
          expect(result.code).toBe(0);
          for (const output of [result.tail, readFileSync(join(root, "network.log"), "utf8")]) {
            expect(output).toContain("http://localhost:3000");
            expect(output).toContain("/ca.pem");
            expect(output).not.toContain("private");
            expect(output).not.toContain("plain.test");
          }
        } finally {
          vi.unstubAllEnvs();
        }
      }),
  );

  it.effect.each(["plain", "sensitive"] as const)(
    "runs a %s Codex transport job for 40 simulated minutes with no polling turns and wakes promptly on exit",
    (kind) =>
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
          const { port, connected } = yield* exitGate;
          const script = `require("node:net").connect(${port},"127.0.0.1").on("end",()=>{console.log("finished");process.exitCode=7}).resume();`;
          const diagnostics = [
            "FAIL packages/server/src/jobs/start-job.test.ts > waits for an exit",
            "packages/server/src/jobs/start-job.ts(12,3): error TS2345: Argument of type 'string' is not assignable",
            "    at run (/Users/someone/code/project/src/index.ts:10:5)",
            "error: tests failed, see https://example.com/run/1?view=errors",
            "cargo test -- --test-threads=1",
            "warning: unused variable token",
            "a=b",
          ].join("\n");
          const raw =
            "TEST_TOKEN=privateValue\nhttps://localhost/?boot=privateValue\n" + diagnostics + "\n";
          writeFileSync(join(worker.thread.checkout.path, "diagnostics.txt"), raw);
          const plain = `LC_ALL=C cat diagnostics.txt; exec "${process.execPath}" -e '${script}'`;
          const command = kind === "plain" ? plain : `TOKEN=privateValue\n${plain}`;
          const expected = kind === "plain" ? plain : `${CENSOR}\n${plain}`;
          const started = yield* tool.run({
            command,
            label: "nextest",
            expectedMinutes: 40,
            logPath: "test.log",
          });
          expect(started).toMatchObject({ pid: expect.any(Number) });
          const socket = yield* Effect.promise(() => connected);
          yield* completeTurn(worker.session);
          yield* TestClock.adjust("22 minutes");
          const store = yield* ThreadStore;
          const active = yield* waitReal(
            "live tail",
            store
              .getThread(id)
              .pipe(Effect.map((row) => row.jobs?.find((job) => job.tail.includes("a=b")))),
          );
          expect(active).toMatchObject({ state: "running", label: "nextest", expectedMinutes: 40 });
          const encoded = Schema.encodeSync(WorkerJob)(active);
          const decoded = Schema.decodeUnknownSync(WorkerJob)(encoded);
          expect(decoded.command).toBe(expected);
          expect(decoded.command).not.toContain("privateValue");
          expect(active.tail).toContain(diagnostics);
          expect(active.tail).not.toContain("privateValue");
          expect(yield* allSent(id)).toHaveLength(1);
          yield* TestClock.adjust("18 minutes");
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
          expect(stored.jobs?.[0]).toMatchObject({ state: "exited", code: 7, command: expected });
          const log = readFileSync(join(worker.thread.checkout.path, "test.log"), "utf8");
          expect(log).toContain("finished");
          expect(log).toBe(raw + "finished\n");
          expect(stored.jobs?.[0]?.tail).toContain(diagnostics);
          expect(notice).toContain(diagnostics);
          expect([JSON.stringify(stored.jobs), notice].join("")).not.toContain("privateValue");
          expect(notice).not.toContain("https://localhost/");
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

  it.effect.each(["running", "queued"] as const)(
    "recovers a %s record as lost after restart without rerunning the command",
    (state) =>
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
                  state,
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
      const child = startChild(
        "/bin/sh",
        ["-c", "exec 3<&0; /bin/cat <&3 >/dev/null & echo $!; wait"],
        { cwd: root, stdio: ["pipe", "pipe", "ignore"] },
      );
      const exited = once(child, "exit");
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          child.stdin.end();
        }),
      );
      const pid = yield* Effect.promise(
        () =>
          new Promise<number>((resolve) =>
            child.stdout.once("data", (bytes: Buffer) => resolve(Number(bytes.toString()))),
          ),
      );
      expect(pid).toBeGreaterThan(1);
      const adoption = {
        own: new Set([child.pid!]),
        excluded: new Set<number>(),
        otherCheckouts: [],
      };
      for (const blocked of [process.pid, process.ppid, child.pid!, pid]) {
        yield* startProcess({ root, pid: blocked, logPath }).pipe(Effect.flip);
      }
      yield* startProcess({
        root,
        pid,
        logPath,
        adoption: { ...adoption, excluded: new Set([pid]) },
      }).pipe(Effect.flip);
      yield* startProcess({
        root,
        pid,
        logPath,
        adoption: { ...adoption, own: new Set<number>(), excluded: new Set([child.pid!]) },
      }).pipe(Effect.flip);
      yield* startProcess({ root, pid, logPath: "../escape.log", adoption }).pipe(Effect.flip);
      const path = join(root, logPath);
      const fd = openSync(path, "a");
      yield* Effect.addFinalizer(() => Effect.sync(() => closeSync(fd)));
      const adopted = yield* startProcess({ root, pid, logPath, adoption });
      const preview: string[] = [];
      const live = yield* adopted.updates.pipe(
        Stream.runForEach((line) =>
          Effect.sync(() => {
            preview.push(line);
          }),
        ),
        Effect.forkScoped,
      );
      yield* waitReal(
        "initial preview",
        Effect.sync(() => preview[0]),
      );
      expect(preview[0]).toContain("line xxx");
      expect(preview[0]).not.toContain("last line");
      expect(preview[0]!.length).toBeLessThanOrEqual(4096);
      vi.stubEnv("HTTPS_PROXY", "http://worker:adopted%21secret@proxy.test");
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllEnvs()));
      writeFileSync(fd, "\nworker:adopted!secret\nlive update\n");
      yield* TestClock.adjust("6 seconds");
      yield* waitReal(
        "open descriptor update",
        Effect.sync(() => preview[1]),
      );
      expect(preview[1]).toContain("live update");
      expect(preview[1]).not.toContain("adopted!secret");
      renameSync(path, path + ".original");
      writeFileSync(path, "replacement output\n");
      yield* TestClock.adjust("10 seconds");
      expect(preview).toHaveLength(2);
      writeFileSync(fd, "original restored\n");
      renameSync(path + ".original", path);
      yield* TestClock.adjust("6 seconds");
      yield* waitReal(
        "original log restored",
        Effect.sync(() => preview[2]),
      );
      yield* Fiber.interrupt(live);
      expect(preview[2]).toContain("original restored");
      expect(preview.join("")).not.toContain("replacement output");
      child.stdin.end();
      yield* Effect.promise(() => exited);
      const result = yield* adopted.ended;
      expect(result.state).toBe("lost");
      expect(result.code).toBeUndefined();
      expect(result.tail).toContain("last line");
      expect(result.tail).not.toContain("adopted!secret");
      expect(result.tail).not.toContain("oldest");
      expect(result.tail.length).toBeLessThanOrEqual(4096);
      expect(result.tail.split("\n").length).toBeLessThanOrEqual(20);
    }),
  );

  it.effect("refuses an unrelated shell's child even when the shell belongs to PID 1", () =>
    Effect.gen(function* () {
      const { repo } = yield* makeWorld;
      const root = realPathSync(repo);
      const { port, connected } = yield* exitGate;
      const script = `require("node:net").connect(${port},"127.0.0.1").resume()`;
      const { stdout } = yield* Effect.tryPromise(() =>
        promisify(execFile)(
          "/bin/sh",
          [
            "-c",
            `( "$1" -e "$2" </dev/null >/dev/null 2>&1 & echo $!; exec >/dev/null 2>&1; wait ) </dev/null 2>/dev/null &`,
            "shell",
            process.execPath,
            script,
          ],
          { cwd: root },
        ),
      );
      const socket = yield* Effect.promise(() => connected);
      const pid = Number(stdout.trim());
      expect(pid).toBeGreaterThan(1);
      expect(yield* adoptableIdentity(pid, root)).toBeUndefined();
      socket.end();
    }),
  );

  it.effect("accepts a detached job only in its own unambiguous checkout", () =>
    Effect.gen(function* () {
      const { repo } = yield* makeWorld;
      const root = realPathSync(repo);
      const { port, connected } = yield* exitGate;
      const script = `require("node:net").connect(${port},"127.0.0.1").resume()`;
      const { stdout } = yield* Effect.tryPromise(() =>
        promisify(execFile)(
          "/bin/sh",
          [
            "-c",
            '"$1" -e "$2" </dev/null >/dev/null 2>&1 & echo $!',
            "detach",
            process.execPath,
            script,
          ],
          { cwd: root },
        ),
      );
      const socket = yield* Effect.promise(() => connected);
      const pid = Number(stdout.trim());
      expect(yield* adoptableIdentity(pid, join(root, "other"))).toBeUndefined();
      expect(
        yield* adoptableIdentity(pid, root, {
          own: new Set(),
          excluded: new Set(),
          otherCheckouts: [root],
        }),
      ).toBeUndefined();
      expect(
        yield* adoptableIdentity(pid, root, {
          own: new Set(),
          excluded: new Set([pid]),
          otherCheckouts: [],
        }),
      ).toBeUndefined();
      expect(yield* adoptableIdentity(pid, root)).toBeDefined();
      socket.end();
    }),
  );

  it.effect("does not keep activity on a refused Bypass adoption or reveal foreign PIDs", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { thread: root } = yield* openOrchestrator(world);
        const session = yield* atAutonomy(root, "full", { workerMode: "bypassPermissions" });
        const { thread } = yield* spawn(session, { feature: "refused-adoption" });
        const tool = (yield* AppToolRegistry)
          .forTransport(thread.id, "worker")
          .find((t) => t.descriptor.name === "start_job")!;
        const store = yield* ThreadStore;
        writeFileSync(join(thread.checkout.path, "mine.log"), "untouched");
        const errors = new Set<string>();
        for (const [pid, logPath] of [
          [process.pid, "../escape.log"],
          [process.pid, ".git/escape.log"],
          [process.pid, "mine.log"],
          [2147483647, "mine.log"],
        ] as const) {
          const error = yield* tool.run({ pid, logPath, label: "watch" }).pipe(Effect.flip);
          errors.add(error.message);
          const saved = yield* store.getThread(thread.id);
          expect(saved.jobs?.some((job) => job.state === "running")).not.toBe(true);
          expect(saved.jobs ?? []).toEqual([]);
          expect(yield* store.listRequests(thread.id)).toHaveLength(0);
        }
        expect(errors.size).toBe(1);
        const previous = {
          id: "old",
          label: "tests",
          host: "local",
          startedAt: 1,
          endedAt: 2,
          state: "exited" as const,
          code: 0,
          tail: "passed",
        };
        yield* (yield* ThreadRuntimes).updateThread(thread.id, (row) => ({
          ...row,
          jobs: [previous],
        }));
        yield* tool
          .run({ command: "true", label: "refused", logPath: "mine.log" })
          .pipe(Effect.flip);
        expect((yield* store.getThread(thread.id)).jobs).toEqual([previous]);
      }),
    ),
  );

  it("keeps tab-indented diagnostics but blocks Unicode separators and shell exports", () => {
    expect(scrubLine("\tat run (test.ts:2)")).toBe("  at run (test.ts:2)");
    for (const line of [
      "line\u2028next",
      "line\u2029next",
      'declare -x GH_PAT="privateValue"',
      "typeset -x MY_COOKIE=privateValue",
      "\tdeclare -x API_KEY=privateValue",
    ]) {
      expect(scrubLine(line)).toBe("[redacted]");
    }
  });

  it("scrubs credential-bearing URLs, secret assignments and token shapes", () => {
    for (const value of [
      "https://user:privateValue@example.com/path",
      "https://example.com/path?api_key=privateValue",
      "https://example.com/?access_token=privateValue",
      "https://example.com/?%62oot=privateValue",
      "export MY_SECRET=privateValue with spaces",
      "Bearer privateValue",
      "ghp_privateValue1234567890",
      "API_KEY=privateValue",
    ])
      expect(scrubLine(value)).not.toContain("privateValue");
  });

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
