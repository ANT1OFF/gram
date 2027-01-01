import type { OpenSessionOptions } from "@gram/agents";
import type { AgentKind } from "@gram/contracts";
import type { HostSessionOpen } from "@gram/contracts/host";
import { defined } from "../defined.ts";

/** A session's options as its open crosses to the machine's host: what is data, and nothing else. */
export const openRequest = (
  handle: string,
  agent: AgentKind,
  o: OpenSessionOptions,
): HostSessionOpen =>
  defined({
    handle,
    agent,
    threadId: o.threadId,
    cwd: o.cwd,
    resumeId: o.resumeId,
    fork: o.fork,
    resumeAt: o.resumeAt,
    forkAtEnd: o.forkAtEnd,
    lastHeard: o.lastHeard,
    sessionId: o.sessionId,
    model: o.model,
    permissionMode: o.permissionMode,
    mcp: o.mcp === undefined ? undefined : { url: o.mcp.url, headers: { ...o.mcp.headers } },
    additionalDirectories: o.additionalDirectories,
    audience: o.audience,
    instructions: o.instructions,
    outwardGate: o.outwardGate,
    gateConnectors: o.gateConnectors,
    outwardLog: o.outwardLog,
    confineWrites: o.confineWrites,
    untrustedTree: o.untrustedTree,
    pinCwd: o.pinCwd,
    mcpAllowlist: o.mcpAllowlist,
    mcpDenylist: o.mcpDenylist,
    mcpServer: o.mcpServer === undefined ? undefined : { ...o.mcpServer },
    sharedMcpServers:
      o.sharedMcpServers === undefined
        ? undefined
        : o.sharedMcpServers.map((server) => ({ ...server })),
    mcpNoneWithoutToolSearch: o.mcpNoneWithoutToolSearch,
    noBlockingAsk: o.noBlockingAsk,
    peerMessaging: o.peerMessaging,
    browser: o.browser,
    browserSurfaces: o.browserSurfaces === undefined ? undefined : { ...o.browserSurfaces },
    browserAsk: o.browserAsk,
    personAnswersForms: o.personAnswersForms === true ? (true as const) : undefined,
    codexHome: o.codexHome,
    waitForPrevious: o.waitForPreviousSession === undefined ? undefined : true,
    dreamFilesOnly: o.dreamFilesOnly,
    readOnly: o.readOnly,
    commands: o.commands,
    sideOf: o.sideOf,
    browserScope:
      o.browserScope === undefined
        ? undefined
        : {
            ...(o.browserScope.sites === undefined ? {} : { sites: [...o.browserScope.sites] }),
            ...(o.browserScope.apps === undefined ? {} : { apps: [...o.browserScope.apps] }),
          },
  });
