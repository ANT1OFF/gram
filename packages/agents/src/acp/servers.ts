import { AgentUnavailable, type SessionMcpServer } from "@gram/contracts";

import type { OpenSessionOptions } from "../host.ts";
import { sharedServersFor } from "../mcp-lists.ts";
import { record } from "./json.ts";

const acpServerOf = (server: SessionMcpServer) =>
  server.type === "http"
    ? {
        type: "http",
        name: server.name,
        url: server.url,
        headers: Object.entries(server.headers ?? {}).map(([name, value]) => ({ name, value })),
      }
    : {
        name: server.name,
        command: server.command,
        args: [...server.args],
        env: Object.entries(server.env ?? {}).map(([name, value]) => ({ name, value })),
      };

/**
 * The servers an ACP session is given: Gram's app tools, the session's one `mcpServer`, and the
 * shared servers it keeps. Nothing from the user's own CLI configs: the agent runs in a home Gram
 * owns, so these are all it has.
 */
export const mcpServersOf = (options: OpenSessionOptions, appToolsServer: string) => [
  ...(options.mcp === undefined
    ? []
    : [
        {
          type: "http",
          name: appToolsServer,
          url: options.mcp.url,
          headers: Object.entries(options.mcp.headers).map(([name, value]) => ({ name, value })),
        },
      ]),
  ...(options.mcpServer === undefined
    ? []
    : [{ type: "http", name: options.mcpServer.name, url: options.mcpServer.url, headers: [] }]),
  ...sharedServersFor(options, [appToolsServer]).map(acpServerOf),
];

/**
 * Text from the agent with each address, command, argument and header or env value of `servers`
 * replaced by its server's name, as written and as JSON escapes it, so an agent that echoes the
 * config it was given never puts it in a log, an event or a thread. A one-character value is
 * replaced only where it stands quoted on its own (`"x"`), so ordinary words survive.
 */
export const scrubberFor = (servers: ReadonlyArray<Record<string, unknown>>) => {
  const values = servers.flatMap((server) => {
    const name = String(server["name"]);
    const pairs = [server["headers"], server["env"]].flatMap((list) =>
      Array.isArray(list) ? list.map((pair) => record(pair)["value"]) : [],
    );
    const args: ReadonlyArray<unknown> = Array.isArray(server["args"]) ? server["args"] : [];
    return [server["url"], server["command"], ...args, ...pairs].flatMap((value) =>
      typeof value === "string" && value !== "" ? [[value, name] as const] : [],
    );
  });
  const forms = values
    .flatMap(([value, name]) => {
      const escaped = JSON.stringify(value).slice(1, -1);
      return [
        [`"${escaped}"`, `"<${name}>"`],
        ...(value.length > 1
          ? [[escaped, `<${name}>`] as const, [value, `<${name}>`] as const]
          : []),
      ] as const;
    })
    .toSorted((a, b) => b[0].length - a[0].length);
  return (said: string): string =>
    forms.reduce((scrubbed, [form, name]) => scrubbed.replaceAll(form, name), said);
};

/** `error` with its message through `scrubberFor(servers)`. */
export const withoutServerConfig = (
  error: AgentUnavailable,
  servers: ReadonlyArray<Record<string, unknown>>,
): AgentUnavailable => {
  const message = scrubberFor(servers)(error.message);
  return message === error.message
    ? error
    : new AgentUnavailable({
        agent: error.agent,
        message,
        ...(error.reason === undefined ? {} : { reason: error.reason }),
      });
};
