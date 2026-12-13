import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { afterEach, describe, expect, it } from "vitest";

import { smokeCopilotRuntime } from "./copilot-runtime.ts";

const RUNTIME_EXITED_MS = 500;

/** Spawns as `spawn` does, then blocks until the runtime has had time to exit. */
const spawnThenWaitForExit = ((...args: Parameters<typeof spawn>) => {
  const child = spawn(...args);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RUNTIME_EXITED_MS);
  return child;
}) as typeof spawn;

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe.skipIf(process.platform === "win32")("the runtime's smoke test", () => {
  it("fails, without an uncaught error, a runtime that exits before the request is written", async () => {
    dir = mkdtempSync(join(tmpdir(), "gram-copilot-smoke-test-"));
    const runtime = join(dir, "runtime");
    writeFileSync(runtime, "#!/bin/sh\nexit 3\n");
    chmodSync(runtime, 0o755);

    const exit = await Effect.runPromiseExit(
      smokeCopilotRuntime(runtime, "1.0.123", spawnThenWaitForExit),
    );

    expect(Exit.isFailure(exit) && String(exit.cause)).toMatch(/didn't start: .*EPIPE/);
  });
});
