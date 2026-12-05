import type { ConfiguredServer, McpServerConfig, McpTarget } from "@gram/contracts";

/** An agent's entry for a server, or why the agent can't run one like it. */
export type NativeEntry =
  | { readonly entry: Record<string, unknown> }
  | { readonly unsupported: string };

const withValues = (key: string, map: Readonly<Record<string, string>> | undefined) =>
  map === undefined || Object.keys(map).length === 0 ? {} : { [key]: { ...map } };

/** Claude Code's `mcpServers` entry, as `claude mcp add-json` takes it. */
export const claudeServerEntry = (config: McpServerConfig): Record<string, unknown> =>
  config.type === "stdio"
    ? { type: "stdio", command: config.command, args: config.args ?? [], env: config.env ?? {} }
    : { type: config.type, url: config.url, ...withValues("headers", config.headers) };

/**
 * Codex's `[mcp_servers.<name>]` table. Codex speaks streamable HTTP to a `url` and has no SSE
 * client, so an SSE server is refused rather than written as something that can never connect.
 */
export const codexServerEntry = (config: McpServerConfig): NativeEntry => {
  if (config.type === "sse") {
    return { unsupported: "Codex connects over streamable HTTP only, not SSE." };
  }
  return {
    entry:
      config.type === "stdio"
        ? {
            command: config.command,
            ...(config.args === undefined || config.args.length === 0
              ? {}
              : { args: [...config.args] }),
            ...withValues("env", config.env),
          }
        : { url: config.url, ...withValues("http_headers", config.headers) },
  };
};

/**
 * Antigravity's `mcpServers` entry, in the keys `agy mcp add` writes (`serverUrl` for a URL).
 * Antigravity speaks streamable HTTP only, so an SSE server is refused rather than written as one
 * that can never connect.
 */
export const antigravityServerEntry = (config: McpServerConfig): NativeEntry => {
  if (config.type === "sse") {
    return {
      unsupported:
        "Antigravity connects over streamable HTTP only, not SSE. Use the server's HTTP address, or run an SSE bridge as a stdio server.",
    };
  }
  return {
    entry:
      config.type === "stdio"
        ? {
            command: config.command,
            ...(config.args === undefined || config.args.length === 0
              ? {}
              : { args: [...config.args] }),
            ...withValues("env", config.env),
          }
        : { serverUrl: config.url, ...withValues("headers", config.headers) },
  };
};

/** `config` as `target` keeps it. */
export const nativeServerEntry = (target: McpTarget, config: McpServerConfig): NativeEntry =>
  target === "claude"
    ? { entry: claudeServerEntry(config) }
    : target === "codex"
      ? codexServerEntry(config)
      : antigravityServerEntry(config);

/** What an entry says about its server; the name, scope and sign-in come from where it was found. */
export type ServerDescription = Omit<ConfiguredServer, "name" | "scope" | "signedIn">;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

const strings = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const holdsValues = (...maps: ReadonlyArray<unknown>) =>
  maps.some((map) =>
    isRecord(map) ? Object.keys(map).length > 0 : map !== undefined && map !== null,
  );

const local = (command: string, args: ReadonlyArray<string>, carriesValues: boolean) => ({
  transport: "stdio" as const,
  command,
  ...(args.length === 0 ? {} : { args }),
  carriesValues,
});

const switchedOff = (entry: Record<string, unknown>) =>
  entry["enabled"] === false ? { disabled: true } : {};

/** An entry of Claude Code's `mcpServers`; one without `type` but with a `command` is stdio. */
export const describeClaudeEntry = (entry: unknown): ServerDescription | undefined => {
  if (!isRecord(entry)) return undefined;
  const command = text(entry["command"]);
  const type = entry["type"] ?? (command === undefined ? undefined : "stdio");
  if (type === "stdio" && command !== undefined) {
    return local(command, strings(entry["args"]), holdsValues(entry["env"]));
  }
  const url = text(entry["url"]);
  return {
    transport: type === "http" || type === "sse" ? type : "other",
    ...(url === undefined ? {} : { url }),
    carriesValues: holdsValues(entry["headers"]),
  };
};

/**
 * A `[mcp_servers.<name>]` table of Codex's. `bearer_token_env_var` and `env_http_headers` name
 * variables rather than hold values, but a copy without them wouldn't authenticate either.
 */
export const describeCodexEntry = (entry: unknown): ServerDescription | undefined => {
  if (!isRecord(entry)) return undefined;
  const command = text(entry["command"]);
  if (command !== undefined) {
    const cwd = text(entry["cwd"]);
    return {
      ...local(command, strings(entry["args"]), holdsValues(entry["env"])),
      ...(cwd === undefined ? {} : { cwd }),
      ...switchedOff(entry),
    };
  }
  const url = text(entry["url"]);
  if (url === undefined) return undefined;
  return {
    transport: "http",
    url,
    carriesValues: holdsValues(
      entry["http_headers"],
      entry["env_http_headers"],
      entry["bearer_token_env_var"],
    ),
    ...switchedOff(entry),
  };
};

/**
 * An entry of Antigravity's `mcpServers`: a `command` (with `args`, `env`) is stdio, a `url` (or
 * the `serverUrl` its CLI writes) is streamable HTTP, and `disabled: true` switches it off. Any
 * other entry is `other`, so it is still listed and nothing is added over it unseen.
 */
export const describeAntigravityEntry = (entry: unknown): ServerDescription => {
  if (!isRecord(entry)) return { transport: "other", carriesValues: false };
  const off = entry["disabled"] === true ? { disabled: true } : {};
  const command = text(entry["command"]);
  if (command !== undefined) {
    return {
      ...local(command, strings(entry["args"]), holdsValues(entry["env"])),
      ...off,
    };
  }
  const url = text(entry["url"]) ?? text(entry["serverUrl"]);
  return {
    transport: url === undefined ? "other" : "http",
    ...(url === undefined ? {} : { url }),
    carriesValues: holdsValues(entry["headers"]) || holdsValues(entry["env"]),
    ...off,
  };
};
