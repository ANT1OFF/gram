import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { AgentUnavailable, type ConfiguredServer } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import type { AgentMcpConfig } from "../host.ts";
import { antigravityServerEntry, describeAntigravityEntry } from "../mcp-native.ts";

/**
 * Where the person's own Antigravity keeps its MCP servers: one file for every project
 * (`~/.gemini/config/mcp_config.json`), as `agy mcp add` writes it. Antigravity has no per-project
 * file of its own besides a repository's `.agents/mcp_config.json`, which Gram refuses to run with.
 */
export const antigravityMcpConfigFile = (home: string): string =>
  join(home, ".gemini", "config", "mcp_config.json");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type ConfigFile =
  | { readonly kind: "absent" }
  | {
      readonly kind: "read";
      readonly root: Record<string, unknown>;
      readonly mode: number;
    };

const unavailable = (message: string) => new AgentUnavailable({ agent: "antigravity", message });

const MALFORMED =
  "Antigravity's ~/.gemini/config/mcp_config.json isn't a JSON object with an mcpServers object. Fix it in agy or a text editor; Gram left it as it is.";

const readConfig = (file: string): Effect.Effect<ConfigFile, AgentUnavailable> =>
  Effect.tryPromise({
    try: async (): Promise<ConfigFile> => {
      let raw: string;
      let mode: number;
      try {
        [raw, mode] = await Promise.all([
          readFile(file, "utf8"),
          stat(file).then((info) => info.mode & 0o777),
        ]);
      } catch (error) {
        if (isRecord(error) && error["code"] === "ENOENT") return { kind: "absent" };
        throw new Error("Couldn't read Antigravity's ~/.gemini/config/mcp_config.json.", {
          cause: error,
        });
      }
      if (raw.trim() === "") return { kind: "read", root: {}, mode };
      let root: unknown;
      try {
        root = JSON.parse(raw);
      } catch {
        throw new Error(MALFORMED);
      }
      if (!isRecord(root) || (root["mcpServers"] !== undefined && !isRecord(root["mcpServers"])))
        throw new Error(MALFORMED);
      return { kind: "read", root, mode };
    },
    catch: (error) => unavailable(error instanceof Error ? error.message : MALFORMED),
  });

const serversOf = (config: ConfigFile): Record<string, unknown> =>
  config.kind === "read" && isRecord(config.root["mcpServers"]) ? config.root["mcpServers"] : {};

const replaceFile = async (file: string, content: string, mode: number | undefined) => {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temp = join(dirname(file), `.mcp_config.json.gram-${randomBytes(6).toString("hex")}`);
  try {
    await writeFile(temp, content, { mode: mode ?? 0o600, flag: "wx" });
    if (mode !== undefined) await chmod(temp, mode);
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
};

/**
 * The person's own Antigravity MCP config, read and written in place. A write changes one server's
 * entry and keeps the rest of the file as it was: other servers, keys Gram doesn't know, and the
 * file's permissions (a new file is the owner's only, as entries can hold keys). The new file is
 * written beside the old one and renamed over it, so agy never reads half a file and a failed
 * write leaves the old one whole. A file Gram can't parse is never written over, and no error
 * quotes it. Writes go one at a time, so two of them can't each drop the other's server.
 */
export const antigravityMcpConfig = (file: string): AgentMcpConfig => {
  const writes = Semaphore.makeUnsafe(1);
  const change = (
    name: string,
    entry: Record<string, unknown> | undefined,
  ): Effect.Effect<void, AgentUnavailable> =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const config = yield* readConfig(file);
        const servers = serversOf(config);
        if (entry === undefined && !Object.hasOwn(servers, name)) {
          return yield* unavailable(`Antigravity has no server called ${name}.`);
        }
        const { [name]: _replaced, ...others } = servers;
        const root = config.kind === "read" ? config.root : {};
        const next = {
          ...root,
          mcpServers: entry === undefined ? others : { ...servers, [name]: entry },
        };
        yield* Effect.tryPromise({
          try: () =>
            replaceFile(
              file,
              `${JSON.stringify(next, null, 2)}\n`,
              config.kind === "read" ? config.mode : undefined,
            ),
          catch: () =>
            unavailable("Couldn't write Antigravity's ~/.gemini/config/mcp_config.json."),
        });
      }),
    );
  return {
    add: ({ name }, server) => {
      const native = antigravityServerEntry(server);
      return "unsupported" in native
        ? Effect.fail(unavailable(native.unsupported))
        : change(name, native.entry);
    },
    remove: ({ name }) => change(name, undefined),
    list: () =>
      readConfig(file).pipe(
        Effect.map((config) =>
          Object.entries(serversOf(config)).flatMap(([name, entry]): ConfiguredServer[] => {
            const described = describeAntigravityEntry(entry);
            return described === undefined ? [] : [{ ...described, name, scope: "user" }];
          }),
        ),
      ),
    signIn: () =>
      Effect.fail(
        unavailable(
          "Antigravity signs in to an MCP server itself when it first uses it. Run agy in a terminal to sign in.",
        ),
      ),
  };
};
