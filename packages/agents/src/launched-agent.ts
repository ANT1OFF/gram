import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

const PS = ["/bin/ps", "/usr/bin/ps"].find((path) => existsSync(path)) ?? "ps";
const PS_TIMEOUT_MS = 2_000;
const POLL_MS = 50;
const KILLED_WAIT_MS = 1_000;

const readProcesses = (args: ReadonlyArray<string>): Promise<ReadonlyArray<string> | undefined> =>
  new Promise((resolve) => {
    execFile(
      PS,
      ["-ww", ...args],
      {
        env: { ...process.env, LC_ALL: "C" },
        timeout: PS_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
      },
      (error, stdout) =>
        resolve(
          error !== null && typeof error.code !== "number"
            ? undefined
            : stdout.split("\n").filter((line) => line.trim() !== ""),
        ),
    );
  });

/** A process Gram didn't start itself, told from a later one with its pid by its start time. */
export interface LaunchedAgent {
  readonly pid: number;
  readonly start: string;
}

const under = async (root: number): Promise<ReadonlyArray<number>> => {
  const children = new Map<number, number[]>();
  for (const line of (await readProcesses(["-A", "-o", "pid=,ppid="])) ?? []) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number);
    if (pid === undefined || parent === undefined) continue;
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  const found: number[] = [];
  const queue = [root];
  for (let next = queue.shift(); next !== undefined; next = queue.shift())
    for (const pid of children.get(next) ?? []) {
      if (pid === root || found.includes(pid)) continue;
      found.push(pid);
      queue.push(pid);
    }
  return found;
};

const DETAILS = /^\s*(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/;

/**
 * The agent a launcher script (`launcher`) started without becoming it: the process under it whose
 * command line ends in the `args` the launcher was given. Undefined when there is none, as when the
 * agent was started directly or the script used `exec`, when it can't be told, and on Windows,
 * where a stop ends the whole tree.
 */
export const findLaunchedAgent = async (
  launcher: number,
  args: ReadonlyArray<string>,
): Promise<LaunchedAgent | undefined> => {
  if (process.platform === "win32" || args.length === 0) return undefined;
  const pids = await under(launcher);
  if (pids.length === 0) return undefined;
  const ending = ` ${args.join(" ")}`;
  const matching = new Map<number, string>();
  const listed = await readProcesses(["-o", "pid=,lstart=,args=", "-p", pids.join(",")]);
  for (const line of listed ?? []) {
    const details = DETAILS.exec(line);
    if (details !== null && details[3]!.trimEnd().endsWith(ending))
      matching.set(Number(details[1]), details[2]!.replaceAll(/\s+/g, " "));
  }
  const pid = pids.findLast((each) => matching.has(each));
  return pid === undefined ? undefined : { pid, start: matching.get(pid)! };
};

type Seen = "here" | "gone" | "unknown";

const look = async ({ pid, start }: LaunchedAgent): Promise<Seen> => {
  try {
    process.kill(pid, 0);
  } catch {
    return "gone";
  }
  const lines = await readProcesses(["-o", "stat=,lstart=", "-p", String(pid)]);
  if (lines === undefined) return "unknown";
  const [stat, ...started] = (lines[0] ?? "").trim().split(/\s+/);
  return stat !== undefined && !stat.startsWith("Z") && started.join(" ") === start
    ? "here"
    : "gone";
};

const signal = (pid: number, name: NodeJS.Signals) => {
  try {
    process.kill(pid, name);
  } catch (_exitedSinceTheRead) {}
};

const lookWithin = async (agent: LaunchedAgent, ms: number): Promise<Seen> => {
  const deadline = Date.now() + ms;
  for (;;) {
    const seen = await look(agent);
    if (seen === "gone" || Date.now() >= deadline) return seen;
    await setTimeout(POLL_MS);
  }
};

/**
 * Ends an agent whose launcher is gone, as `stopChild` ends a direct child: SIGTERM, then SIGKILL
 * after `graceMs`, each only to a process just seen to be that agent. Resolves how it went:
 * `asked` when it exited by itself or on the SIGTERM, `running` when it wasn't seen to exit.
 */
export const endLaunchedAgent = async (
  agent: LaunchedAgent,
  graceMs: number,
): Promise<"asked" | "forced" | "running"> => {
  const first = await look(agent);
  if (first === "gone") return "asked";
  if (first === "here") signal(agent.pid, "SIGTERM");
  const asked = await lookWithin(agent, graceMs);
  if (asked === "gone") return "asked";
  if (asked === "here") signal(agent.pid, "SIGKILL");
  return (await lookWithin(agent, KILLED_WAIT_MS)) === "gone" ? "forced" : "running";
};
