import * as RpcGroup from "effect/rpc/RpcGroup";
import { AgentRuntimeRpcs } from "./rpc/agent-runtime.ts";
import { AppRpcs } from "./rpc/app.ts";
import { BrowserViewRpcs } from "./rpc/browser-view.ts";
import { ComposerRpcs } from "./rpc/composer.ts";
import { ComputerViewRpcs } from "./rpc/computer-view.ts";
import { ConnectorRpcs } from "./rpc/connectors.ts";
import { DreamRpcs } from "./rpc/dreams.ts";
import { FileRpcs } from "./rpc/files.ts";
import { GitRpcs } from "./rpc/git.ts";
import { HostedCompanionRpcs } from "./rpc/hosted-companion.ts";
import { OrchestrationRpcs } from "./rpc/orchestration.ts";
import { PageRpcs } from "./rpc/pages.ts";
import { ProjectRpcs } from "./rpc/projects.ts";
import { SettingsRpcs } from "./rpc/settings.ts";
import { SideChatRpcs } from "./rpc/side-chat.ts";
import { TerminalRpcs } from "./rpc/terminal.ts";
import { ThreadRpcs } from "./rpc/threads.ts";

/**
 * Every domain's group. A tag belongs to exactly one: `merge` keeps the last of two RPCs with the
 * same tag, so a test checks that none is shared.
 */
export const GramRpcGroups: readonly [
  typeof AgentRuntimeRpcs,
  typeof AppRpcs,
  typeof BrowserViewRpcs,
  typeof ComposerRpcs,
  typeof ComputerViewRpcs,
  typeof ConnectorRpcs,
  typeof DreamRpcs,
  typeof FileRpcs,
  typeof GitRpcs,
  typeof HostedCompanionRpcs,
  typeof OrchestrationRpcs,
  typeof PageRpcs,
  typeof ProjectRpcs,
  typeof SettingsRpcs,
  typeof SideChatRpcs,
  typeof TerminalRpcs,
  typeof ThreadRpcs,
] = [
  AgentRuntimeRpcs,
  AppRpcs,
  BrowserViewRpcs,
  ComposerRpcs,
  ComputerViewRpcs,
  ConnectorRpcs,
  DreamRpcs,
  FileRpcs,
  GitRpcs,
  HostedCompanionRpcs,
  OrchestrationRpcs,
  PageRpcs,
  ProjectRpcs,
  SettingsRpcs,
  SideChatRpcs,
  TerminalRpcs,
  ThreadRpcs,
];

/** The whole wire surface, served over one WebSocket: every domain's group, merged. */
export const GramRpcs: RpcGroup.RpcGroup<RpcGroup.Rpcs<(typeof GramRpcGroups)[number]>> =
  RpcGroup.make().merge(...GramRpcGroups);
export type GramRpcs = typeof GramRpcs;

export * from "./rpc/agent-runtime.ts";
export * from "./rpc/app.ts";
export * from "./rpc/browser-view.ts";
export * from "./rpc/composer.ts";
export * from "./rpc/computer-view.ts";
export * from "./rpc/connectors.ts";
export * from "./rpc/dreams.ts";
export * from "./rpc/files.ts";
export * from "./rpc/git.ts";
export * from "./rpc/hosted-companion.ts";
export * from "./rpc/orchestration.ts";
export * from "./rpc/pages.ts";
export * from "./rpc/projects.ts";
export * from "./rpc/settings.ts";
export * from "./rpc/side-chat.ts";
export * from "./rpc/terminal.ts";
export * from "./rpc/threads.ts";
