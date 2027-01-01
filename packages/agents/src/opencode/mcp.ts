import * as Predicate from "effect/Predicate";
import { createHash } from "node:crypto";
import type { SessionMcpServer } from "@gram/contracts";
import { APP_TOOLS_SERVER_NAME } from "../app-tools.ts";
import type { OpenSessionOptions } from "../host.ts";
import type { OpenCodeConfiguredServer } from "./client.ts";
import { listsLeaveOut, sharedServersFor } from "../mcp-lists.ts";

/**
 * The variable the app tools' bearer travels in, so the inline config names it (`{env:…}`) rather
 * than holding it, and the tools' shell starts without it (`SERVER_SECRETS`).
 */
export const APP_TOOLS_AUTH_ENV = "GRAM_OPENCODE_MCP_AUTH";

/** What one thread's `opencode serve` is started with for MCP: its config and the values it names. */
export interface OpenCodeMcp {
  /**
   * OpenCode's `mcp.servers` config, by server name. Each has `codemode` off, so the model is given
   * its tools by name rather than through OpenCode's `execute`.
   */
  readonly servers: Readonly<Record<string, unknown>>;
  readonly env: Readonly<Record<string, string>>;
  /** Tells two configs apart without holding the bearer, for keying a thread's server. */
  readonly fingerprint: string;
}

const entryOf = (server: SessionMcpServer) =>
  server.type === "http"
    ? { type: "remote", url: server.url, codemode: false }
    : { type: "local", command: [server.command, ...server.args], codemode: false };

/**
 * The MCP servers an OpenCode session is given, in OpenCode's own config: Gram's app tools (their
 * bearer read from `APP_TOOLS_AUTH_ENV`), the session's one `mcpServer`, and its shared servers
 * (`sharedServersFor`). `undefined` when there are none. Only for a server of the thread's
 * own: the bearer binds every call to that thread, so a server other threads share never gets it.
 * The user's own `~/.config/opencode` still loads under it, so each server of theirs
 * (`configured`) that the session's lists leave out is turned off here.
 *
 * A shared server that carries a value or a proxy token is never here: OpenCode starts every MCP
 * server, LSP and formatter with its whole environment, this config included (`valuesWithheld`).
 */
export const openCodeMcpFor = (
  o: OpenSessionOptions,
  configured: ReadonlyArray<OpenCodeConfiguredServer> = [],
): OpenCodeMcp | undefined => {
  if (o.confineWrites === true || o.dreamFilesOnly === true) return undefined;
  const shared = sharedServersFor(o, [APP_TOOLS_SERVER_NAME]).filter(
    (server) =>
      (server.type === "stdio" ? server.env : server.headers) === undefined &&
      !listsLeaveOut(o, server),
  );
  const servers: Record<string, unknown> = {
    ...Object.fromEntries(
      configured
        .filter((server) => listsLeaveOut(o, server))
        .map(({ name, url }) => [
          name,
          url === undefined
            ? { type: "local", command: ["false"], disabled: true }
            : { type: "remote", url, disabled: true },
        ]),
    ),
    ...(o.mcpServer === undefined
      ? {}
      : { [o.mcpServer.name]: { type: "remote", url: o.mcpServer.url, codemode: false } }),
    ...Object.fromEntries(shared.map((server) => [server.name, entryOf(server)])),
  };
  const env: Record<string, string> = {};
  if (o.mcp !== undefined) {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(o.mcp.headers)) {
      if (name.toLowerCase() === "authorization") {
        env[APP_TOOLS_AUTH_ENV] = value;
        headers[name] = `{env:${APP_TOOLS_AUTH_ENV}}`;
      } else headers[name] = value;
    }
    servers[APP_TOOLS_SERVER_NAME] = { type: "remote", url: o.mcp.url, headers, codemode: false };
  }
  if (Object.keys(servers).length === 0) return undefined;
  return {
    servers,
    env,
    fingerprint: createHash("sha256")
      .update(JSON.stringify([servers, env]))
      .digest("hex")
      .slice(0, 16),
  };
};

/** `config` (OpenCode's inline config, as JSON, or none) with `mcp`'s servers added. */
export const withMcp = (config: string | undefined, mcp: OpenCodeMcp | undefined) => {
  if (mcp === undefined) return config;
  const base: unknown = config === undefined ? {} : JSON.parse(config);
  return JSON.stringify({
    ...(Predicate.isObject(base) ? base : {}),
    mcp: { servers: mcp.servers },
  });
};
