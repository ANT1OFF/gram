import type { SessionMcpServer } from "@gram/contracts";
import type { OpenSessionOptions } from "../host.ts";
import { sharedServersFor } from "../mcp-lists.ts";
import { APP_TOOL_SERVER } from "./apptools.ts";
import { claudeUserConfigPath, readClaudeConfiguredServers } from "./mcp-config-file.ts";

type ClaudeEntry =
  | {
      readonly type: "http";
      readonly url: string;
      readonly headers?: Readonly<Record<string, string>>;
    }
  | {
      readonly type: "stdio";
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly env?: Readonly<Record<string, string>>;
    };

const entryOf = (server: SessionMcpServer): ClaudeEntry =>
  server.type === "http"
    ? {
        type: "http",
        url: server.url,
        ...(server.headers === undefined ? {} : { headers: { ...server.headers } }),
      }
    : {
        type: "stdio",
        command: server.command,
        args: [...server.args],
        ...(server.env === undefined ? {} : { env: { ...server.env } }),
      };

const carriesValues = (server: SessionMcpServer) =>
  server.type === "stdio" ? server.env !== undefined : server.headers !== undefined;

/** Whether any of `given` carries a value, so it must reach Claude Code over stdin. */
export const givenCarryValues = (given: Readonly<Record<string, ClaudeEntry>>): boolean =>
  Object.values(given).some((entry) =>
    entry.type === "stdio" ? entry.env !== undefined : entry.headers !== undefined,
  );

/**
 * The servers a Claude session is given beside its own config's, as the SDK's `mcpServers` takes
 * them: its one `mcpServer` (never a confined session's) and its shared servers. A shared server
 * whose name Claude Code's own config for the session's folder has is left to that one: replacing
 * the user's own entry under them would be a surprise. Only read when there are shared servers.
 * A shared server that carries values is given only when `overStdin` (the CLI takes its servers
 * over stdin): on the command line, other users of the machine could read them.
 */
export const givenServers = async (
  o: OpenSessionOptions,
  home: string,
  env: Readonly<Record<string, string | undefined>>,
  overStdin: boolean,
): Promise<Record<string, ClaudeEntry>> => {
  const offered = sharedServersFor(o, [APP_TOOL_SERVER]).filter(
    (server) => overStdin || !carriesValues(server),
  );
  const own =
    offered.length === 0
      ? []
      : await readClaudeConfiguredServers(
          o.untrustedTree === true ? undefined : o.cwd,
          claudeUserConfigPath(home, env),
        );
  return {
    ...(o.mcpServer === undefined || o.confineWrites === true
      ? {}
      : { [o.mcpServer.name]: { type: "http", url: o.mcpServer.url } }),
    ...Object.fromEntries(
      offered
        .filter((server) => !own.some((mine) => mine.name === server.name))
        .map((server) => [server.name, entryOf(server)]),
    ),
  };
};
