import type { SettingSource } from "@anthropic-ai/claude-agent-sdk";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { coveredBy } from "@gram/contracts";
import type { McpLists } from "../mcp-lists.ts";

const mcpServerEntry = (entry: string): { serverName: string } | { serverUrl: string } =>
  entry.includes("://") ? { serverUrl: entry } : { serverName: entry };

/**
 * Claude Code's user settings folder for a session's environment: `CLAUDE_CONFIG_DIR`, else
 * `.claude` in the home it is given, `HOME` or, on Windows, where `os.homedir()` looks without one,
 * `USERPROFILE`; `undefined` with none, so nothing else is read.
 */
export const claudeSettingsDir = (env: Readonly<Record<string, string | undefined>>) => {
  const home = env["HOME"] || env["USERPROFILE"];
  return env["CLAUDE_CONFIG_DIR"] || (home ? join(home, ".claude") : undefined);
};

/**
 * What another settings source adds to an allowlist, to be denied: Claude Code unions every
 * source's `allowedMcpServers`, so the user's settings or a repo's `.claude/settings.json` listing a
 * server widens Gram's list to it (measured on SDK 0.3.292: a repo's `beta` beside a flag list of `alpha` loaded both),
 * while `deniedMcpServers` wins over every allowlist. An entry `allowlist` already lets through
 * isn't a widening and stays; one by command or an unknown shape is denied as written.
 */
export const widenedEntries = (
  allowlist: ReadonlyArray<string>,
  added: ReadonlyArray<unknown>,
): ReadonlyArray<object> =>
  added.flatMap((entry): ReadonlyArray<object> => {
    if (typeof entry !== "object" || entry === null) return [];
    const record = Predicate.isObject(entry) ? entry : {};
    const as =
      typeof record["serverName"] === "string"
        ? record["serverName"]
        : typeof record["serverUrl"] === "string"
          ? record["serverUrl"]
          : undefined;
    return as !== undefined && coveredBy(allowlist, as) ? [] : [entry];
  });

/** Every settings source Claude Code reads on its own. */
export const ALL_SETTING_SOURCES: ReadonlyArray<SettingSource> = ["user", "project", "local"];

const decodeAllowedMcpServers = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ allowedMcpServers: Schema.optionalKey(Schema.Array(Schema.Unknown)) }),
  ),
);

/** The `allowedMcpServers` entries of the settings files `sources` names (all, when `undefined`). */
export const otherAllowlists = async (
  cwd: string,
  userDir: string | undefined,
  sources: ReadonlyArray<SettingSource> | undefined,
): Promise<ReadonlyArray<unknown>> => {
  const files: ReadonlyArray<{ readonly source: SettingSource; readonly path: string }> = [
    ...(userDir === undefined
      ? []
      : [{ source: "user" as const, path: join(userDir, "settings.json") }]),
    { source: "project", path: join(cwd, ".claude", "settings.json") },
    { source: "local", path: join(cwd, ".claude", "settings.local.json") },
  ];
  const found: Array<unknown> = [];
  for (const { source, path } of files) {
    if (sources !== undefined && !sources.includes(source)) continue;
    const text = await readFile(path, "utf8").catch(() => undefined);
    if (text === undefined) continue;
    const listed = decodeAllowedMcpServers(text);
    if (Option.isSome(listed)) found.push(...(listed.value.allowedMcpServers ?? []));
  }
  return found;
};

/** The session's MCP lists as Claude Code's settings take them, what another file widens denied. */
export const mcpListSettings = (
  o: McpLists,
  widened: ReadonlyArray<object> = [],
): {
  allowedMcpServers?: Array<{ serverName: string } | { serverUrl: string }>;
  deniedMcpServers?: Array<object>;
} => {
  const denied = [...(o.mcpDenylist ?? []).map(mcpServerEntry), ...widened];
  return {
    ...(o.mcpAllowlist === undefined
      ? {}
      : { allowedMcpServers: o.mcpAllowlist.map(mcpServerEntry) }),
    ...(denied.length === 0 ? {} : { deniedMcpServers: denied }),
  };
};
