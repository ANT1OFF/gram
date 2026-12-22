import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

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
import { endOnceSeen, findLaunchedAgent, pidExists, processLister } from "./launched-agent.ts";
import { startOpenCodeServer } from "./opencode/server.ts";

const ARGS = ["serve", "--port", "0"];
const LAUNCHERS = {
  "a plain script": '"$NODE" "$AGENT" "$@"\nexit $?\n',
  "a script that exits 0 on SIGTERM": 'trap "exit 0" TERM\n"$NODE" "$AGENT" "$@" &\nwait\n',
};

/** Not a process that exited and waits to be reaped, as a desktop's `systemd --user` does late. */
const alive = (pid: number) => {
  if (!pidExists(pid)) return false;
  const { status, stdout } = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], {
    encoding: "utf8",
  });
  return status === 0 ? !stdout.trim().startsWith("Z") : pidExists(pid);
};

const SYSTEM_PS = processLister.path;

describe.skipIf(process.platform === "win32")("an agent its launcher script leaves behind", () => {
  let dir = "";
  const started: number[] = [];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "launched-agent-"));
  });
  afterEach(() => {
    processLister.path = SYSTEM_PS;
    for (const pid of started.splice(0)) if (alive(pid)) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });

  const file = (name: string) => join(dir, name);

  /** Has Gram list processes through a `ps` that answers as told: as the system's, or not at all. */
  const listThrough = (first: "answer" | "fail once" | "fail" | "hang") => {
    writeFileSync(file("mode"), first);
    writeFileSync(file("reads"), "");
    writeFileSync(
      file("ps"),
      `#!/bin/sh
       echo read >> '${file("reads")}'
       case "$(cat '${file("mode")}')" in
         "fail once") printf answer > '${file("mode")}'; exit 1;;
         fail) exit 1;;
         hang) exec sleep 60;;
       esac
       exec '${SYSTEM_PS}' "$@"
`,
      { mode: 0o755 },
    );
    processLister.path = file("ps");
    return {
      mode: () => readFileSync(file("mode"), "utf8"),
      reads: () => readFileSync(file("reads"), "utf8").split("\n").length - 1,
      answer: () => writeFileSync(file("mode"), "answer"),
    };
  };

  /** An agent that, as OpenCode does, carries on when its input ends, and its launcher. */
  const write = (
    launcher: string,
    onTerm = "process.exit(0)",
    toolArgs: ReadonlyArray<string> = [],
  ) => {
    const agent = join(dir, "agent.cjs");
    const script = join(dir, "launcher");
    writeFileSync(
      agent,
      `const { spawn } = require("node:child_process");
       const { writeFileSync } = require("node:fs");
       process.on("SIGTERM", () => { ${onTerm} });
       const tool = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "--", ...${JSON.stringify(toolArgs)}], { stdio: "ignore" });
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
  const start = async (launcher: string, onTerm?: string, toolArgs?: ReadonlyArray<string>) => {
    const { script, env } = write(launcher, onTerm, toolArgs);
    const child = spawnServe(script, ARGS, env);
    return { child, script, ...(await pids()) };
  };

  it("counts one that exited but wasn't reaped as gone", async () => {
    const parent = spawn("/bin/sh", ["-c", "sleep 1 & echo $!; exec sleep 60"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    started.push(parent.pid!);
    const pid = await new Promise<number>((resolve) =>
      parent.stdout.once("data", (bytes: Buffer) => resolve(Number(bytes.toString("utf8")))),
    );
    await vi.waitFor(() => expect(alive(pid)).toBe(false), 5_000);
    expect(pidExists(pid)).toBe(true);
    expect(alive(parent.pid!)).toBe(true);
  });

  it.each(Object.entries(LAUNCHERS))(
    "ends it with %s, and nothing it runs",
    async (_, launcher) => {
      const { child, script, agent, tool } = await start(launcher);
      expect(await findLaunchedAgent(child.pid!, script, ARGS)).toMatchObject({ pid: agent });
      await followLaunchedAgent(child, ARGS);
      const orderly = beginChildShutdownCheck();
      await stopChild(child);
      expect(alive(agent)).toBe(false);
      expect(alive(tool)).toBe(true);
      expect(orderly()).toBe(true);
      expect(runningOwnedAgents()).toBe(0);
    },
  );

  it("reads its place, start time and arguments at once, so a reused pid can't pass", async () => {
    const { child, script, agent } = await start(LAUNCHERS["a plain script"]);
    const ps = listThrough("answer");
    expect(await findLaunchedAgent(child.pid!, script, ARGS)).toMatchObject({ pid: agent });
    expect(ps.reads()).toBe(1);
    await followLaunchedAgent(child, ARGS);
    await stopChild(child);
  });

  it("isn't taken for a child of its own with the same arguments", async () => {
    const { child, script, agent, tool } = await start(
      LAUNCHERS["a plain script"],
      undefined,
      ARGS,
    );
    expect(await findLaunchedAgent(child.pid!, script, ARGS)).toMatchObject({ pid: agent });
    await followLaunchedAgent(child, ARGS);
    await stopChild(child);
    expect(alive(agent)).toBe(false);
    expect(alive(tool)).toBe(true);
  });

  it.each([
    ["", []],
    [", even with a child that has the same arguments", ARGS],
  ])("finds none where the script became the agent%s", async (_, toolArgs) => {
    const { child, script, agent, tool } = await start(
      'exec "$NODE" "$AGENT" "$@"\n',
      undefined,
      toolArgs,
    );
    expect(child.pid).toBe(agent);
    expect(await findLaunchedAgent(child.pid!, script, ARGS)).toBeUndefined();
    await followLaunchedAgent(child, ARGS);
    await stopChild(child);
    expect(alive(agent)).toBe(false);
    expect(alive(tool)).toBe(true);
  });

  it("finds none under an agent started directly, whose children are its own", async () => {
    const args = [join(dir, "agent.cjs"), ...ARGS];
    const { env } = write("", undefined, args);
    const child = spawnServe(process.execPath, args, env);
    const { agent, tool } = await pids();
    expect(agent).toBe(child.pid);
    expect(await findLaunchedAgent(agent, process.execPath, args)).toBeUndefined();
    await followLaunchedAgent(child, args);
    await stopChild(child);
    expect(alive(tool)).toBe(true);
  });

  it("ends it all the same when a look at it fails", async () => {
    const { child, agent } = await start(LAUNCHERS["a plain script"]);
    await followLaunchedAgent(child, ARGS);
    const ps = listThrough("fail once");
    await stopChild(child);
    expect(ps.mode()).toBe("answer");
    expect(alive(agent)).toBe(false);
    expect(runningOwnedAgents()).toBe(0);
  });

  it.each([
    ["ends it once it can be seen again", false],
    ["stops counting it once it is gone", true],
  ])(
    "%s, when every look during the stop failed",
    async (_, exits) => {
      const { child, agent } = await start(LAUNCHERS["a plain script"]);
      await followLaunchedAgent(child, ARGS);
      const ps = listThrough("fail");
      await stopChild(child, 200);
      expect(alive(agent)).toBe(true);
      expect(runningOwnedAgents()).toBe(1);
      if (exits) process.kill(agent, "SIGKILL");
      ps.answer();
      await vi.waitFor(() => expect(runningOwnedAgents()).toBe(0), 10_000);
      expect(alive(agent)).toBe(false);
    },
    20_000,
  );

  it("is looked for less and less often while no look answers, then ended", async () => {
    const { child, script, agent } = await start(LAUNCHERS["a plain script"]);
    const found = await findLaunchedAgent(child.pid!, script, ARGS);
    expect(found).toMatchObject({ pid: agent });
    const ps = listThrough("fail");
    const ending = endOnceSeen(found!, 50);
    await sleep(1_000);
    expect(ps.reads()).toBeGreaterThan(0);
    expect(ps.reads()).toBeLessThanOrEqual(5);
    expect(alive(agent)).toBe(true);
    ps.answer();
    await ending;
    expect(alive(agent)).toBe(false);
  }, 15_000);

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

  it("doesn't keep OpenCode from stopping when the system never answers", async () => {
    const { script, env } = write(LAUNCHERS["a plain script"]);
    listThrough("hang");
    const server = await startOpenCodeServer({ binary: script, env });
    await pids();
    await server.stop();
    expect(server.alive()).toBe(false);
  }, 15_000);
});
