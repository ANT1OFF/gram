import {
  type CarriedFile,
  type CarriedSessionRef,
  type CodexHome,
  errnoCode,
  InvalidState,
  isCarriedFileOf,
  isCarriedSessionId,
  SESSION_CARRY_MAX_BYTES,
  SESSION_CARRY_MAX_FILES,
  SESSION_CARRY_PART_BYTES,
  type ThreadId,
} from "@gram/contracts";
import { HostFailed } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { copyFile, link, lstat, mkdir, open, readdir, rm, unlink } from "node:fs/promises";
import { canonicalizeOrOwned, tryRealPath } from "@gram/git";
import { dirname, isAbsolute, join } from "node:path";
import { encodeCwdExact } from "../orchestration/claude-project-path.ts";

/**
 * A host's side of carrying an agent's own session to another machine
 * (docs/design/move-a-worker.md): reading one session's files where a thread leaves, and placing
 * them where it moves to, so the agent's CLI resumes the same conversation there.
 *
 * Every path is this host's own. A caller names a session by its id, its agent and the thread's
 * folder, and a file by its name under the agent's sessions folder; both ends hold every name to
 * `isCarriedFileOf`, so nothing here reads or writes another session's file, a settings file or a
 * sign-in. Files are bytes: nothing is parsed.
 */
export interface HostSessionCarry<E = InvalidState | HostFailed> {
  /** The session's files as they are now, each with its digest. Empty when it has none here. */
  readonly list: (
    ref: CarriedSessionRef,
  ) => Effect.Effect<{ readonly files: ReadonlyArray<CarriedFile> }, E>;
  /** A part of one of them, as base64. */
  readonly read: (
    request: CarriedSessionRef & {
      readonly name: string;
      readonly offset: number;
      readonly length: number;
    },
  ) => Effect.Effect<{ readonly data: string }, E>;
  /** Appends a part to the thread's staging copy of a file: nothing is where a CLI reads it yet. */
  readonly write: (
    request: CarriedSessionRef & {
      readonly threadId: ThreadId;
      readonly name: string;
      readonly offset: number;
      readonly data: string;
    },
  ) => Effect.Effect<{ readonly written: number }, E>;
  /**
   * Puts the staged files where the agent's CLI reads them, once each has the size and digest
   * named. All of them or none: a file that differs, or a different session of that id already
   * there, places nothing.
   */
  readonly place: (
    request: CarriedSessionRef & {
      readonly threadId: ThreadId;
      readonly files: ReadonlyArray<CarriedFile>;
    },
  ) => Effect.Effect<
    {
      readonly placed: boolean;
      /** The files this call put in place; one already there, the same, is not among them. */
      readonly installed?: ReadonlyArray<string>;
      readonly note?: string;
    },
    E
  >;
  /**
   * Removes what is staged for the thread, and the session's files: with `only`, those names in
   * the folder a `place` for this `cwd` puts them and nothing else (what an abandoned move takes
   * back); without, the session's files wherever they are here (where a thread left).
   */
  readonly drop: (
    request: CarriedSessionRef & {
      readonly threadId: ThreadId;
      readonly only?: ReadonlyArray<string>;
    },
  ) => Effect.Effect<{ readonly dropped: boolean }, E>;
}

const NO_CARRY = new HostFailed({ message: "This host carries no agent sessions." });

type CarryCall = keyof HostSessionCarry;
type CarryRequest<K extends CarryCall> = Parameters<HostSessionCarry[K]>[0];
type CarryAnswer<K extends CarryCall> = Effect.Success<ReturnType<HostSessionCarry[K]>>;
type CarryRpc<K extends CarryCall, Unanswered> = (
  request: CarryRequest<K>,
) => Effect.Effect<CarryAnswer<K>, Unanswered>;

/** The host protocol's handlers of the carry's calls, for a host that may serve none. */
export const sessionCarryServed = (carry: HostSessionCarry | undefined) => ({
  "host.sessionCarry.list": (request: CarryRequest<"list">) =>
    carry?.list(request) ?? Effect.fail(NO_CARRY),
  "host.sessionCarry.read": (request: CarryRequest<"read">) =>
    carry?.read(request) ?? Effect.fail(NO_CARRY),
  "host.sessionCarry.write": (request: CarryRequest<"write">) =>
    carry?.write(request) ?? Effect.fail(NO_CARRY),
  "host.sessionCarry.place": (request: CarryRequest<"place">) =>
    carry?.place(request) ?? Effect.fail(NO_CARRY),
  "host.sessionCarry.drop": (request: CarryRequest<"drop">) =>
    carry?.drop(request) ?? Effect.fail(NO_CARRY),
});

/**
 * The carry as a control plane asks it of a host: each call made on the host protocol's `client`
 * and passed through `through`, which gives a call that got no answer its error.
 */
export const sessionCarryCalls = <Unanswered, E>(
  client: {
    readonly "host.sessionCarry.list": CarryRpc<"list", Unanswered>;
    readonly "host.sessionCarry.read": CarryRpc<"read", Unanswered>;
    readonly "host.sessionCarry.write": CarryRpc<"write", Unanswered>;
    readonly "host.sessionCarry.place": CarryRpc<"place", Unanswered>;
    readonly "host.sessionCarry.drop": CarryRpc<"drop", Unanswered>;
  },
  through: <A>(call: Effect.Effect<A, Unanswered>) => Effect.Effect<A, E>,
): HostSessionCarry<E> => ({
  list: (request) => through(client["host.sessionCarry.list"](request)),
  read: (request) => through(client["host.sessionCarry.read"](request)),
  write: (request) => through(client["host.sessionCarry.write"](request)),
  place: (request) => through(client["host.sessionCarry.place"](request)),
  drop: (request) => through(client["host.sessionCarry.drop"](request)),
});

/** Where this host's agents keep their sessions, and where a carry is staged. Host-owned paths. */
export interface SessionCarryRoots {
  /** Claude Code's `projects` folder. */
  readonly claudeProjects: string | undefined;
  /** A Codex home's `sessions` folder; none for a home whose sessions aren't carried. */
  readonly codexSessions: (home: CodexHome | undefined) => string | undefined;
  /** Where files wait until every one of a session's has arrived. */
  readonly staging: string;
}

const configured = (value: string | undefined) =>
  value !== undefined && isAbsolute(value) ? value : undefined;

/**
 * The roots of a host started with `env` in `home`, whose own folder is `hostHome`: the user's
 * Claude Code config and Codex home, and Gram's own Codex home under the host's folder. A gateway
 * profile's Codex home is this Gram's own and never carried.
 */
export const sessionCarryRootsFrom = (
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  hostHome: string,
): SessionCarryRoots => {
  const claude = configured(env["CLAUDE_CONFIG_DIR"]) ?? join(home, ".claude");
  const codex = configured(env["CODEX_HOME"]) ?? join(home, ".codex");
  return {
    claudeProjects: join(claude, "projects"),
    codexSessions: (which) =>
      which === undefined || which === "user"
        ? join(codex, "sessions")
        : which === "owned"
          ? join(hostHome, "codex-owned-home", "sessions")
          : undefined,
    staging: join(hostHome, "session-carry"),
  };
};

const THREAD = /^[A-Za-z0-9_-]{1,128}$/;
const CLAUDE_PROJECT_NAME_MAX = 200;
const WALK_DEPTH = 6;

const refuse = (message: string) => new InvalidState({ message });
const failed = (message: string) => new HostFailed({ message });

const attempt = <A>(what: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      error instanceof InvalidState
        ? error
        : failed(`${what}: ${error instanceof Error ? error.message : String(error)}`),
  });

const digestOf = async (path: string): Promise<{ size: number; sha256: string }> => {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      if (!Buffer.isBuffer(chunk)) continue;
      hash.update(chunk);
      size += chunk.length;
    }
    return { size, sha256: hash.digest("hex") };
  } finally {
    await handle.close();
  }
};

const pathOf = (root: string, name: string) => join(root, ...name.split("/"));

interface Place {
  readonly root: string;
  readonly bucket: string;
}

const relOf = (place: Place, name: string) =>
  place.bucket === "" ? name : `${place.bucket}/${name}`;

const ownPath = async (place: Place, name: string): Promise<string | undefined> => {
  const root = await tryRealPath(place.root);
  if (root === undefined) return undefined;
  const path = pathOf(root, relOf(place, name));
  return (await tryRealPath(path)) === path ? path : undefined;
};

const ownFile = async (place: Place, name: string): Promise<string | undefined> => {
  const path = await ownPath(place, name);
  const stat = path === undefined ? undefined : await lstat(path).catch(() => undefined);
  return stat?.isFile() === true && stat.nlink === 1 ? path : undefined;
};

const walk = async (dir: string, from: string, depth: number): Promise<Array<string>> => {
  if (depth > WALK_DEPTH) return [];
  const entries = await readdir(pathOf(dir, from), { withFileTypes: true }).catch(() => []);
  const found: Array<string> = [];
  for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
    const name = `${from}/${entry.name}`;
    if (entry.isFile()) found.push(name);
    else if (entry.isDirectory()) found.push(...(await walk(dir, name, depth + 1)));
  }
  return found;
};

const foldersNamed = async (dir: string, shape: RegExp): Promise<Array<string>> =>
  (await readdir(dir, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory() && shape.test(entry.name))
    .map((entry) => entry.name);

const filesIn = async (dir: string): Promise<Array<string>> =>
  (await readdir(dir, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);

const namesIn = async (ref: CarriedSessionRef, dir: string): Promise<Array<string>> => {
  if (ref.agent === "claude")
    return [`${ref.sessionId}.jsonl`, ...(await walk(dir, ref.sessionId, 1))];
  const found: Array<string> = [];
  for (const year of await foldersNamed(dir, /^\d{4}$/))
    for (const month of await foldersNamed(join(dir, year), /^\d{2}$/))
      for (const day of await foldersNamed(join(dir, year, month), /^\d{2}$/))
        for (const file of await filesIn(join(dir, year, month, day)))
          found.push(`${year}/${month}/${day}/${file}`);
  return found;
};

const admitted = (ref: CarriedSessionRef) => {
  if (!isCarriedSessionId(ref.sessionId)) throw refuse("That isn't a session id.");
  if (!isAbsolute(ref.cwd) || /\0/.test(ref.cwd)) throw refuse("That isn't a thread's folder.");
};

const owned = (ref: CarriedSessionRef, name: string) => {
  if (!isCarriedFileOf(ref.agent, ref.sessionId, name))
    throw refuse("That isn't a file of this session.");
};

const sessionFilesIn = async (ref: CarriedSessionRef, place: Place): Promise<Array<string>> => {
  const found: Array<string> = [];
  for (const name of await namesIn(ref, pathOf(place.root, place.bucket))) {
    if (!isCarriedFileOf(ref.agent, ref.sessionId, name)) continue;
    if ((await ownFile(place, name)) !== undefined) found.push(name);
  }
  return found;
};

const moveInto = async (from: string, to: string) => {
  try {
    await link(from, to);
  } catch (error) {
    if (errnoCode(error) !== "EXDEV") throw error;
    await copyFile(from, to, constants.COPYFILE_EXCL);
  }
  await unlink(from);
};

const claudeBuckets = (cwd: string): Array<string> =>
  [...new Set([cwd, canonicalizeOrOwned(cwd)])]
    .map(encodeCwdExact)
    .filter((name) => name.length <= CLAUDE_PROJECT_NAME_MAX);

const codexPlace = (roots: SessionCarryRoots, ref: CarriedSessionRef): Place => {
  const root = roots.codexSessions(ref.home);
  if (root === undefined) throw refuse("That Codex home's sessions aren't carried.");
  return { root, bucket: "" };
};

const located = async (
  roots: SessionCarryRoots,
  ref: CarriedSessionRef,
): Promise<Place | undefined> => {
  if (ref.agent === "codex") {
    const place = codexPlace(roots, ref);
    return existsSync(place.root) ? place : undefined;
  }
  const root = roots.claudeProjects;
  if (root === undefined) return undefined;
  const file = `${ref.sessionId}.jsonl`;
  const holds = async (bucket: string) => (await ownFile({ root, bucket }, file)) !== undefined;
  for (const bucket of claudeBuckets(ref.cwd)) if (await holds(bucket)) return { root, bucket };
  const others: Array<string> = [];
  for (const bucket of await foldersNamed(root, /./)) if (await holds(bucket)) others.push(bucket);
  return others.length === 1 ? { root, bucket: others[0]! } : undefined;
};

const target = (roots: SessionCarryRoots, ref: CarriedSessionRef): Place => {
  if (ref.agent === "codex") return codexPlace(roots, ref);
  if (roots.claudeProjects === undefined) throw refuse("This host runs no Claude Code.");
  const bucket = encodeCwdExact(canonicalizeOrOwned(ref.cwd));
  if (bucket.length > CLAUDE_PROJECT_NAME_MAX)
    throw refuse("The thread's folder path is longer than Claude Code names a sessions folder by.");
  return { root: roots.claudeProjects, bucket };
};

const stagingOf = (roots: SessionCarryRoots, threadId: ThreadId, ref: CarriedSessionRef) => {
  if (!THREAD.test(threadId)) throw refuse("That isn't a thread id.");
  return join(roots.staging, threadId, `${ref.agent}-${ref.sessionId}`);
};

export const sessionCarryOn = (roots: SessionCarryRoots): HostSessionCarry => {
  const list: HostSessionCarry["list"] = (ref) =>
    attempt("The session's files couldn't be read", async () => {
      admitted(ref);
      const place = await located(roots, ref);
      if (place === undefined) return { files: [] };
      const found: Array<{ readonly name: string; readonly path: string }> = [];
      let total = 0;
      for (const name of await sessionFilesIn(ref, place)) {
        const path = await ownFile(place, name);
        if (path === undefined) continue;
        total += (await lstat(path)).size;
        if (found.length >= SESSION_CARRY_MAX_FILES || total > SESSION_CARRY_MAX_BYTES)
          throw refuse(
            `The session is larger than a move carries (${Math.round(SESSION_CARRY_MAX_BYTES / 2 ** 20)} MB, ${SESSION_CARRY_MAX_FILES} files).`,
          );
        found.push({ name, path });
      }
      const files: Array<CarriedFile> = [];
      for (const { name, path } of found) files.push({ name, ...(await digestOf(path)) });
      return { files };
    });

  const read: HostSessionCarry["read"] = (request) =>
    attempt("The session's file couldn't be read", async () => {
      admitted(request);
      owned(request, request.name);
      const place = await located(roots, request);
      if (place === undefined) throw refuse("That session isn't on this machine.");
      const path = await ownFile(place, request.name);
      if (path === undefined) throw refuse("That isn't a file of this session.");
      const length = Math.min(request.length, SESSION_CARRY_PART_BYTES);
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, request.offset);
        return { data: buffer.subarray(0, bytesRead).toString("base64") };
      } finally {
        await handle.close();
      }
    });

  const write: HostSessionCarry["write"] = (request) =>
    attempt("The session's file couldn't be written", async () => {
      admitted(request);
      owned(request, request.name);
      target(roots, request);
      const data = Buffer.from(request.data, "base64");
      if (data.length > SESSION_CARRY_PART_BYTES) throw refuse("That part is too large.");
      if (request.offset + data.length > SESSION_CARRY_MAX_BYTES)
        throw refuse("The session is larger than a move carries.");
      const path = pathOf(stagingOf(roots, request.threadId, request), request.name);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const at = (await lstat(path).catch(() => undefined))?.size ?? 0;
      if (request.offset === 0 && at > 0) await rm(path, { force: true });
      else if (request.offset !== at)
        throw refuse("That part doesn't follow what was written of the file.");
      const handle = await open(
        path,
        constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await handle.write(data);
      } finally {
        await handle.close();
      }
      return { written: data.length };
    });

  const place: HostSessionCarry["place"] = (request) =>
    attempt("The session's files couldn't be placed", async () => {
      admitted(request);
      const into = target(roots, request);
      const staging = stagingOf(roots, request.threadId, request);
      const discard = () => rm(staging, { recursive: true, force: true });
      const none = async (note: string) => {
        await discard();
        return { placed: false, note };
      };
      if (request.files.length === 0) return none("No file of the session was sent.");
      await mkdir(into.root, { recursive: true, mode: 0o700 });
      const moves: Array<{ from: string; name: string }> = [];
      for (const file of request.files) {
        owned(request, file.name);
        const from = pathOf(staging, file.name);
        if ((await lstat(from).catch(() => undefined))?.isFile() !== true)
          return none(`${file.name} didn't arrive.`);
        const arrived = await digestOf(from);
        if (arrived.size !== file.size || arrived.sha256 !== file.sha256)
          return none(`${file.name} arrived changed.`);
        const there = await lstat(pathOf(into.root, relOf(into, file.name))).catch(() => undefined);
        if (there === undefined) moves.push({ from, name: file.name });
        else {
          const same = await ownFile(into, file.name);
          if (same === undefined || (await digestOf(same)).sha256 !== file.sha256)
            return none("A different session of that id is on this machine already.");
        }
      }
      const installed: Array<{ readonly name: string; readonly path: string }> = [];
      try {
        for (const move of moves) {
          const folder = dirname(relOf(into, move.name));
          await mkdir(pathOf(into.root, folder), { recursive: true, mode: 0o700 });
          const dir = await ownPath({ root: into.root, bucket: "" }, folder);
          if (dir === undefined)
            throw refuse("The session's folder on this machine leads somewhere else.");
          const to = join(dir, move.name.slice(move.name.lastIndexOf("/") + 1));
          await moveInto(move.from, to);
          installed.push({ name: move.name, path: to });
        }
      } catch (error) {
        await Promise.all(installed.map(({ path }) => rm(path, { force: true })));
        await discard();
        throw error;
      }
      await discard();
      return { placed: true, installed: installed.map(({ name }) => name) };
    });

  const drop: HostSessionCarry["drop"] = (request) =>
    attempt("The session's files couldn't be removed", async () => {
      admitted(request);
      await rm(stagingOf(roots, request.threadId, request), { recursive: true, force: true });
      const held = request.only;
      const from = held === undefined ? await located(roots, request) : target(roots, request);
      if (from === undefined) return { dropped: false };
      const names = held ?? (await sessionFilesIn(request, from));
      let dropped = false;
      for (const name of names) {
        owned(request, name);
        const path = await ownFile(from, name);
        if (path === undefined) continue;
        await rm(path, { force: true });
        dropped = true;
      }
      if (held === undefined && request.agent === "claude") {
        const folder = await ownPath(from, request.sessionId);
        if (folder !== undefined) await rm(folder, { recursive: true, force: true });
      }
      return { dropped };
    });

  return { list, read, write, place, drop };
};
