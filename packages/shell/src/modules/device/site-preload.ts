import type { HostedSiteAgentLogin, HostedSiteBridge } from "@gram/contracts/desktop-bridge";
import { HOSTED_SITE_AGENT_LOGIN, HOSTED_SITE_TURN_GRANT } from "./site-channel.ts";

/**
 * The hosted site window's preload: `window.gramHostedSite`, two calls, and nothing of the app's
 * bridge. The main process decides each answer (`site-window.ts`).
 */
export const installHostedSiteBridge = (
  bridge: { exposeInMainWorld(name: string, api: unknown): void },
  ipc: { invoke(channel: string, ...args: unknown[]): Promise<unknown> },
): void => {
  const site: HostedSiteBridge = {
    turnGrant: async (threadId) =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- main answers this channel with the grant its handler builds
      (await ipc.invoke(HOSTED_SITE_TURN_GRANT, { threadId })) as Awaited<
        ReturnType<HostedSiteBridge["turnGrant"]>
      >,
    sendAgentLogin: async (request) => {
      const agent: unknown =
        typeof request === "object" && request !== null ? request.agent : undefined;
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- main answers this channel with an outcome and nothing else
      return (await ipc.invoke(HOSTED_SITE_AGENT_LOGIN, {
        agent: typeof agent === "string" ? agent : undefined,
      })) as HostedSiteAgentLogin;
    },
  };
  bridge.exposeInMainWorld("gramHostedSite", site);
};
