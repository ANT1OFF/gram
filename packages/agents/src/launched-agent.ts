import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** The program that lists processes; a test gives one of its own that fails or never answers. */
export const processLister = {
  path: ["/bin/ps", "/usr/bin/ps"].find((path) => existsSync(path)) ?? "ps",
};
const PS_TIMEOUT_MS = 2_000;
const POLL_MS = 50;
const MIN_LOOKS = 3;
const KILLED_WAIT_MS = 1_000;
const LOOK_AGAIN_MS = 2_000;
const MAX_LOOK_AGAIN_MS = 60_000;

const readProcesses = (args: ReadonlyArray<string>): Promise<ReadonlyArray<string> | undefined> =>
  new Promise((resolve) => {
    const ps = execFile(
      processLister.path,
      ["-ww", ...args],
      { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        clearTimeout(timer);
        if (error === null) resolve(stdout.split("\n").filter((line) => line.trim() !== ""));
        else resolve(typeof error.code === "number" ? [] : undefined);
      },
    );
    const timer = setTimeout(() => {
      ps.kill("SIGKILL");
      ps.unref();
      resolve(undefined);
    }, PS_TIMEOUT_MS);
  });

/** A process Gram didn't start itself, told from a later one with its pid by its start time. */
export interface LaunchedAgent {
  readonly pid: number;
  readonly start: string;
}

/** Whether any process has `pid`, one that exited and wasn't reaped yet included. */
export const pidExists = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

interface Listed extends LaunchedAgent {
  readonly parent: number;
  readonly command: string;
}

const LISTED = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s*(.*)$/;

const listProcesses = async (): Promise<ReadonlyArray<Listed>> =>
  ((await readProcesses(["-A", "-o", "pid=,ppid=,lstart=,args="])) ?? []).flatMap((line) => {
    const [, pid, parent, start, command] = LISTED.exec(line) ?? [];
    return pid === undefined || parent === undefined || start === undefined || command === undefined
      ? []
      : [
          {
            pid: Number(pid),
            parent: Number(parent),
            start: start.replaceAll(/\s+/g, " "),
            command: command.trimEnd(),
          },
        ];
  });

const runsScript = (command: string, binary: string, ending: string): boolean => {
  if (!command.endsWith(ending)) return false;
  const run = command.slice(0, -ending.length);
  return (
    run !== binary &&
    (run.endsWith(` ${binary}`) || (!isAbsolute(binary) && run.endsWith(`/${basename(binary)}`)))
  );
};

/**
 * The agent that `launcher`, a running child of Gram's, started without becoming it, when `binary`
 * is a script: the nearest process under it whose command line ends in the `args` the launcher was
 * given. All of it is told from one listing, so the start time is that of the process seen under
 * the launcher. Undefined when that isn't certain: the launcher runs something other than its
 * script by now (`exec`), or no script at all, so what is under it is the agent's own; two
 * processes match side by side; or the listing failed. Also undefined on Windows, where a stop ends
 * the whole tree.
 */
export const findLaunchedAgent = async (
  launcher: number,
  binary: string,
  args: ReadonlyArray<string>,
): Promise<LaunchedAgent | undefined> => {
  if (process.platform === "win32" || args.length === 0) return undefined;
  const ending = ` ${args.join(" ")}`;
  const listed = await listProcesses();
  const root = listed.find(({ pid }) => pid === launcher);
  if (root === undefined || !runsScript(root.command, binary, ending)) return undefined;
  const seen = new Set([launcher]);
  const matching: Listed[] = [];
  const parents = [launcher];
  for (let parent = parents.shift(); parent !== undefined; parent = parents.shift())
    for (const each of listed) {
      if (each.parent !== parent || seen.has(each.pid)) continue;
      seen.add(each.pid);
      if (each.command.endsWith(ending)) matching.push(each);
      else parents.push(each.pid);
    }
  const [agent, another] = matching;
  return agent === undefined || another !== undefined
    ? undefined
    : { pid: agent.pid, start: agent.start };
};

type Seen = "here" | "gone" | "unknown";

const look = async ({ pid, start }: LaunchedAgent): Promise<Seen> => {
  if (!pidExists(pid)) return "gone";
  const lines = await readProcesses(["-o", "stat=,lstart=", "-p", String(pid)]);
  const [stat, ...started] = (lines?.[0] ?? "").trim().split(/\s+/);
  if (stat === undefined || stat === "") return pidExists(pid) ? "unknown" : "gone";
  return !stat.startsWith("Z") && started.join(" ") === start ? "here" : "gone";
};

const signal = (pid: number, name: NodeJS.Signals) => {
  try {
    process.kill(pid, name);
  } catch (_exitedSinceTheRead) {}
};

const lookUntil = async (
  agent: LaunchedAgent,
  wanted: (seen: Seen) => boolean,
  ms: number,
): Promise<Seen> => {
  const deadline = Date.now() + ms;
  for (let looks = 1; ; looks++) {
    const seen = await look(agent);
    if (wanted(seen) || (looks >= MIN_LOOKS && Date.now() >= deadline)) return seen;
    await sleep(POLL_MS);
  }
};

const isKnown = (seen: Seen) => seen !== "unknown";
const isGone = (seen: Seen) => seen === "gone";

/**
 * Ends an agent whose launcher is gone, as `stopChild` ends a direct child: SIGTERM, then SIGKILL
 * after `graceMs`, each only to a process just seen to be that agent; a look that fails is tried
 * again. Resolves how it went: `asked` when it exited by itself or on the SIGTERM, `running` when
 * it wasn't seen to exit (`endOnceSeen`).
 */
export const endLaunchedAgent = async (
  agent: LaunchedAgent,
  graceMs: number,
): Promise<"asked" | "forced" | "running"> => {
  const first = await lookUntil(agent, isKnown, graceMs);
  if (first !== "here") return first === "gone" ? "asked" : "running";
  signal(agent.pid, "SIGTERM");
  if ((await lookUntil(agent, isGone, graceMs)) === "gone") return "asked";
  const late = await lookUntil(agent, isKnown, KILLED_WAIT_MS);
  if (late !== "here") return late === "gone" ? "asked" : "running";
  signal(agent.pid, "SIGKILL");
  return (await lookUntil(agent, isGone, KILLED_WAIT_MS)) === "gone" ? "forced" : "running";
};

/**
 * Goes on looking for an agent `endLaunchedAgent` left `running`, for as long as Gram runs, and
 * ends it once it is seen: SIGTERM, then SIGKILL if a later look still finds it. It looks every
 * `everyMs`, and waits twice as long after each look that fails, up to a minute. Resolves once the
 * agent is gone.
 */
export const endOnceSeen = async (agent: LaunchedAgent, everyMs = LOOK_AGAIN_MS): Promise<void> => {
  let next: NodeJS.Signals = "SIGTERM";
  let waitMs = everyMs;
  for (;;) {
    await sleep(waitMs, undefined, { ref: false });
    const seen = await look(agent);
    if (seen === "gone") return;
    if (seen === "unknown") {
      waitMs = Math.min(waitMs * 2, MAX_LOOK_AGAIN_MS);
      continue;
    }
    waitMs = everyMs;
    signal(agent.pid, next);
    next = "SIGKILL";
  }
};
