import { isStrictlyInside } from "@gram/git";
import * as Schema from "effect/Schema";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** The variable every process of one private screen carries, so each can be found again by PID. */
export const SCREEN_MARK = "GRAM_PRIVATE_SCREEN";
/** The headless outputs private screens are parked on are named this, then the server's PID. */
export const SCREEN_OUTPUT = "GRAM-SCREEN";

const TOKEN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const OUTPUT = new RegExp(`^${SCREEN_OUTPUT}-\\d+$`, "u");
const SEGMENT = /^[A-Za-z0-9_.-]+$/u;

/** Whether `name` is one plain path segment, safe to join under a folder and remove. */
export const plainSegment = (name: string): boolean =>
  SEGMENT.test(name) && name !== "." && name !== "..";

/** What one private screen left on this machine, written when it starts so a later run can end it. */
export interface ScreenRecord {
  readonly token: string;
  readonly server: { readonly pid: number; readonly started: string };
  readonly output: string;
  /** The screen's own folder under the runtime folder. */
  readonly dir: string;
  /** The folder its apps keep their settings and caches in. */
  readonly profile: string;
  /** The nested compositor's instance, a folder under the runtime folder's `hypr`. */
  readonly instance?: string;
}

/** When process `pid` started, in the kernel's own ticks; `undefined` when there is none. */
export const startedAt = (pid: number): string | undefined => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch {
    return undefined;
  }
};

/** The PIDs of every process that carries `token` in its environment, this one left out. */
export const markedPids = (token: string): ReadonlyArray<number> => {
  if (!TOKEN.test(token)) return [];
  const mark = `${SCREEN_MARK}=${token}`;
  const found: number[] = [];
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return [];
  }
  for (const entry of entries) {
    const pid = Number(entry);
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) continue;
    try {
      if (readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(mark)) found.push(pid);
    } catch {
      continue;
    }
  }
  return found;
};

/** Signals each process of screen `token` by its own PID; returns how many it found. */
export const signalMarked = (
  token: string,
  signal: NodeJS.Signals,
  spare: ReadonlyArray<number | undefined> = [],
): number => {
  const pids = markedPids(token).filter((pid) => !spare.includes(pid));
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
      continue;
    }
  }
  return pids.length;
};

/** Ends every process of screen `token`: asked first, then killed if it is still there. */
export const endMarked = async (
  token: string,
  spare: ReadonlyArray<number | undefined> = [],
): Promise<void> => {
  if (signalMarked(token, "SIGTERM", spare) === 0) return;
  for (let waited = 0; waited < 2_000; waited += 100) {
    await sleep(100);
    if (markedPids(token).every((pid) => spare.includes(pid))) return;
  }
  signalMarked(token, "SIGKILL", spare);
};

const recordsDir = (runtimeDir: string) => path.join(runtimeDir, "gram-screens");
const recordFile = (runtimeDir: string, token: string) =>
  path.join(recordsDir(runtimeDir), `${token}.json`);

export const writeRecord = (runtimeDir: string, record: ScreenRecord): void => {
  mkdirSync(recordsDir(runtimeDir), { recursive: true, mode: 0o700 });
  writeFileSync(recordFile(runtimeDir, record.token), JSON.stringify(record), { mode: 0o600 });
};

export const removeRecord = (runtimeDir: string, token: string): void => {
  rmSync(recordFile(runtimeDir, token), { force: true });
};

/** Where screens keep their apps' settings: one folder each, under the user's cache folder. */
export const profilesRoot = (env: NodeJS.ProcessEnv): string =>
  path.join(
    env["XDG_CACHE_HOME"] ?? path.join(env["HOME"] ?? "/nonexistent", ".cache"),
    "gram-private-screen",
  );

const Record = Schema.Struct({
  token: Schema.String,
  server: Schema.Struct({ pid: Schema.Number, started: Schema.String }),
  output: Schema.String,
  dir: Schema.String,
  profile: Schema.String,
  instance: Schema.optionalKey(Schema.String),
});

const readRecord = (
  file: string,
  runtimeDir: string,
  profiles: string,
): ScreenRecord | undefined => {
  try {
    const record = Schema.decodeUnknownSync(Record)(JSON.parse(readFileSync(file, "utf8")));
    return TOKEN.test(record.token) &&
      OUTPUT.test(record.output) &&
      isStrictlyInside(runtimeDir, record.dir) &&
      isStrictlyInside(profiles, record.profile) &&
      (record.instance === undefined || plainSegment(record.instance))
      ? record
      : undefined;
  } catch {
    return undefined;
  }
};

/** Removes a nested compositor's folder, only when its name is one plain segment. */
export const removeInstanceFolder = (runtimeDir: string, instance: string | undefined): void => {
  if (instance !== undefined && plainSegment(instance))
    rmSync(path.join(runtimeDir, "hypr", instance), { recursive: true, force: true });
};

/** Removes the folders one screen made: its own, its compositor's and its apps' settings. */
export const removeScreenFolders = (
  runtimeDir: string,
  record: Pick<ScreenRecord, "dir" | "profile" | "instance">,
): void => {
  removeInstanceFolder(runtimeDir, record.instance);
  rmSync(record.dir, { recursive: true, force: true });
  rmSync(record.profile, { recursive: true, force: true });
};

const namesIn = (folder: string): string[] => {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
};

/**
 * Ends what a server that died left behind: for each record whose server is gone, the screen's
 * processes by their own PIDs, its output and its folders; then every settings folder no record
 * names, which a crash followed by a restart of the machine leaves. A record whose server still
 * runs, or that names anything outside the folders screens use, is left alone. Returns the tokens
 * it ended.
 */
export const reapStaleScreens = async (
  env: NodeJS.ProcessEnv,
  removeOutput: (output: string) => Promise<void>,
): Promise<ReadonlyArray<string>> => {
  const runtimeDir = env["XDG_RUNTIME_DIR"];
  if (runtimeDir === undefined) return [];
  const profiles = profilesRoot(env);
  const ended: string[] = [];
  for (const name of namesIn(recordsDir(runtimeDir)).filter((each) => each.endsWith(".json"))) {
    const file = path.join(recordsDir(runtimeDir), name);
    const record = readRecord(file, runtimeDir, profiles);
    if (record === undefined || `${record.token}.json` !== name) continue;
    if (startedAt(record.server.pid) === record.server.started) continue;
    signalMarked(record.token, "SIGKILL");
    await removeOutput(record.output).catch(() => undefined);
    removeScreenFolders(runtimeDir, record);
    rmSync(file, { force: true });
    ended.push(record.token);
  }
  const recorded = new Set(namesIn(recordsDir(runtimeDir)));
  for (const token of namesIn(profiles))
    if (TOKEN.test(token) && !recorded.has(`${token}.json`) && markedPids(token).length === 0)
      rmSync(path.join(profiles, token), { recursive: true, force: true });
  return ended;
};
