import { homedir } from "node:os";
import { sep } from "node:path";
import type { HostOpenPort } from "@gram/contracts/host";
import { type ProcShape, realPathOrOwned } from "@gram/git";
import * as Effect from "effect/Effect";
import { redactText } from "../logging/redact.ts";
import { shortCommand, type ProcessRow } from "./pure.ts";
import type { PortScan } from "./scan.ts";

const LOWEST_TUNNEL_PORT = 1024;
/** The most ports one answer lists. */
export const OPEN_PORTS_MAX = 64;

/** The host's own place in a sweep: its pid, and its terminals' shells. */
export interface PortsHost {
  readonly pid: number;
  readonly shells: ReadonlyArray<number>;
}

const upFrom = (
  processes: ReadonlyMap<number, ProcessRow>,
  pid: number,
  ends: (pid: number) => boolean,
): ReadonlyArray<number> => {
  const line: number[] = [];
  for (let at: number | undefined = pid; at !== undefined && at > 0 && !ends(at);) {
    if (line.includes(at)) break;
    line.push(at);
    at = processes.get(at)?.ppid;
  }
  return line;
};

const hostsOwn = (processes: ReadonlyMap<number, ProcessRow>, host: PortsHost) => {
  const above = new Set(upFrom(processes, host.pid, () => false));
  const shells = new Set(host.shells);
  const own = new Set(above);
  for (const { pid, ppid } of processes.values())
    if (ppid === host.pid && !shells.has(pid)) own.add(pid);
  return { above, own };
};

/** The processes whose working folders `openPortsIn` reads: each listener and those above it. */
export const listenersAndAbove = (scan: PortScan, host: PortsHost): ReadonlyArray<number> => {
  const processes = scan.processes ?? new Map<number, ProcessRow>();
  const { above, own } = hostsOwn(processes, host);
  const found = new Set<number>();
  for (const pid of scan.listening.keys())
    if (!own.has(pid))
      for (const each of upFrom(processes, pid, (at) => above.has(at))) found.add(each);
  return [...found];
};

const within = (folder: string, path: string) =>
  path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

/**
 * The ports open for work in `folders`: those of each process that works in one of them, or that
 * one working there started. An agent works in its thread's checkout, so what it starts is found
 * wherever that goes; a server left behind when its shell ended has no such process above it, and
 * is found by its own working folder. Never among them are the ports of the host, of whatever
 * started it (which may serve it on loopback) and of the agents it runs, its direct children but
 * for a terminal's shell, some of which listen for the host alone.
 */
export const openPortsIn = (
  scan: PortScan,
  workingIn: ReadonlyMap<number, string>,
  folders: ReadonlyArray<string>,
  host: PortsHost,
): ReadonlyArray<HostOpenPort> => {
  const processes = scan.processes ?? new Map<number, ProcessRow>();
  const { above, own } = hostsOwn(processes, host);
  const found = new Map<number, HostOpenPort>();
  for (const [pid, ports] of scan.listening) {
    if (own.has(pid)) continue;
    const here = upFrom(processes, pid, (at) => above.has(at)).some((each) => {
      const path = workingIn.get(each);
      return path !== undefined && folders.some((folder) => within(folder, path));
    });
    if (!here) continue;
    const command = redactText(shortCommand(redactText(processes.get(pid)?.command ?? "")));
    for (const port of ports)
      if (port >= LOWEST_TUNNEL_PORT && !found.has(port)) found.set(port, { port, command });
  }
  return [...found.values()].toSorted((a, b) => a.port - b.port).slice(0, OPEN_PORTS_MAX);
};

/** pid → working folder from `lsof -a -d cwd -p <pids> -F pn`. */
export const parseWorkingFolders = (stdout: string): ReadonlyMap<number, string> => {
  const found = new Map<number, string>();
  let pid: number | undefined;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("p")) {
      const parsed = Number(line.slice(1));
      pid = Number.isInteger(parsed) ? parsed : undefined;
    } else if (line.startsWith("n") && pid !== undefined) found.set(pid, line.slice(1));
  }
  return found;
};

/**
 * `openPortsIn` on a sweep of this machine now; fails on Windows, which has no `lsof`. `lsof` reads
 * working folders with their links resolved, so `folders` are resolved too; it answers 1 when one of
 * the processes has ended since, and still says the rest, so its status isn't read.
 */
export const openPortsOn = (
  proc: Pick<ProcShape, "run">,
  scan: Effect.Effect<PortScan, unknown>,
  host: () => PortsHost,
  platform: NodeJS.Platform = process.platform,
) =>
  Effect.fnUntraced(function* (folders: ReadonlyArray<string>) {
    if (platform === "win32")
      return yield* Effect.fail(new Error("Open ports can't be listed on Windows."));
    const swept = yield* scan;
    const at = host();
    const pids = listenersAndAbove(swept, at);
    if (pids.length === 0) return [];
    const listed = yield* proc.run("lsof", ["-a", "-d", "cwd", "-p", pids.join(","), "-F", "pn"], {
      cwd: homedir(),
      timeoutMs: 10_000,
      maxOutputBytes: 4_000_000,
    });
    const real = yield* Effect.promise(() => Promise.all(folders.map(realPathOrOwned)));
    return openPortsIn(swept, parseWorkingFolders(listed.stdout), real, at);
  });
