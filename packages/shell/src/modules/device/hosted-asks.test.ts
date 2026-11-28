// What waits on the person here goes to one hosted server signed in to, with that sign-in's
// `asks:mirror` token, into one of their workspaces there, and nowhere else.

import type { HostedDiscovery, HostedWorkspace } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import type { HostedScope, TokenKeeper } from "./hosted.ts";
import { hostedAsks } from "./hosted-asks.ts";
import { devicePrivateKeyFrom, generateDeviceKey } from "./keys.ts";

const ORIGIN = "https://hosted.example.test";
const key = devicePrivateKeyFrom(generateDeviceKey().privateKeyPem);
const workspace = { id: "ws-1", name: "One", organisation: "Acme" } as HostedWorkspace;

const setup = (server: { asks?: boolean; signedOut?: boolean; paused?: boolean } = {}) => {
  const discovery = {
    name: "Example hosted",
    ...(server.asks === false ? {} : { asks_endpoint: `${ORIGIN}/desktop/asks` }),
  } as unknown as HostedDiscovery;
  const scopes: HostedScope[] = [];
  const keeper = {
    subject: "ada",
    token: async (scope: HostedScope) => {
      scopes.push(scope);
      return {
        ok: true as const,
        token: { accessToken: "at", tokenType: "DPoP" as const, expiresAt: 0, subject: "ada" },
      };
    },
    nonce: {},
    signedOut: () => server.signedOut === true,
  } as unknown as TokenKeeper;
  const sent: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: String(url),
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body)),
    });
    return new Response(JSON.stringify({ ack: 3 }), {
      headers: { "content-type": "application/json" },
    });
  };
  const held = {
    origin: ORIGIN,
    discovery,
    key,
    keeper,
    limits: { paused: () => server.paused === true },
    workspaces: [workspace],
  };
  const asks = hostedAsks({
    servers: () => [held],
    callsOf: () => ({ discovery, keeper, key, fetch }),
  });
  return { asks, sent, scopes };
};

describe("a computer's asks", () => {
  it("go to the server signed in to, with its own sign-in, into the person's workspace", async () => {
    const { asks, sent, scopes } = setup();
    expect(asks.asksTarget()).toEqual({
      origin: ORIGIN,
      server: "Example hosted",
      workspaceId: "ws-1",
      workspace: "One",
    });
    const batch = { v: 1, source: "s", events: [] };
    expect(await asks.sendAsks(ORIGIN, "ws-1", batch)).toEqual({ ok: true, ack: 3 });
    expect(scopes).toEqual(["asks:mirror"]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      url: `${ORIGIN}/desktop/asks`,
      headers: { authorization: "DPoP at" },
      body: { workspaceId: "ws-1", batch },
    });
    expect(sent[0]!.headers["dpop"]).toBeDefined();
  });

  it("go nowhere when signed out, paused, not taken there, or named for elsewhere", async () => {
    for (const server of [{ signedOut: true }, { paused: true }, { asks: false }]) {
      const { asks, sent } = setup(server);
      expect(asks.asksTarget()).toBeUndefined();
      expect((await asks.sendAsks(ORIGIN, "ws-1", {})).ok).toBe(false);
      expect(sent).toEqual([]);
    }
    const { asks, sent } = setup();
    expect((await asks.sendAsks("https://other.example.test", "ws-1", {})).ok).toBe(false);
    expect((await asks.sendAsks(ORIGIN, "ws-not-mine", {})).ok).toBe(false);
    expect(sent).toEqual([]);
  });
});
