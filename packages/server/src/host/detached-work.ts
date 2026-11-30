import type { ProcShape } from "@gram/git";
import * as Effect from "effect/Effect";
import { homedir } from "node:os";
import { descendants, parseLsof } from "../ports/pure.ts";

/** One process of a sweep for detached work: its parent, and how long it has run, in seconds. */
export interface SweptProcess {
  readonly pid: number;
  readonly ppid: number;
  readonly ageSeconds: number;
}

/** What `detachedWork` reads of the machine. */
export interface DetachedSweep {
  readonly processes: ReadonlyMap<number, SweptProcess>;
  readonly listening: ReadonlyMap<number, ReadonlyArray<number>>;
}

/** The host's own place in the sweep: its pid, how long it has run, and its terminals' shells. */
export interface DetachedHost {
  readonly pid: number;
  readonly ageSeconds: number;
  readonly shells: ReadonlyArray<number>;
}

const STARTED_WITH_HOST_SECONDS = 5;

const ancestorsOf = (processes: ReadonlyMap<number, SweptProcess>, pid: number) => {
  const found = new Set<number>();
  for (let at = processes.get(pid)?.ppid; at !== undefined && at > 0 && !found.has(at);) {
    found.add(at);
    at = processes.get(at)?.ppid;
  }
  return found;
};

/**
 * Work on a host that no session, check or terminal's foreground says is there, counted for an
 * unforced stop, which a pause asks:
 *
 * - each terminal shell with anything left running in its background;
 * - each agent or tool the host runs (its direct children) with anything running under it: a
 *   build a tool started and returned from, which no session says, among them. An agent at rest
 *   runs nothing under it, so any child is work, or can't be told from it;
 * - each process listening on a port that isn't the host, one of its agents (its direct children)
 *   or one of the host's own ancestors (whatever started it, which may serve it on loopback);
 * - each process that started after the host (by more than `STARTED_WITH_HOST_SECONDS`, which
 *   `ps` gives to the second) and was left behind: its parent gone, so it was taken up by the
 *   machine's init or by one of the host's ancestors (a job a shell or a tool left running when it
 *   ended), listening or not.
 *
 * `undefined`: the sweep couldn't be had, or couldn't be read whole, which is unknown, and so not
 * idle. Not seen: processes another service on the machine started for itself, and
 * ones entered from outside the machine's process namespace (parent 0: a probe, an exec).
 */
export const detachedWork = (
  swept: DetachedSweep | undefined,
  host: DetachedHost,
): number | undefined => {
  if (swept === undefined || !swept.processes.has(host.pid)) return undefined;
  const { processes, listening } = swept;
  const children = new Map<number, Array<number>>();
  for (const { pid, ppid } of processes.values())
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  const ancestors = ancestorsOf(processes, host.pid);
  const own = new Set([host.pid, ...(children.get(host.pid) ?? []), ...ancestors]);
  const takers = new Set([1, ...ancestors]);
  let found = 0;
  for (const shell of host.shells) {
    const tree = descendants(children, [shell]);
    tree.delete(shell);
    if (tree.size > 0) found += 1;
  }
  const shells = new Set(host.shells);
  for (const agent of children.get(host.pid) ?? []) {
    if (shells.has(agent)) continue;
    if ((children.get(agent) ?? []).some((pid) => processes.has(pid))) found += 1;
  }
  for (const [pid, ports] of listening) if (ports.length > 0 && !own.has(pid)) found += 1;
  for (const each of processes.values()) {
    if (own.has(each.pid) || listening.has(each.pid)) continue;
    const leftBehind = takers.has(each.ppid) || (each.ppid !== 0 && !processes.has(each.ppid));
    if (leftBehind && each.ageSeconds + STARTED_WITH_HOST_SECONDS < host.ageSeconds) found += 1;
  }
  return found;
};

/** `ps`'s elapsed time, `[[DD-]hh:]mm:ss`, in seconds; undefined when it isn't one. */
export const elapsedSeconds = (text: string): number | undefined => {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (match === null) return undefined;
  const [days, hours, minutes, seconds] = [match[1], match[2], match[3], match[4]].map((part) =>
    Number(part ?? 0),
  );
  return ((days! * 24 + hours!) * 60 + minutes!) * 60 + seconds!;
};

/** Every process from `ps -axo pid=,ppid=,etime=`; undefined when any line can't be read. */
export const parseSweptProcesses = (
  stdout: string,
): ReadonlyMap<number, SweptProcess> | undefined => {
  const processes = new Map<number, SweptProcess>();
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
    const ageSeconds = match === null ? undefined : elapsedSeconds(match[3]!);
    if (match === null || ageSeconds === undefined) return undefined;
    processes.set(Number(match[1]), { pid: Number(match[1]), ppid: Number(match[2]), ageSeconds });
  }
  return processes.size === 0 ? undefined : processes;
};

/**
 * The machine swept for detached work, with `ps` and `lsof` (macOS and Linux). Undefined, which is
 * unknown, unless both ran to the end and were read whole: `ps` answered 0, and `lsof` 0, or 1 with
 * nothing said, which is how it answers that nothing listens. None on Windows.
 */
export const sweepForDetached = (
  proc: Pick<ProcShape, "run">,
  platform: NodeJS.Platform = process.platform,
): Effect.Effect<DetachedSweep | undefined> =>
  platform === "win32"
    ? Effect.succeed(undefined)
    : Effect.gen(function* () {
        const options = { cwd: homedir(), timeoutMs: 10_000, maxOutputBytes: 16_000_000 };
        const [ps, lsof] = yield* Effect.all(
          [
            proc.run("ps", ["-axo", "pid=,ppid=,etime="], options),
            proc.run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pn"], options),
          ],
          { concurrency: 2 },
        );
        if (ps.status !== 0 || ps.truncated || lsof.truncated) return undefined;
        const quiet = lsof.status === 1 && lsof.stdout.trim() === "" && lsof.stderr.trim() === "";
        if (lsof.status !== 0 && !quiet) return undefined;
        const processes = parseSweptProcesses(ps.stdout);
        return processes === undefined
          ? undefined
          : { processes, listening: parseLsof(lsof.stdout) };
      }).pipe(Effect.orElseSucceed(() => undefined));

/** `detachedWork` on a sweep of the machine now: unknown when the sweep failed. */
export const detachedOn = (
  sweep: Effect.Effect<DetachedSweep | undefined, unknown>,
  host: () => DetachedHost,
): Effect.Effect<number | undefined> =>
  sweep.pipe(
    Effect.map((swept) => detachedWork(swept, host())),
    Effect.orElseSucceed(() => undefined),
  );
