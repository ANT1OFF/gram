import type { SessionMcpServer } from "@gram/contracts";
import type { OpenSessionOptions } from "../host.ts";
import { sharedServersFor } from "../mcp-lists.ts";
import { APP_TOOL_SERVER } from "./apptools.ts";
import { claudeUserConfigPath, readClaudeConfiguredServers } from "./mcp-config-file.ts";

type ClaudeEntry =
  | { readonly type: "http"; readonly url: string }
  | { readonly type: "stdio"; readonly command: string; readonly args: ReadonlyArray<string> };

const entryOf = (server: SessionMcpServer): ClaudeEntry =>
  server.type === "http"
    ? { type: "http", url: server.url }
    : { type: "stdio", command: server.command, args: [...server.args] };

/**
 * The servers a Claude session is given beside its own config's, as the SDK's `mcpServers` takes
 * them: its one `mcpServer` (never a confined session's) and its shared servers. A shared server
 * whose name Claude Code's own config for the session's folder has is left to that one: replacing
 * the user's own entry under them would be a surprise. Only read when there are shared servers.
 */
export const givenServers = async (
  o: OpenSessionOptions,
  home: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<Record<string, ClaudeEntry>> => {
  const offered = sharedServersFor(o, [APP_TOOL_SERVER]);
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
