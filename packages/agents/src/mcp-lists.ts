import { connectorListed, type ConnectorIdentity, type SessionMcpServer } from "@gram/contracts";
import type { ConnectorStatus, OpenSessionOptions } from "./host.ts";

/** The lists a session was opened with. */
export type McpLists = Pick<OpenSessionOptions, "mcpAllowlist" | "mcpDenylist">;

/** Whether `o` narrows the session's servers at all. */
export const narrowsMcp = (o: McpLists): boolean =>
  o.mcpAllowlist !== undefined || (o.mcpDenylist ?? []).length > 0;

/** Whether a session opened with `o`'s lists leaves `server` out; a denylist entry wins. */
export const listsLeaveOut = (o: McpLists, server: ConnectorIdentity): boolean =>
  (o.mcpAllowlist !== undefined && !connectorListed(o.mcpAllowlist, server)) ||
  (o.mcpDenylist !== undefined && connectorListed(o.mcpDenylist, server));

/** The lists as `AgentConnectors` reports them, so a view can say a server was left out. */
export const reportedLists = (
  o: McpLists,
): { readonly allowlist?: ReadonlyArray<string>; readonly denylist?: ReadonlyArray<string> } => ({
  ...(o.mcpAllowlist === undefined ? {} : { allowlist: o.mcpAllowlist }),
  ...(o.mcpDenylist === undefined || o.mcpDenylist.length === 0 ? {} : { denylist: o.mcpDenylist }),
});

/**
 * The shared servers (`OpenSessionOptions.sharedMcpServers`) a session is given, less any whose
 * name a server the host adds holds: Gram's app tools (`taken`, which an ACP agent names per
 * session), the agent's own same-named servers, and `mcpServer`. Which shared servers a session
 * may have at all is decided before they are sent (`sharedServersForSession`).
 */
export const sharedServersFor = (
  o: Pick<OpenSessionOptions, "sharedMcpServers" | "mcpServer">,
  taken: ReadonlyArray<string>,
): ReadonlyArray<SessionMcpServer> => {
  const names = new Set(
    [...taken, ...(o.mcpServer === undefined ? [] : [o.mcpServer.name])].map((name) =>
      name.toLowerCase(),
    ),
  );
  return (o.sharedMcpServers ?? []).filter((server) => !names.has(server.name.toLowerCase()));
};

/**
 * A connector's status with every value `o`'s shared servers were given (a stdio server's env, a
 * proxied one's session token) replaced by its server's name, so an agent that echoes one in a
 * connector error never puts it in an event, a log or the UI.
 */
export const withoutSharedValues = (
  o: Pick<OpenSessionOptions, "sharedMcpServers">,
): ((status: ConnectorStatus) => ConnectorStatus) => {
  const forms = (o.sharedMcpServers ?? [])
    .flatMap((server) =>
      Object.values((server.type === "stdio" ? server.env : undefined) ?? {}).map(
        (value) => [value, `<${server.name}>`] as const,
      ),
    )
    .filter(([value]) => value.length > 1)
    .toSorted((a, b) => b[0].length - a[0].length);
  return (status) =>
    status.error === undefined || forms.length === 0
      ? status
      : {
          ...status,
          error: forms.reduce((said, [value, name]) => said.replaceAll(value, name), status.error),
        };
};
