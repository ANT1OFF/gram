import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { expect, it, vi } from "vitest";
import { runCommand } from "./process.ts";

// BSD ps (macOS) has no `sid` keyword and reports `sess` as 0, so a session id is only readable on
// Linux. The process group is readable on both, and setsid() makes the probe its own group leader.
// Linux keeps the session check as well.
const psFields = process.platform === "linux" ? "pgid=,sid=" : "pgid=";

it.skipIf(process.platform === "win32")(
  "isolates login probes from the desktop terminal session",
  async () => {
    const [parentGroup, parentSession] = execFileSync(
      "ps",
      ["-o", psFields, "-p", String(process.pid)],
      {
        encoding: "utf8",
      },
    )
      .trim()
      .split(/\s+/)
      .map(Number);
    const output = await Effect.runPromise(
      runCommand("/bin/sh", ["-c", `echo $$; ps -o ${psFields} -p $$`], {
        env: { PATH: "/usr/bin:/bin" },
        timeoutMs: 3000,
        isolateSession: true,
      }),
    );
    expect(output.exitCode).toBe(0);
    expect(output.stdout.trim()).toMatch(/^\d+(\s+\d+)+$/);
    const [pid, probeGroup, probeSession] = output.stdout.trim().split(/\s+/).map(Number);
    expect(probeGroup).toBe(pid);
    expect(probeGroup).not.toBe(parentGroup);
    if (process.platform === "linux") {
      expect(probeSession).toBe(pid);
      expect(probeSession).not.toBe(parentSession);
    }
  },
);

it.skipIf(process.platform === "win32")(
  "kills a detached probe's background child when the probe times out",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "gram-probe-"));
    const pidFile = join(dir, "child");
    const script = `sleep 30 & echo $! > '${pidFile}'; echo READY`;
    const started = Date.now();
    try {
      // The background child holds stdout open, so the probe ends only by its timeout.
      const error = await Effect.runPromise(
        Effect.flip(
          runCommand("/bin/bash", ["-c", script], {
            env: { PATH: "/usr/bin:/bin" },
            timeoutMs: 1_000,
            isolateSession: true,
          }),
        ),
      );
      expect(error.message).toMatch(/timed out/);
      expect(Date.now() - started).toBeLessThan(5_000);
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      expect(Number.isInteger(pid)).toBe(true);
      // Gone, or a zombie a container's init hasn't reaped yet: either way no longer running.
      const running = () => {
        try {
          process.kill(pid, 0);
        } catch {
          return false;
        }
        if (process.platform !== "linux") return true;
        try {
          return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
        } catch {
          return false;
        }
      };
      await vi.waitFor(() => expect(running()).toBe(false), { timeout: 2_000, interval: 10 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

const isProcessRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform !== "linux") return true;
  try {
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
};

it.skipIf(process.platform === "win32")(
  "escalates from SIGTERM to SIGKILL and kills both a SIGTERM-trapping launcher and its descendant",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "gram-probe-tree-"));
    const launcherPidFile = join(dir, "launcher");
    const childPidFile = join(dir, "child");
    const script = [
      "trap '' TERM",
      `echo $$ > '${launcherPidFile}'`,
      `sleep 30 &`,
      `echo $! > '${childPidFile}'`,
      "echo 'err-marker' >&2",
      "while true; do sleep 1; done",
    ].join("\n");
    try {
      const error = await Effect.runPromise(
        Effect.flip(
          runCommand("/bin/bash", ["-c", script], {
            env: { PATH: "/usr/bin:/bin" },
            timeoutMs: 400,
            isolateSession: true,
            captureStderr: true,
            maxBytes: 512 * 1024,
            killGraceMs: 150,
          }),
        ),
      );
      expect(error.message).toMatch(/timed out/);
      const launcherPid = Number(readFileSync(launcherPidFile, "utf8").trim());
      const childPid = Number(readFileSync(childPidFile, "utf8").trim());
      expect(Number.isInteger(launcherPid)).toBe(true);
      expect(Number.isInteger(childPid)).toBe(true);
      await vi.waitFor(
        () => {
          expect(isProcessRunning(launcherPid)).toBe(false);
          expect(isProcessRunning(childPid)).toBe(false);
        },
        { timeout: 2_000, interval: 10 },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "kills launcher and descendant when the Effect fiber is interrupted (app shutdown)",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "gram-probe-shutdown-"));
    const launcherPidFile = join(dir, "launcher");
    const childPidFile = join(dir, "child");
    const script = [
      "trap '' TERM",
      `echo $$ > '${launcherPidFile}'`,
      "sleep 30 &",
      `echo $! > '${childPidFile}'`,
      "while true; do sleep 1; done",
    ].join("\n");
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const fiber = yield* Effect.forkScoped(
              runCommand("/bin/bash", ["-c", script], {
                env: { PATH: "/usr/bin:/bin" },
                timeoutMs: 30_000,
                isolateSession: true,
                captureStderr: true,
                maxBytes: 512 * 1024,
                killGraceMs: 100,
              }),
            );
            yield* Effect.promise(() =>
              vi.waitFor(
                () => {
                  expect(Number(readFileSync(launcherPidFile, "utf8").trim())).toBeGreaterThan(0);
                  expect(Number(readFileSync(childPidFile, "utf8").trim())).toBeGreaterThan(0);
                },
                { timeout: 2_000, interval: 10 },
              ),
            );
            yield* Fiber.interrupt(fiber);
          }),
        ),
      );
      const launcherPid = Number(readFileSync(launcherPidFile, "utf8").trim());
      const childPid = Number(readFileSync(childPidFile, "utf8").trim());
      await vi.waitFor(
        () => {
          expect(isProcessRunning(launcherPid)).toBe(false);
          expect(isProcessRunning(childPid)).toBe(false);
        },
        { timeout: 2_000, interval: 10 },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "captures bounded stderr and awaits process cleanup before rejecting on maxBytes overflow",
  async () => {
    const ok = await Effect.runPromise(
      runCommand("/bin/sh", ["-c", "printf out; printf err >&2; exit 2"], {
        env: { PATH: "/usr/bin:/bin" },
        timeoutMs: 3_000,
        isolateSession: true,
        captureStderr: true,
        maxBytes: 1024,
      }),
    );
    expect(ok).toEqual({ stdout: "out", stderr: "err", exitCode: 2 });

    const dir = mkdtempSync(join(tmpdir(), "gram-probe-overflow-"));
    const childPidFile = join(dir, "child");
    const script = [
      "sleep 30 &",
      `echo $! > '${childPidFile}'`,
      "head -c 4096 /dev/zero | tr '\\0' 'x' >&2",
      "sleep 30",
    ].join("\n");
    try {
      const overflow = await Effect.runPromise(
        Effect.flip(
          runCommand("/bin/sh", ["-c", script], {
            env: { PATH: "/usr/bin:/bin" },
            timeoutMs: 3_000,
            isolateSession: true,
            captureStderr: true,
            maxBytes: 512,
          }),
        ),
      );
      expect(overflow.message).toMatch(/stderr exceeded 512 bytes/);
      const childPid = Number(readFileSync(childPidFile, "utf8").trim());
      expect(Number.isInteger(childPid)).toBe(true);
      await vi.waitFor(() => expect(isProcessRunning(childPid)).toBe(false), {
        timeout: 2_000,
        interval: 10,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
