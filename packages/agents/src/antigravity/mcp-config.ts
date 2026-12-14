import { randomBytes } from "node:crypto";
import type { Stats } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { AgentUnavailable, type ConfiguredServer } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import type { AgentMcpConfig } from "../host.ts";
import { antigravityServerEntry, describeAntigravityEntry } from "../mcp-native.ts";
import { editServers, type ServersEdit } from "./json-servers-edit.ts";

/**
 * Where the person's own Antigravity keeps its MCP servers: one file for every project
 * (`~/.gemini/config/mcp_config.json`), as `agy mcp add` writes it. Antigravity has no per-project
 * file of its own besides a repository's `.agents/mcp_config.json`, which Gram refuses to run with.
 */
export const antigravityMcpConfigFile = (home: string): string =>
  join(home, ".gemini", "config", "mcp_config.json");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

interface Folder {
  readonly real: string;
  readonly dev: number;
  readonly ino: number;
}

interface Snapshot {
  readonly folder: Folder | undefined;
  readonly file:
    | { readonly kind: "absent" }
    | { readonly kind: "link" }
    | {
        readonly kind: "file";
        readonly text: string;
        readonly mode: number;
        readonly dev: number;
        readonly ino: number;
        readonly size: number;
        readonly mtimeMs: number;
        readonly ctimeMs: number;
      };
}

const unavailable = (message: string) => new AgentUnavailable({ agent: "antigravity", message });

const WHERE = "Antigravity's ~/.gemini/config/mcp_config.json";
const MALFORMED = `${WHERE} isn't a JSON object with an mcpServers object. Fix it in agy or a text editor; Gram left it as it is.`;
const UNREADABLE = `Couldn't read ${WHERE}.`;
const UNWRITABLE = `Couldn't write ${WHERE}.`;
const LINKED = `${WHERE} is a link, so Gram doesn't write it: a write would replace the link, not the file it points to. Change it with agy.`;
const CONFLICT = `${WHERE} changed while Gram was writing it, so Gram left it as it is. Refresh and try again.`;

const isMissing = (error: unknown) => isRecord(error) && error["code"] === "ENOENT";

const folderOf = async (file: string): Promise<Folder | undefined> => {
  try {
    const real = await realpath(dirname(file));
    const info = await stat(real);
    return { real, dev: info.dev, ino: info.ino };
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
};

const snapshotOf = async (file: string): Promise<Snapshot> => {
  const folder = await folderOf(file);
  let info: Stats;
  try {
    info = await lstat(file);
  } catch (error) {
    if (isMissing(error)) return { folder, file: { kind: "absent" } };
    throw error;
  }
  if (info.isSymbolicLink()) return { folder, file: { kind: "link" } };
  const text = await readFile(file, "utf8");
  return {
    folder,
    file: {
      kind: "file",
      text,
      mode: info.mode & 0o777,
      dev: info.dev,
      ino: info.ino,
      size: info.size,
      mtimeMs: info.mtimeMs,
      ctimeMs: info.ctimeMs,
    },
  };
};

const sameFolder = (a: Folder | undefined, b: Folder | undefined) =>
  a === undefined || (b !== undefined && a.real === b.real && a.dev === b.dev && a.ino === b.ino);

const unchangedSince = async (file: string, read: Snapshot): Promise<boolean> => {
  if (!sameFolder(read.folder, await folderOf(file))) return false;
  const now = await snapshotOf(file);
  if (read.file.kind !== "file" || now.file.kind !== "file")
    return now.file.kind === read.file.kind;
  const [was, is] = [read.file, now.file];
  return (
    was.dev === is.dev &&
    was.ino === is.ino &&
    was.size === is.size &&
    was.mtimeMs === is.mtimeMs &&
    was.ctimeMs === is.ctimeMs &&
    was.text === is.text
  );
};

/** For tests: what runs before Gram's last check of the file, and between it and the commit. */
export interface AntigravityMcpConfigHooks {
  readonly beforeCommit?: () => Promise<void>;
  readonly afterCheck?: () => Promise<void>;
}

const commit = async (
  file: string,
  read: Snapshot,
  text: string,
  hooks: AntigravityMcpConfigHooks,
) => {
  const mode = read.file.kind === "file" ? read.file.mode : 0o600;
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const resolved = read.folder ?? (await folderOf(file));
  if (resolved === undefined) throw unavailable(CONFLICT);
  const folder = resolved.real;
  const target = join(folder, basename(file));
  const temp = join(folder, `.mcp_config.json.gram-${randomBytes(6).toString("hex")}`);
  try {
    await writeFile(temp, text, { mode, flag: "wx" });
    await chmod(temp, mode);
    await hooks.beforeCommit?.();
    if (!(await unchangedSince(file, { ...read, folder: resolved }))) throw unavailable(CONFLICT);
    await hooks.afterCheck?.();
    if (read.file.kind === "absent") {
      try {
        await link(temp, target);
      } catch (error) {
        throw isRecord(error) && error["code"] === "EEXIST" ? unavailable(CONFLICT) : error;
      }
    } else {
      await rename(temp, target);
    }
  } finally {
    await rm(temp, { force: true });
  }
};

const failure = (fallback: string) => (error: unknown) =>
  error instanceof AgentUnavailable ? error : unavailable(fallback);

const serversIn = (text: string): Record<string, unknown> | undefined => {
  if (text.trim() === "") return {};
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(root)) return undefined;
  const servers = root["mcpServers"] === undefined ? {} : root["mcpServers"];
  return isRecord(servers) ? servers : undefined;
};

const REFUSALS = {
  malformed: () => MALFORMED,
  exists: (name: string) =>
    `Antigravity already has a server called ${name}. Remove it first, or add this one under another name.`,
  missing: (name: string) => `Antigravity has no server called ${name}.`,
} as const;

/**
 * The person's own Antigravity MCP config, read and written in place. A write adds or removes one
 * server's entry and leaves every other character of the file as it was (`editServers`), and its
 * permissions; a new file is the owner's only, as entries can hold keys. It treats an empty or
 * whitespace-only file like an absent one (leaving it untouched on remove), never adds over a
 * server of the same name, never writes a file it can't parse or a link, and refuses rather than
 * commit over a change made since it read the file: the folder (its real path and identity), the
 * file's identity (agy writes by renaming a new file over the old) and its bytes are checked just
 * before the new file, written beside it, is renamed into place, or linked there when there was
 * none, which fails rather than replace one agy created meanwhile. Left open: a writer that
 * replaces the file between that check and the rename loses its change, as one of two concurrent
 * agy writes does. No error quotes the file. Writes go one at a time, and once started a write
 * finishes its file work before the next begins, interrupted or not.
 */
export const antigravityMcpConfig = (
  file: string,
  hooks: AntigravityMcpConfigHooks = {},
): AgentMcpConfig => {
  const writes = Semaphore.makeUnsafe(1);
  const change = (edit: ServersEdit): Effect.Effect<void, AgentUnavailable> =>
    writes.withPermits(1)(
      Effect.uninterruptible(
        Effect.tryPromise({
          try: async () => {
            const read = await snapshotOf(file);
            if (read.file.kind === "link") throw unavailable(LINKED);
            const text =
              read.file.kind === "file" && read.file.text.trim() !== ""
                ? read.file.text
                : undefined;
            if (edit.kind === "remove" && text === undefined) return;
            const edited = editServers(text, edit);
            if ("refused" in edited) throw unavailable(REFUSALS[edited.refused](edit.name));
            await commit(file, read, edited.text, hooks);
          },
          catch: failure(UNWRITABLE),
        }),
      ),
    );
  return {
    add: ({ name }, server) => {
      const native = antigravityServerEntry(server);
      return "unsupported" in native
        ? Effect.fail(unavailable(native.unsupported))
        : change({ kind: "add", name, entry: native.entry });
    },
    remove: ({ name }) => change({ kind: "remove", name }),
    list: () =>
      Effect.tryPromise({
        try: async () => {
          let text: string;
          try {
            text = await readFile(file, "utf8");
          } catch (error) {
            if (isMissing(error)) return [];
            throw unavailable(UNREADABLE);
          }
          const servers = serversIn(text);
          if (servers === undefined) throw unavailable(MALFORMED);
          return Object.entries(servers).map(([name, entry]): ConfiguredServer => ({
            ...describeAntigravityEntry(entry),
            name,
            scope: "user",
          }));
        },
        catch: failure(UNREADABLE),
      }),
    signIn: () =>
      Effect.fail(
        unavailable(
          "Antigravity signs in to an MCP server itself when it first uses it. Run agy in a terminal to sign in.",
        ),
      ),
  };
};
