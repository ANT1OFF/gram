import { execFile, spawn } from "node:child_process";
import { batchFileInvocation, isWindowsBatchFile } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
const CLOSE_CEILING_MS = 500;

export class CommandError extends Schema.TaggedError<CommandError>()("CommandError", {
  command: Schema.String,
  message: Schema.String,
}) {}

export interface CommandOutput {
  readonly stdout: string;
  /** Captured stderr when `captureStderr` is enabled. */
  readonly stderr?: string;
  /** `null` when the process was killed by a signal. */
  readonly exitCode: number | null;
}

const signalGroup = (pid: number, sig: NodeJS.Signals, fallback: () => void): void => {
  try {
    process.kill(-pid, sig);
  } catch {
    try {
      fallback();
    } catch (_alreadyExited) {}
  }
};

/**
 * Runs a command without a shell, except a Windows batch file (npm's `claude.cmd`), which Node only
 * runs through `cmd.exe`, with its arguments escaped. A non-zero exit is an output, not a failure;
 * spawn errors, stream overflow, and the timeout are failures. Interruption (including the timeout)
 * kills the child (and its process group/tree when `isolateSession` is set, escalating from SIGTERM
 * to SIGKILL after `killGraceMs` when configured).
 */
export const runCommand = (
  file: string,
  args: ReadonlyArray<string>,
  options: {
    readonly env?: Record<string, string>;
    readonly timeoutMs: number;
    /** Interactive login-shell probes must not take the desktop's controlling terminal. */
    readonly isolateSession?: boolean;
    /** Capture stderr (bounded by `maxBytes`) in `CommandOutput.stderr`. */
    readonly captureStderr?: boolean;
    /** Per-stream output byte cap; defaults to 16 MiB. */
    readonly maxBytes?: number;
    /** When > 0, send SIGTERM to the process group before escalating to SIGKILL after this grace period. */
    readonly killGraceMs?: number;
  },
): Effect.Effect<CommandOutput, CommandError> => {
  const command = [file, ...args].join(" ");
  const batch = process.platform === "win32" && isWindowsBatchFile(file);
  const invocation = batch ? batchFileInvocation(file, args) : { file, args };
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const useSpawn =
    (options.isolateSession === true && process.platform !== "win32") ||
    options.captureStderr === true ||
    options.maxBytes !== undefined ||
    options.killGraceMs !== undefined;

  return Effect.callback<CommandOutput, CommandError>((resume, signal) => {
    if (useSpawn) {
      const detach = process.platform !== "win32" && options.isolateSession === true;
      const child = spawn(invocation.file, [...invocation.args], {
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(batch ? { shell: true } : {}),
        ...(detach ? { detached: true } : {}),
        windowsHide: true,
        stdio: ["ignore", "pipe", options.captureStderr ? "pipe" : "ignore"],
      });
      const stdout = child.stdout;
      const stderr = child.stderr;
      if (stdout === null || (options.captureStderr && stderr === null)) {
        child.kill("SIGKILL");
        resume(Effect.fail(new CommandError({ command, message: "command stdio was not piped" })));
        return Effect.void;
      }

      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let outBytes = 0;
      let errBytes = 0;
      let settled = false;
      let closed = false;
      let killing: Promise<void> | undefined;
      let resolveClose: (() => void) | undefined;
      const closedPromise = new Promise<void>((resolve) => {
        resolveClose = resolve;
      });

      const finish = (effect: Effect.Effect<CommandOutput, CommandError>) => {
        if (settled) return;
        settled = true;
        resume(effect);
      };

      const killTree = (): Promise<void> => {
        if (killing !== undefined) return killing;
        killing = new Promise<void>((resolve) => {
          stdout.destroy();
          stderr?.destroy();
          const pid = child.pid;
          if (pid === undefined) {
            resolve();
            return;
          }
          if (closed) {
            if (detach) signalGroup(pid, "SIGKILL", () => {});
            resolve();
            return;
          }
          const graceMs = Math.max(0, options.killGraceMs ?? 0);
          let escalateTimer: ReturnType<typeof setTimeout> | undefined;
          const ceilingTimer = setTimeout(() => {
            if (detach) signalGroup(pid, "SIGKILL", () => child.kill("SIGKILL"));
            else {
              try {
                child.kill("SIGKILL");
              } catch (_alreadyExited) {}
            }
            resolve();
          }, graceMs + CLOSE_CEILING_MS);

          const done = () => {
            if (escalateTimer !== undefined) clearTimeout(escalateTimer);
            clearTimeout(ceilingTimer);
            if (detach) signalGroup(pid, "SIGKILL", () => {});
            resolve();
          };
          void closedPromise.then(done);

          if (process.platform === "win32") {
            execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => {
              if (!closed) {
                try {
                  child.kill();
                } catch (_alreadyExited) {}
              }
            });
          } else if (detach && graceMs > 0) {
            signalGroup(pid, "SIGTERM", () => child.kill("SIGTERM"));
            escalateTimer = setTimeout(() => {
              if (!closed) signalGroup(pid, "SIGKILL", () => child.kill("SIGKILL"));
            }, graceMs);
          } else if (detach) {
            signalGroup(pid, "SIGKILL", () => child.kill("SIGKILL"));
          } else if (graceMs > 0) {
            try {
              child.kill("SIGTERM");
            } catch (_alreadyExited) {}
            escalateTimer = setTimeout(() => {
              if (!closed) {
                try {
                  child.kill("SIGKILL");
                } catch (_alreadyExited) {}
              }
            }, graceMs);
          } else {
            try {
              child.kill("SIGKILL");
            } catch (_alreadyExited) {}
          }
        });
        return killing;
      };

      let overflowing = false;
      const overflow = (streamName: string) => {
        if (overflowing) return;
        overflowing = true;
        void killTree().finally(() => {
          finish(
            Effect.fail(
              new CommandError({
                command,
                message: `${streamName} exceeded ${maxBytes} bytes`,
              }),
            ),
          );
        });
      };

      stdout.on("data", (chunk: Buffer) => {
        outBytes += chunk.length;
        if (outBytes > maxBytes) {
          overflow("stdout");
          return;
        }
        outChunks.push(chunk);
      });
      stderr?.on("data", (chunk: Buffer) => {
        errBytes += chunk.length;
        if (errBytes > maxBytes) {
          overflow("stderr");
          return;
        }
        errChunks.push(chunk);
      });
      child.on("error", (error) => {
        closed = true;
        resolveClose?.();
        if (!overflowing)
          finish(Effect.fail(new CommandError({ command, message: error.message })));
      });
      child.on("close", (exitCode) => {
        closed = true;
        resolveClose?.();
        if (!overflowing) {
          finish(
            Effect.succeed({
              stdout: Buffer.concat(outChunks).toString("utf8"),
              ...(options.captureStderr
                ? { stderr: Buffer.concat(errChunks).toString("utf8") }
                : {}),
              exitCode,
            }),
          );
        }
      });
      signal.addEventListener(
        "abort",
        () => {
          void killTree();
        },
        { once: true },
      );
      return Effect.promise(killTree);
    }

    execFile(
      invocation.file,
      [...invocation.args],
      {
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(batch ? { shell: true } : {}),
        signal,
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: maxBytes,
      },
      (error, stdout) => {
        if (error === null) return resume(Effect.succeed({ stdout, exitCode: 0 }));
        if (typeof error.code === "number") {
          return resume(Effect.succeed({ stdout, exitCode: error.code }));
        }
        if (error.signal) return resume(Effect.succeed({ stdout, exitCode: null }));
        resume(Effect.fail(new CommandError({ command, message: error.message })));
      },
    );
  }).pipe(
    Effect.timeoutOrElse({
      duration: options.timeoutMs,
      orElse: () =>
        Effect.fail(
          new CommandError({ command, message: `timed out after ${options.timeoutMs} ms` }),
        ),
    }),
  );
};
