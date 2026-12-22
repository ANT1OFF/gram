import type { AgentConnectors, ConnectorsSeen, ConnectorStatus } from "@gram/agents";
import type { AgentUnavailable } from "@gram/contracts";
import type { HostFailed } from "@gram/contracts/host";
import type * as Effect from "effect/Effect";
import { defined } from "../defined.ts";

/** The MCP connectors of a session a host runs, by the session's handle. */
export interface HostSessionConnectors {
  /** Every server's, or with `names` those alone (`AgentConnectors.statusOf`). */
  readonly status: (
    handle: string,
    names?: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<ConnectorStatus>, AgentUnavailable | HostFailed>;
  readonly reconnect: (
    handle: string,
    name: string,
  ) => Effect.Effect<void, AgentUnavailable | HostFailed>;
  readonly setEnabled: (
    handle: string,
    name: string,
    enabled: boolean,
  ) => Effect.Effect<"applied" | "restart", AgentUnavailable | HostFailed>;
  readonly authenticate: (
    handle: string,
    name: string,
  ) => Effect.Effect<
    { readonly authorizationUrl: string } | "started",
    AgentUnavailable | HostFailed
  >;
}

/** The status of the servers asked for: all of them without `names`, or where only all can be read. */
export const connectorsAsked = (
  connectors: Pick<AgentConnectors, "status" | "statusOf">,
  names: ReadonlyArray<string> | undefined,
): AgentConnectors["status"] =>
  names === undefined ? connectors.status : (connectors.statusOf?.(names) ?? connectors.status);

/** A connector's status as the host protocol carries it. */
export const connectorToWire = (status: ConnectorStatus) => defined({ ...status });

/** A session's report of its servers as the host protocol carries it. */
export const seenToWire = (seen: ConnectorsSeen) => ({
  detailed: seen.detailed,
  whole: seen.whole,
  connectors: seen.connectors.map(connectorToWire),
});
