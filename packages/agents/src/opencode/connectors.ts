import * as Effect from "effect/Effect";
import { AgentUnavailable } from "@gram/contracts";
import { APP_TOOLS_SERVER_NAME } from "../app-tools.ts";
import {
  BUILT_IN_TOGGLE_REASON,
  type AgentConnectors,
  type ConnectorStatus,
  type OpenSessionOptions,
} from "../host.ts";
import { reportedLists, withoutSharedValues } from "../mcp-lists.ts";
import type { OpenCodeClient } from "./client.ts";
import type { OpenCodeMcpStatus } from "./protocol.ts";

const STATUS: Readonly<Record<string, ConnectorStatus["status"]>> = {
  connected: "connected",
  pending: "pending",
  disabled: "disabled",
  failed: "failed",
  needs_auth: "needs-auth",
};

const SHARED_NOTE = "Other threads on this OpenCode see the change too.";
const LEFT_OUT = "This thread's list of MCP servers leaves it out.";
const SIGN_IN = "Sign in to it from OpenCode itself, then reconnect it here.";

export interface OpenCodeConnectorsOptions {
  readonly client: OpenCodeClient;
  readonly session: OpenSessionOptions;
  /** Whether the session's lists leave a server of OpenCode's own config out. */
  readonly leftOut: (name: string) => boolean;
  /** Other threads run on the same `opencode serve`. */
  readonly shared: boolean;
  /** The servers changed, so tools are named afresh. */
  readonly changed: () => Promise<void>;
}

const unavailable = (message: string) => new AgentUnavailable({ agent: "opencode", message });

const attempt = <A>(what: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      unavailable(`${what}: ${error instanceof Error ? error.message : String(error)}`),
  });

/** The session's MCP servers as OpenCode reports them, connected and disconnected through it. */
export const openCodeConnectors = (options: OpenCodeConnectorsOptions): AgentConnectors => {
  const { client, session } = options;
  const own = (name: string) => session.mcp !== undefined && name === APP_TOOLS_SERVER_NAME;
  const scrub = withoutSharedValues(session);
  const statusOf = ({ name, status, error }: OpenCodeMcpStatus): ConnectorStatus => ({
    name,
    status: STATUS[status] ?? "pending",
    ...(error === undefined ? {} : { error }),
    ...(own(name) ? { builtIn: true, toggleUnavailable: BUILT_IN_TOGGLE_REASON } : {}),
    ...(options.leftOut(name)
      ? { toggleUnavailable: LEFT_OUT, reconnectUnavailable: LEFT_OUT }
      : {}),
    ...(options.shared && !own(name) ? { toggleNote: SHARED_NOTE } : {}),
    signInUnavailable: SIGN_IN,
  });
  const connect = (name: string) =>
    options.leftOut(name)
      ? Effect.fail(unavailable(LEFT_OUT))
      : attempt(`Couldn't connect ${name}`, async () => {
          await client.connectMcp(session.cwd, name);
          await options.changed();
        });
  return {
    status: attempt("Couldn't read OpenCode's MCP servers", () =>
      client.mcpServers(session.cwd),
    ).pipe(Effect.map((servers) => servers.map((server) => scrub(statusOf(server))))),
    reconnect: connect,
    setEnabled: (name, enabled) => {
      if (enabled) return connect(name).pipe(Effect.as("applied" as const));
      if (own(name)) return Effect.fail(unavailable(BUILT_IN_TOGGLE_REASON));
      return attempt(`Couldn't turn ${name} off`, async () => {
        await client.disconnectMcp(session.cwd, name);
        await options.changed();
        return "applied" as const;
      });
    },
    ...reportedLists(session),
  };
};
