import { connectorListed, type ConnectorIdentity, type SessionMcpServer } from "@gram/contracts";
import type { OpenSessionOptions } from "./host.ts";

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

const listedAs = (server: SessionMcpServer): ConnectorIdentity =>
  server.type === "http" ? { name: server.name, url: server.url } : { name: server.name };

/**
 * The shared servers (`OpenSessionOptions.sharedMcpServers`) a session opened with `o` takes, as
 * the user's own servers are taken: none for a confined session or a memory update, none for one
 * that takes none of the user's servers without tool search when it has none (`toolSearch`), and
 * otherwise those its lists keep. A name in `taken` (Gram's own server's, the agent's own servers')
 * or `mcpServer`'s stays with that server, and the shared one of that name is left out.
 */
export const sharedServersFor = (
  o: Pick<
    OpenSessionOptions,
    | "sharedMcpServers"
    | "mcpAllowlist"
    | "mcpDenylist"
    | "mcpServer"
    | "confineWrites"
    | "dreamFilesOnly"
    | "mcpNoneWithoutToolSearch"
  >,
  options: { readonly taken: ReadonlyArray<string>; readonly toolSearch: boolean },
): ReadonlyArray<SessionMcpServer> => {
  const offered = o.sharedMcpServers ?? [];
  if (offered.length === 0 || o.confineWrites === true || o.dreamFilesOnly === true) return [];
  if (o.mcpNoneWithoutToolSearch === true && !options.toolSearch) return [];
  const taken = new Set(
    [...options.taken, ...(o.mcpServer === undefined ? [] : [o.mcpServer.name])].map((name) =>
      name.toLowerCase(),
    ),
  );
  return offered.filter(
    (server) => !taken.has(server.name.toLowerCase()) && !listsLeaveOut(o, listedAs(server)),
  );
};
