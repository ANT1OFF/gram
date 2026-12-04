import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { makeMemoryVault } from "../gateway/key-vault.ts";
import { discoverOAuth, makeSharedOAuthStore, type SharedOAuthStore } from "./shared-oauth.ts";
import {
  GIVEN_CLIENT_REDIRECT,
  makeSharedSignIns,
  type GivenClient,
  type SignInStart,
} from "./shared-sign-ins.ts";
import { startSyntheticOAuthServer, type SyntheticOAuthServer } from "./synthetic-oauth-server.ts";

let server: SyntheticOAuthServer;
let store: SharedOAuthStore;

beforeEach(async () => {
  server = await startSyntheticOAuthServer();
  store = makeSharedOAuthStore(makeMemoryVault());
});
afterEach(() => server.close());

/** The person's browser: opens the sign-in page, which consents and sends it back to Gram. */
const browse = (url: string) => Effect.promise(() => fetch(url).then((page) => page.text()));

/** The sign-in page a start gave, failing when it asked for a client instead. */
const pageOf = (started: SignInStart) => {
  if (!("url" in started)) throw new Error("expected a sign-in page");
  return started;
};

const signedIn = (signIns: ReturnType<typeof makeSharedSignIns>, given?: GivenClient) =>
  Effect.gen(function* () {
    const started = pageOf(yield* signIns.start(server.mcpUrl, given));
    yield* browse(started.url);
    yield* signIns.finish(started.attemptId);
    return started;
  });

describe("signing in to a shared MCP server", () => {
  it.effect("registers Gram, signs in with PKCE for this server alone, and keeps the token", () =>
    Effect.gen(function* () {
      const signIns = makeSharedSignIns(store);
      const started = yield* signedIn(signIns);
      const asked = new URL(started.url).searchParams;
      expect(asked.get("code_challenge_method")).toBe("S256");
      expect(asked.get("resource")).toBe(server.mcpUrl);
      expect(asked.get("scope")).toBe("tools");
      expect(asked.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
      expect(server.registered).toHaveLength(1);
      expect(yield* signIns.accessToken(server.mcpUrl)).toBe("at-1");
      expect(yield* signIns.accessToken(`${server.origin}/other`)).toBeUndefined();
      expect(yield* signIns.signsInAt(server.mcpUrl)).toBe(new URL(server.origin).host);
    }),
  );

  it.effect("takes the code only with this sign-in's state, from the server it started at", () =>
    Effect.gen(function* () {
      const signIns = makeSharedSignIns(store);
      const started = pageOf(yield* signIns.start(server.mcpUrl));
      const callback = new URL(new URL(started.url).searchParams.get("redirect_uri")!);
      callback.searchParams.set("code", "forged");
      callback.searchParams.set("state", "not-this-one");
      expect((yield* Effect.promise(() => fetch(callback))).status).toBe(404);
      server.issOverride = "http://127.0.0.1:1";
      yield* browse(started.url);
      const refused = yield* signIns.finish(started.attemptId).pipe(Effect.flip);
      expect(refused.message).toContain("didn't finish");
      expect(yield* signIns.signedIn(server.mcpUrl)).toBe(false);
    }),
  );

  it.effect("takes the code only on its own callback, with its state", () =>
    Effect.gen(function* () {
      const signIns = makeSharedSignIns(store);
      const started = pageOf(yield* signIns.start(server.mcpUrl));
      const redirect = new URL(started.url).searchParams.get("redirect_uri")!;
      const callback = new URL(redirect);
      callback.searchParams.set("code", "code-1");
      callback.searchParams.set("state", "guessed");
      expect((yield* Effect.promise(() => fetch(callback))).status).toBe(404);
      yield* browse(started.url);
      yield* signIns.finish(started.attemptId);
      expect(yield* signIns.signedIn(server.mcpUrl)).toBe(true);
    }),
  );

  it.effect("asks for a client the person registers where the server registers none", () =>
    Effect.gen(function* () {
      server.noRegistration = true;
      const signIns = makeSharedSignIns(store);
      expect(yield* signIns.start(server.mcpUrl)).toEqual({
        needsClient: true,
        at: new URL(server.origin).host,
        redirectUri: GIVEN_CLIENT_REDIRECT,
      });
      const started = yield* signedIn(signIns, { id: "person-client", secret: "person-secret" });
      expect(new URL(started.url).searchParams.get("client_id")).toBe("person-client");
      expect(server.tokenClients.at(-1)).toEqual({ id: "person-client", secret: "person-secret" });
      expect(server.registered).toEqual([]);
      // Signing in again needs nothing more: Gram kept the client, for any loopback port.
      expect("url" in (yield* signIns.start(server.mcpUrl))).toBe(true);
    }),
  );

  it.effect("refreshes a token about to expire once, however many ask at a time", () =>
    Effect.gen(function* () {
      server.expiresIn = 30;
      const signIns = makeSharedSignIns(store);
      yield* signedIn(signIns);
      const tokens = yield* Effect.all(
        [1, 2, 3].map(() => signIns.accessToken(server.mcpUrl)),
        { concurrency: "unbounded" },
      );
      expect(tokens).toEqual(["at-2", "at-2", "at-2"]);
      expect(server.refreshes).toHaveLength(1);
      expect(server.refreshes[0]!.get("resource")).toBe(server.mcpUrl);
      server.expiresIn = 3600;
      expect(yield* signIns.accessToken(server.mcpUrl, true)).toBe("at-3");
      expect(server.refreshes[1]!.get("refresh_token")).toBe("rt-2");
    }),
  );

  it.effect("counts as signed out once the server no longer takes its refresh token", () =>
    Effect.gen(function* () {
      const signIns = makeSharedSignIns(store);
      yield* signedIn(signIns);
      server.refuseRefresh = true;
      expect(yield* signIns.accessToken(server.mcpUrl, true)).toBeUndefined();
      expect(yield* signIns.signedIn(server.mcpUrl)).toBe(false);
      expect(signIns.outcomeOf(server.mcpUrl)).toBe("refused");
    }),
  );

  it.effect("signs out by revoking the grant at the server and forgetting it", () =>
    Effect.gen(function* () {
      const signIns = makeSharedSignIns(store);
      yield* signedIn(signIns);
      expect(yield* signIns.signOut(server.mcpUrl)).toBe(true);
      expect(server.revoked).toEqual(["rt-1", "at-1"]);
      expect(yield* store.read(server.mcpUrl)).toBeUndefined();
    }),
  );
});

describe("finding where a shared MCP server signs in", () => {
  it.effect("refuses a server that doesn't offer PKCE", () =>
    Effect.gen(function* () {
      server.noPkce = true;
      const refused = yield* Effect.promise(() =>
        discoverOAuth(server.mcpUrl, fetch).then(
          () => "",
          (error: unknown) => (error instanceof Error ? error.message : ""),
        ),
      );
      expect(refused).toContain("PKCE");
    }),
  );

  it.effect("refuses plain http sign-in addresses for a server off this machine", () =>
    Effect.gen(function* () {
      const remote = "https://mcp.example.test/mcp";
      const fake = (url: string): Promise<Response> =>
        Promise.resolve(
          url === remote
            ? new Response(null, {
                status: 401,
                headers: {
                  "www-authenticate": 'Bearer resource_metadata="https://mcp.example.test/meta"',
                },
              })
            : url === "https://mcp.example.test/meta"
              ? Response.json({ authorization_servers: ["http://auth.example.test"] })
              : new Response(null, { status: 404 }),
        );
      const refused = yield* Effect.promise(() =>
        discoverOAuth(remote, fake).then(
          () => "",
          (error: unknown) => (error instanceof Error ? error.message : ""),
        ),
      );
      expect(refused).toContain("doesn't say where to sign in");
    }),
  );
});
