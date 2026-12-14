// The hosted site's preload passes main only the agent's name a page asks for, and the outcome
// main answers.

import { describe, expect, it } from "vitest";
import type { HostedSiteBridge } from "@gram/contracts/desktop-bridge";
import { HOSTED_SITE_AGENT_LOGIN } from "./site-channel.ts";
import { installHostedSiteBridge } from "./site-preload.ts";

const install = () => {
  const invoked: Array<{ channel: string; args: Array<unknown> }> = [];
  let site: HostedSiteBridge | undefined;
  installHostedSiteBridge(
    {
      exposeInMainWorld: (name, api) => {
        if (name === "gramHostedSite") site = api as HostedSiteBridge;
      },
    },
    {
      invoke: async (channel, ...args) => {
        invoked.push({ channel, args });
        return { outcome: "refused" };
      },
    },
  );
  return { site: site!, invoked };
};

describe("the hosted site's sendAgentLogin", () => {
  it("passes main the agent's name and nothing else the page put beside it", async () => {
    const { site, invoked } = install();
    const sly = { agent: "antigravity", origin: "https://elsewhere.example" } as never;
    expect(await site.sendAgentLogin?.(sly)).toEqual({ outcome: "refused" });
    expect(await site.sendAgentLogin?.({ agent: 7 } as never)).toEqual({ outcome: "refused" });
    expect(invoked).toEqual([
      { channel: HOSTED_SITE_AGENT_LOGIN, args: [{ agent: "antigravity" }] },
      { channel: HOSTED_SITE_AGENT_LOGIN, args: [{ agent: undefined }] },
    ]);
  });
});
