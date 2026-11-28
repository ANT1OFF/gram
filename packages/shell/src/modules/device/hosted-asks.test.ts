// What waits on the person here goes only where they authorized it: one workspace of a server
// signed in to, from the local workspaces chosen for it, with that sign-in's `asks:mirror` token.
// Main rebuilds every batch from what an ask may carry before it leaves, and refuses the rest.

import type { HostedDiscovery, HostedWorkspace } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import type { HostedScope, TokenKeeper } from "./hosted.ts";
import { type AsksChoice, asksDecisions, hostedAsks } from "./hosted-asks.ts";
import { devicePrivateKeyFrom, generateDeviceKey } from "./keys.ts";

const ORIGIN = "https://hosted.example.test";
const key = devicePrivateKeyFrom(generateDeviceKey().privateKeyPem);
const workspaces = [
  { id: "hw-1", name: "One", organisation: "Acme" },
  { id: "hw-2", name: "Two", organisation: "Acme" },
] as unknown as ReadonlyArray<HostedWorkspace>;
const allowed: AsksChoice = {
  mark: "mark-ada",
  workspaceId: "hw-1",
  local: [{ id: "ws-a", name: "Here A" }],
};

const batch = (events: ReadonlyArray<Record<string, unknown>>) => ({
  v: 1,
  source: "src-1",
  events: events.map((event, index) => ({ seq: index + 1, at: 1_800_000_000_000, ...event })),
});
const opened = (workspaceId = "ws-a") => ({
  type: "ask.opened",
  threadId: "thr-a",
  workspaceId,
  actor: { kind: "person", id: "ada" },
  data: {
    id: "d-0123456789abcdef0123456789abcdef",
    kind: "wait",
    wait: "draft",
    shown: "r0",
    title: "Action waiting",
    body: "SECRET_BODY",
    copy: "SECRET_COPY",
    link: "https://x.test/?sig=SECRET",
  },
});

const setup = (
  server: {
    asks?: AsksChoice | undefined;
    signedOut?: boolean;
    paused?: boolean;
    mark?: string;
  } = {},
) => {
  const discovery = {
    name: "Example hosted",
    asks_endpoint: `${ORIGIN}/desktop/asks`,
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
    return new Response(JSON.stringify({ ack: 1 }), {
      headers: { "content-type": "application/json" },
    });
  };
  const held = {
    origin: ORIGIN,
    discovery,
    key,
    keeper,
    limits: { paused: () => server.paused === true },
    workspaces,
    machineMark: server.mark ?? "mark-ada",
    asks: "asks" in server ? server.asks : allowed,
  };
  const asks = hostedAsks({
    servers: () => [held],
    callsOf: () => ({ discovery, keeper, key, fetch }),
  });
  const decisions = asksDecisions({
    known: (origin) => (origin === ORIGIN ? held : undefined),
    save: async () => undefined,
    changed: () => undefined,
  });
  return { asks, decisions, held, sent, scopes };
};

describe("a computer's asks, as main sends them", () => {
  it("go to the authorized workspace with that sign-in, rebuilt to a kind and a fixed title", async () => {
    const { asks, sent, scopes } = setup();
    expect(asks.asksTargets()).toEqual([
      {
        origin: ORIGIN,
        server: "Example hosted",
        workspaceId: "hw-1",
        workspace: "One",
        account: "mark-ada",
        local: ["ws-a"],
      },
    ]);
    expect(await asks.sendAsks(ORIGIN, "hw-1", "mark-ada", batch([opened()]))).toEqual({
      ok: true,
      ack: 1,
    });
    expect(scopes).toEqual(["asks:mirror"]);
    expect(sent[0]).toMatchObject({
      url: `${ORIGIN}/desktop/asks`,
      headers: { authorization: "DPoP at" },
      body: {
        workspaceId: "hw-1",
        batch: {
          v: 1,
          source: "src-1",
          events: [
            {
              seq: 1,
              at: 1_800_000_000_000,
              type: "ask.opened",
              data: {
                id: "d-0123456789abcdef0123456789abcdef",
                kind: "wait",
                wait: "draft",
                shown: "r0",
                title: "Action waiting",
              },
            },
          ],
        },
      },
    });
    const text = JSON.stringify(sent);
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("ws-a");
    expect(text).not.toContain("actor");
  });

  it("go nowhere but the exact target allowed, and nothing but what an ask may carry", async () => {
    // Signed in again there as someone else: what Ada allowed allows nothing.
    for (const server of [
      { asks: undefined },
      { signedOut: true },
      { paused: true },
      { mark: "mark-bob" },
    ]) {
      const { asks, sent } = setup(server);
      expect(asks.asksTargets()).toEqual([]);
      expect((await asks.sendAsks(ORIGIN, "hw-1", "mark-ada", batch([opened()]))).ok).toBe(false);
      expect(sent).toEqual([]);
    }
    const { asks, sent } = setup();
    expect((await asks.sendAsks(ORIGIN, "hw-2", "mark-ada", batch([opened()]))).ok).toBe(false);
    expect((await asks.sendAsks(ORIGIN, "hw-1", "bob", batch([opened()]))).ok).toBe(false);
    // A title anyone wrote, an ask of a local workspace not chosen, or any other event, refuses
    // the whole batch.
    const written = batch([
      { ...opened(), data: { ...opened().data, title: "cat ~/.aws/credentials" } },
    ]);
    expect((await asks.sendAsks(ORIGIN, "hw-1", "mark-ada", written)).ok).toBe(false);
    // A local id, or a tool's name, never leaves: main takes only tokens and the five labels.
    for (const data of [{ id: "wt:thr-a:w-1" }, { title: "Approval: mcp__acme__read" }]) {
      const refused = batch([{ ...opened(), data: { ...opened().data, ...data } }]);
      expect((await asks.sendAsks(ORIGIN, "hw-1", "mark-ada", refused)).ok).toBe(false);
    }
    expect((await asks.sendAsks(ORIGIN, "hw-1", "mark-ada", batch([opened("ws-b")]))).ok).toBe(
      false,
    );
    expect(
      (
        await asks.sendAsks(
          ORIGIN,
          "hw-1",
          "mark-ada",
          batch([{ type: "message", workspaceId: "ws-a", data: { id: "m1" } }]),
        )
      ).ok,
    ).toBe(false);
    const huge = batch(
      Array.from({ length: 200 }, () => ({
        type: "sink.started",
        data: {
          openAsks: Array.from({ length: 2000 }, (_, at) => ({
            id: `d-${at.toString(16).padStart(32, "0")}`,
          })),
        },
      })),
    );
    expect((await asks.sendAsks(ORIGIN, "hw-1", "mark-ada", huge)).ok).toBe(false);
    expect(sent).toEqual([]);
  });

  it("stop at once when stopped, and are allowed only to a workspace of the person's there", async () => {
    const { asks, decisions, sent } = setup();
    await decisions.stopAsks(ORIGIN);
    expect((await asks.sendAsks(ORIGIN, "hw-1", "mark-ada", batch([opened()]))).ok).toBe(false);
    expect(sent).toEqual([]);
    expect(
      (await decisions.allowAsks(ORIGIN, { workspaceId: "hw-9", local: allowed.local })).ok,
    ).toBe(false);
    expect((await decisions.allowAsks(ORIGIN, { workspaceId: "hw-1", local: [] })).ok).toBe(false);
    expect(asks.asksTargets()).toEqual([]);
    expect(
      await decisions.allowAsks(ORIGIN, { workspaceId: "hw-1", local: allowed.local }),
    ).toEqual({ ok: true });
    expect(asks.asksTargets()).toHaveLength(1);
  });
});
