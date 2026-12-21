import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  beginChildShutdownCheck,
  followLaunchedAgent,
  notOrderlyExits,
  runningOwnedAgents,
  spawnServe,
  stopChild,
  stopOwnedAgentsForUpdate,
} from "./child-process.ts";
import { findLaunchedAgent } from "./launched-agent.ts";
import { startOpenCodeServer } from "./opencode/server.ts";

const ARGS = ["serve", "--port", "0"];
const LAUNCHERS = {
  "a plain script": '"$NODE" "$AGENT" "$@"\nexit $?\n',
  "a script that exits 0 on SIGTERM": 'trap "exit 0" TERM\n"$NODE" "$AGENT" "$@" &\nwait\n',
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.skipIf(process.platform === "win32")("an agent its launcher script leaves behind", () => {
  let dir = "";
  const started: number[] = [];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "launched-agent-"));
  });
  afterEach(() => {
    for (const pid of started.splice(0)) if (alive(pid)) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });

  /** An agent that, as OpenCode does, carries on when its input ends, and its launcher. */
  const write = (launcher: string, onTerm = "process.exit(0)") => {
    const agent = join(dir, "agent.cjs");
    const script = join(dir, "launcher");
    writeFileSync(
      agent,
      `const { spawn } = require("node:child_process");
       const { writeFileSync } = require("node:fs");
       process.on("SIGTERM", () => { ${onTerm} });
       const tool = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
       writeFileSync(${JSON.stringify(join(dir, "pids.tmp"))}, process.pid + " " + tool.pid);
       require("node:fs").renameSync(${JSON.stringify(join(dir, "pids.tmp"))}, ${JSON.stringify(join(dir, "pids"))});
       console.log("server listening on http://127.0.0.1:1");
       setInterval(() => {}, 1000);`,
    );
    writeFileSync(script, `#!/bin/sh\n${launcher}`, { mode: 0o755 });
    return { script, env: { ...process.env, NODE: process.execPath, AGENT: agent } };
  };
  const pids = async () => {
    await vi.waitFor(() => expect(existsSync(join(dir, "pids"))).toBe(true), 5_000);
    const [agent, tool] = readFileSync(join(dir, "pids"), "utf8").split(" ").map(Number);
    started.push(agent!, tool!);
    return { agent: agent!, tool: tool! };
  };
  const start = async (launcher: string, onTerm?: string) => {
    const { script, env } = write(launcher, onTerm);
    const child = spawnServe(script, ARGS, env);
    return { child, ...(await pids()) };
  };

  it.each(Object.entries(LAUNCHERS))(
    "ends it with %s, and nothing it runs",
    async (_, launcher) => {
      const { child, agent, tool } = await start(launcher);
      expect(await findLaunchedAgent(child.pid!, ARGS)).toMatchObject({ pid: agent });
      await followLaunchedAgent(child, ARGS);
      const orderly = beginChildShutdownCheck();
      await stopChild(child);
      expect(alive(agent)).toBe(false);
      expect(alive(tool)).toBe(true);
      expect(orderly()).toBe(true);
      expect(runningOwnedAgents()).toBe(0);
    },
  );

  it("finds none where the script became the agent", async () => {
    const { child, agent } = await start('exec "$NODE" "$AGENT" "$@"\n');
    expect(child.pid).toBe(agent);
    expect(await findLaunchedAgent(child.pid!, ARGS)).toBeUndefined();
    await stopChild(child);
    expect(alive(agent)).toBe(false);
  });

  it("ends it when the launcher goes by itself", async () => {
    const { child, agent } = await start(LAUNCHERS["a plain script"]);
    await followLaunchedAgent(child, ARGS);
    child.kill("SIGKILL");
    await vi.waitFor(() => expect(alive(agent)).toBe(false), 5_000);
  });

  it("waits for it in an update's stop, and refuses one that had to be forced", async () => {
    const { child, agent } = await start(LAUNCHERS["a plain script"], "");
    await followLaunchedAgent(child, ARGS);
    const orderly = beginChildShutdownCheck();
    const stopped = stopOwnedAgentsForUpdate(5_000, 300);
    await vi.waitFor(() => expect(child.signalCode).toBe("SIGTERM"));
    expect(runningOwnedAgents()).toBe(1);
    expect(await stopped).toBe(0);
    expect(alive(agent)).toBe(false);
    expect(orderly()).toBe(false);
    expect(notOrderlyExits()).toEqual([
      { kind: "serve", code: null, signal: "SIGTERM", forced: true },
    ]);
  });

  it("counts it as running when it outlasts an update's stop", async () => {
    const { child } = await start(LAUNCHERS["a plain script"], "");
    await followLaunchedAgent(child, ARGS);
    expect(await stopOwnedAgentsForUpdate(200, 1_000)).toBe(1);
    await vi.waitFor(() => expect(runningOwnedAgents()).toBe(0), 5_000);
  });

  it("is what stopping OpenCode does", async () => {
    const { script, env } = write(LAUNCHERS["a plain script"]);
    const server = await startOpenCodeServer({ binary: script, env });
    const { agent } = await pids();
    await server.stop();
    expect(alive(agent)).toBe(false);
  });
});
