// The server's site opens signed in: main asks the server for a one-time sign-in with the
// `site:session` token, and the window goes only to an address on the server's own origin, with
// the token and a proof of the device key made for that address and that token.

import { createHash } from "node:crypto";
import type { HostedDiscovery } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import type { HostedScope, TokenKeeper } from "./hosted.ts";
import { scopesAskedOf } from "./hosted-scopes.ts";
import { hostedSiteSignIn, SITE_NOT_ENDED, signOutOfSite } from "./hosted-site-sign-in.ts";
import { devicePrivateKeyFrom, devicePublicKeyText, generateDeviceKey } from "./keys.ts";

const ORIGIN = "https://hosted.example.test";
const TOKEN = "one-time.0123456789abcdef0123456789abcdef";
const key = devicePrivateKeyFrom(generateDeviceKey().privateKeyPem);

const setup = (answer: { status?: number; body?: unknown } = {}, discovery: object = {}) => {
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
    nonce: { value: "n-1" },
    signedOut: () => false,
  } as unknown as TokenKeeper;
  const sent: Array<{ url: string; body: unknown }> = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response(
      JSON.stringify(
        answer.body ?? {
          url: `${ORIGIN}/auth/desktop-site`,
          token: TOKEN,
          token_type: "DPoP",
          expires_in: 30,
        },
      ),
      { status: answer.status ?? 200, headers: { "content-type": "application/json" } },
    );
  };
  const signIn = () =>
    hostedSiteSignIn({
      discovery: {
        name: "Example hosted",
        site_session_endpoint: `${ORIGIN}/desktop/site-session`,
        ...discovery,
      } as unknown as HostedDiscovery,
      keeper,
      key,
      fetch,
      origin: ORIGIN,
      workspaceId: "hw-1",
    });
  const signOut = () =>
    signOutOfSite({
      discovery: {
        name: "Example hosted",
        site_session_endpoint: `${ORIGIN}/desktop/site-session`,
        ...discovery,
      } as unknown as HostedDiscovery,
      keeper,
      key,
      fetch,
      origin: ORIGIN,
    });
  return { signIn, signOut, scopes, sent };
};

const headersOf = (extra: string) =>
  Object.fromEntries(
    extra
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]),
  );
const claimsOf = (proof: string) =>
  JSON.parse(Buffer.from(proof.split(".")[1] ?? "", "base64url").toString()) as Record<
    string,
    unknown
  >;

describe("the server's site, signed in, in its window", () => {
  it("asks for one workspace's sign-in with site:session, and loads it with a proof of the key", async () => {
    const { signIn, scopes, sent } = setup();
    const signed = await signIn();
    expect(scopes).toEqual(["site:session"]);
    expect(sent).toEqual([
      { url: `${ORIGIN}/desktop/site-session`, body: { workspaceId: "hw-1" } },
    ]);
    expect(signed?.url).toBe(`${ORIGIN}/auth/desktop-site`);
    const headers = headersOf(signed?.extraHeaders ?? "");
    expect(headers.Authorization).toBe(`DPoP ${TOKEN}`);
    const proof = headers.DPoP ?? "";
    expect(claimsOf(proof)).toMatchObject({
      htm: "GET",
      htu: `${ORIGIN}/auth/desktop-site`,
      ath: createHash("sha256").update(TOKEN).digest("base64url"),
      nonce: "n-1",
    });
    expect(
      (
        JSON.parse(Buffer.from(proof.split(".")[0] ?? "", "base64url").toString()) as {
          jwk: { x: string };
        }
      ).jwk.x,
    ).toBe(devicePublicKeyText(key));
  });

  it("goes nowhere off the server's origin, whatever the server answers", async () => {
    for (const url of [
      "https://elsewhere.example/auth/desktop-site",
      "http://hosted.example.test/auth/desktop-site",
      "https://user@hosted.example.test/auth/desktop-site",
      "https://hosted.example.test.evil.example/",
      "javascript:alert(1)",
      42,
    ])
      expect(
        await setup({ body: { url, token: TOKEN, token_type: "DPoP" } }).signIn(),
      ).toBeUndefined();
  });

  it("opens the page as before where the server or the sign-in offers none", async () => {
    const none = setup({}, { site_session_endpoint: undefined });
    expect(await none.signIn()).toBeUndefined();
    expect(none.sent).toEqual([]);
    expect(
      await setup({ status: 403, body: { code: "not_your_workspace" } }).signIn(),
    ).toBeUndefined();
    expect(
      await setup({
        body: { url: `${ORIGIN}/auth/desktop-site`, token: "a\nb", token_type: "DPoP" },
      }).signIn(),
    ).toBeUndefined();
    expect(
      await setup({
        body: { url: `${ORIGIN}/auth/desktop-site`, token: TOKEN, token_type: "Bearer" },
      }).signIn(),
    ).toBeUndefined();
  });

  it("is asked for at sign-in only of a server that names where to ask", () => {
    const named = { site_session_endpoint: `${ORIGIN}/desktop/site-session` };
    expect(scopesAskedOf(named as unknown as HostedDiscovery)).toContain("site:session");
    expect(scopesAskedOf({} as unknown as HostedDiscovery)).not.toContain("site:session");
  });

  it("ends the windows' sessions on the server as the person signs out", async () => {
    const { signOut, scopes, sent } = setup({ body: { ended: 1 } });
    expect(await signOut()).toEqual({ ok: true });
    expect(scopes).toEqual(["site:session"]);
    expect(sent.map((each) => each.url)).toEqual([`${ORIGIN}/desktop/site-session/end`]);
  });

  it("says so when the server can't say it ended them", async () => {
    expect(await setup({ status: 503, body: {} }).signOut()).toEqual({
      ok: false,
      why: SITE_NOT_ENDED,
    });
  });
});
