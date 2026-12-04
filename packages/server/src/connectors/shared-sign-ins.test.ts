import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import { makeMemoryVault } from "../gateway/key-vault.ts";
import {
  discoverOAuth,
  makeSharedOAuthStore,
  sharedOAuthRef,
  type SharedOAuthStore,
} from "./shared-oauth.ts";
import {
  GIVEN_CLIENT_REDIRECT,
  makeSharedSignIns,
  issuerLabel,
  type GivenClient,
  type SignInNetwork,
  type SignInStart,
} from "./shared-sign-ins.ts";
import { startSyntheticOAuthServer, type SyntheticOAuthServer } from "./synthetic-oauth-server.ts";

let server: SyntheticOAuthServer;
let other: SyntheticOAuthServer | undefined;
let store: SharedOAuthStore;

beforeEach(async () => {
  server = await startSyntheticOAuthServer();
  other = undefined;
  store = makeSharedOAuthStore(makeMemoryVault());
});
afterEach(async () => {
  await server.close();
  await other?.close();
});

/** A second synthetic authorization server the first can come to name. */
const anotherServer = () =>
  Effect.promise(async () => {
    other = await startSyntheticOAuthServer();
    return other;
  });

/** The person's browser: opens the sign-in page, which consents and sends it back to Gram. */
const browse = (url: string) => Effect.promise(() => fetch(url).then((page) => page.text()));

/** The sign-in page a start gave, failing when it asked for a client instead. */
const pageOf = (started: SignInStart) => {
  if (!("url" in started)) throw new Error("expected a sign-in page");
  return started;
};

const wanted = () => Effect.succeed(true);

const signedIn = (signIns: ReturnType<typeof makeSharedSignIns>, given?: GivenClient) =>
  Effect.gen(function* () {
    const started = pageOf(yield* signIns.start(server.mcpUrl, given));
    yield* browse(started.url);
    yield* signIns.finish(started.attemptId, wanted);
    return started;
  });

const messageOf = <A, E>(effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => (error instanceof Error ? error.message : "")),
  );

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
      expect(started.at).toBe(new URL(server.origin).host);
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
      const refused = yield* signIns.finish(started.attemptId, wanted).pipe(Effect.flip);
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
      yield* signIns.finish(started.attemptId, wanted);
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
        issuer: server.origin,
        redirectUri: GIVEN_CLIENT_REDIRECT,
      });
      const started = yield* signedIn(signIns, {
        id: "person-client",
        secret: "person-secret",
        issuer: server.origin,
      });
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
              ? Response.json({
                  resource: remote,
                  authorization_servers: ["http://auth.example.test"],
                })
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

describe("a client the person registered for Gram", () => {
  it.effect("goes only to the issuer they registered it at, and they are asked again", () =>
    Effect.gen(function* () {
      server.noRegistration = true;
      const signIns = makeSharedSignIns(store);
      const asked = yield* signIns.start(server.mcpUrl);
      expect(asked).toMatchObject({ needsClient: true, issuer: server.origin });
      const moved = yield* anotherServer();
      moved.noRegistration = true;
      server.authorizationServer = moved.origin;
      const given = { id: "person-client", secret: "person-secret", issuer: server.origin };
      expect(yield* signIns.start(server.mcpUrl, given)).toEqual({
        needsClient: true,
        at: new URL(moved.origin).host,
        issuer: moved.origin,
        redirectUri: GIVEN_CLIENT_REDIRECT,
        changedFrom: new URL(server.origin).host,
      });
      // The issuer the person registered at, however its case and port are written, is the same one.
      const written = { ...given, issuer: moved.origin.replace("http://", "HTTP://") };
      expect("url" in (yield* signIns.start(server.mcpUrl, written))).toBe(true);
      moved.noRegistration = false;
      const refused = yield* messageOf(signIns.start(server.mcpUrl, given));
      expect(refused).toContain(`now signs in at ${new URL(moved.origin).host}`);
      expect(moved.authorizations).toEqual([]);
      expect(moved.registered).toEqual([]);
      expect([...moved.tokenClients, ...server.tokenClients]).toEqual([]);
    }),
  );

  it.effect("names an issuer on the same host by its path, so the two read apart", () =>
    Effect.gen(function* () {
      server.noRegistration = true;
      const signIns = makeSharedSignIns(store);
      const host = new URL(server.origin).host;
      const given = { id: "person-client", issuer: `${server.origin}/realms/a` };
      server.authorizationServer = server.origin;
      const asked = yield* signIns.start(server.mcpUrl, given);
      expect(asked).toMatchObject({ needsClient: true, at: host, changedFrom: `${host}/realms/a` });
      expect(issuerLabel("https://kc.example.test/realms/b/")).toBe("kc.example.test/realms/b");
      expect(issuerLabel("https://\u0430uth.example.test")).toBe("xn--uth-5cd.example.test");
    }),
  );

  it.effect("and kept by Gram, nor its tokens, never reach the issuer the server names next", () =>
    Effect.gen(function* () {
      server.noRegistration = true;
      const signIns = makeSharedSignIns(store);
      yield* signedIn(signIns, {
        id: "person-client",
        secret: "person-secret",
        issuer: server.origin,
      });
      const moved = yield* anotherServer();
      moved.noRegistration = true;
      server.authorizationServer = moved.origin;
      expect(yield* signIns.start(server.mcpUrl)).toMatchObject({
        needsClient: true,
        issuer: moved.origin,
        changedFrom: new URL(server.origin).host,
      });
      // The grant at the issuer the person left is revoked there, with its own client.
      expect(server.revoked).toEqual(["rt-1", "at-1"]);
      expect(yield* signIns.signedIn(server.mcpUrl)).toBe(false);
      moved.noRegistration = false;
      const started = pageOf(yield* signIns.start(server.mcpUrl));
      expect(new URL(started.url).searchParams.get("client_id")).toBe("client-1");
      yield* browse(started.url);
      yield* signIns.finish(started.attemptId, wanted);
      expect(yield* signIns.accessToken(server.mcpUrl, true)).toBe("at-2");
      expect(moved.tokenClients.map((each) => each.id)).toEqual(["client-1", "client-1"]);
      expect(moved.tokenClients.every((each) => each.secret === null)).toBe(true);
      expect(moved.refreshes.map((each) => each.get("refresh_token"))).toEqual(["rt-1"]);
      expect(moved.revoked).toEqual([]);
    }),
  );
});

describe("signing out of a shared MCP server", () => {
  it.effect("wins over a refresh under way: the tokens it brings back are revoked, not kept", () =>
    Effect.gen(function* () {
      server.expiresIn = 30;
      const signIns = makeSharedSignIns(store);
      yield* signedIn(signIns);
      const held = server.holdNextToken();
      const refresh = yield* Effect.forkScoped(signIns.accessToken(server.mcpUrl));
      yield* Effect.promise(() => held.arrived);
      yield* signIns.signOut(server.mcpUrl);
      held.release();
      expect(yield* Fiber.join(refresh)).toBeUndefined();
      expect(yield* signIns.signedIn(server.mcpUrl)).toBe(false);
      expect(yield* store.read(server.mcpUrl)).toBeUndefined();
      expect(server.revoked).toEqual(["rt-1", "at-1", "rt-2", "at-2"]);
    }),
  );

  it.effect("wins over a refresh that starts while it is revoking", () =>
    Effect.gen(function* () {
      server.expiresIn = 30;
      const revoking = Promise.withResolvers<void>();
      const revoked = Promise.withResolvers<void>();
      let held = false;
      const signIns = makeSharedSignIns(store, {
        transport: () => async (url, init) => {
          if (url.endsWith("/revoke") && !held) {
            held = true;
            revoking.resolve();
            await revoked.promise;
          }
          return fetch(url, init);
        },
      });
      yield* signedIn(signIns);
      const signingOut = yield* Effect.forkScoped(signIns.signOut(server.mcpUrl));
      yield* Effect.promise(() => revoking.promise);
      const token = server.holdNextToken();
      const refresh = yield* Effect.forkScoped(signIns.accessToken(server.mcpUrl));
      yield* Effect.promise(() => token.arrived);
      revoked.resolve();
      yield* Fiber.join(signingOut);
      token.release();
      expect(yield* Fiber.join(refresh)).toBeUndefined();
      expect(yield* signIns.signedIn(server.mcpUrl)).toBe(false);
      expect(yield* store.read(server.mcpUrl)).toBeUndefined();
      expect(server.revoked).toEqual(["rt-1", "at-1", "rt-2", "at-2"]);
    }),
  );

  it.effect("wins over a sign-in that finishes after it", () =>
    Effect.gen(function* () {
      const signIns = makeSharedSignIns(store);
      const started = pageOf(yield* signIns.start(server.mcpUrl));
      yield* browse(started.url);
      const held = server.holdNextToken();
      const finishing = yield* Effect.forkScoped(
        signIns.finish(started.attemptId, wanted).pipe(Effect.flip),
      );
      yield* Effect.promise(() => held.arrived);
      yield* signIns.signOut(server.mcpUrl);
      held.release();
      expect((yield* Fiber.join(finishing)).message).toContain("signed out");
      expect(yield* store.read(server.mcpUrl)).toBeUndefined();
      expect(server.revoked).toEqual(["rt-1", "at-1"]);

      const late = pageOf(yield* signIns.start(server.mcpUrl));
      yield* signIns.signOut(server.mcpUrl);
      const closed = yield* Effect.promise(() =>
        fetch(late.url).then(
          () => "answered",
          () => "closed",
        ),
      );
      expect(closed).toBe("closed");
      expect(yield* messageOf(signIns.finish(late.attemptId, wanted))).toContain("ended");
      expect(yield* store.read(server.mcpUrl)).toBeUndefined();
    }),
  );

  it.effect("wins over a sign-in still finding where to sign in", () =>
    Effect.gen(function* () {
      const arrived = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      const signIns = makeSharedSignIns(store, {
        transport: () => async (url, init) => {
          if (url.endsWith("/register")) {
            arrived.resolve();
            await released.promise;
          }
          return fetch(url, init);
        },
      });
      const starting = yield* Effect.forkScoped(messageOf(signIns.start(server.mcpUrl)));
      yield* Effect.promise(() => arrived.promise);
      yield* signIns.signOut(server.mcpUrl);
      released.resolve();
      expect(yield* Fiber.join(starting)).toContain("signed out");
    }),
  );

  it.effect("keeps no tokens from a sign-in whose server the person no longer has", () =>
    Effect.gen(function* () {
      const signIns = makeSharedSignIns(store);
      const started = pageOf(yield* signIns.start(server.mcpUrl));
      yield* browse(started.url);
      const refused = yield* messageOf(
        signIns.finish(started.attemptId, () => Effect.succeed(false)),
      );
      expect(refused).toContain("signed out");
      expect(yield* store.read(server.mcpUrl)).toBeUndefined();
      expect(server.revoked).toEqual(["rt-1", "at-1"]);
    }),
  );

  it.effect("and a refresh that lands after a fresh sign-in leaves the new tokens", () =>
    Effect.gen(function* () {
      server.expiresIn = 30;
      const signIns = makeSharedSignIns(store);
      yield* signedIn(signIns);
      const held = server.holdNextToken();
      const refresh = yield* Effect.forkScoped(signIns.accessToken(server.mcpUrl));
      yield* Effect.promise(() => held.arrived);
      server.expiresIn = 3600;
      yield* signedIn(signIns);
      held.release();
      expect(yield* Fiber.join(refresh)).toBe("at-3");
      expect((yield* store.read(server.mcpUrl))?.tokens?.access).toBe("at-3");
      expect(server.revoked).toEqual(["rt-2", "at-2"]);
    }),
  );
});

/** Gram's connection out, through `change` once the synthetic server has answered. */
const network = (
  change: (url: string, answer: Response) => Response | Promise<Response>,
): SignInNetwork => ({
  transport: () => async (url, init) => change(url, await fetch(url, init)),
});

describe("a shared MCP server's sign-in, held to its bounds", () => {
  it.effect("gives up on a server that doesn't answer, and the next request isn't held", () =>
    Effect.gen(function* () {
      let hang = false;
      server.expiresIn = 30;
      const signIns = makeSharedSignIns(store, {
        transport: () => (url, init) => (hang ? new Promise(() => {}) : fetch(url, init)),
        timeoutMs: 300,
      });
      yield* signedIn(signIns);
      hang = true;
      expect(yield* signIns.accessToken(server.mcpUrl)).toBe("at-1");
      expect(signIns.outcomeOf(server.mcpUrl)).toBe("failing");
      expect(yield* signIns.accessToken(server.mcpUrl)).toBe("at-1");
      expect(yield* messageOf(signIns.start(server.mcpUrl))).toContain("in time");
    }),
  );

  it.effect("reads no more than a megabyte of an answer", () =>
    Effect.gen(function* () {
      const signIns = makeSharedSignIns(
        store,
        network(async (url, answer) =>
          url.endsWith("/.well-known/oauth-authorization-server")
            ? Response.json(
                Object.assign({}, await answer.json(), { padding: "x".repeat(2 * 1024 * 1024) }),
              )
            : answer,
        ),
      );
      expect(yield* messageOf(signIns.start(server.mcpUrl))).toContain("more than Gram reads");
    }),
  );

  it.effect("follows no redirect, whatever the connection out would do", () =>
    Effect.gen(function* () {
      server.movedMetadata = true;
      for (const signIns of [
        makeSharedSignIns(store),
        makeSharedSignIns(store, { transport: () => fetch }),
      ])
        expect(yield* messageOf(signIns.start(server.mcpUrl))).not.toBe("");
      server.movedMetadata = false;
      expect("url" in (yield* makeSharedSignIns(store).start(server.mcpUrl))).toBe(true);
    }),
  );

  it.effect("takes a code without `iss` only from a server that doesn't say it sends one", () =>
    Effect.gen(function* () {
      server.omitIss = true;
      const signIns = makeSharedSignIns(store);
      yield* signedIn(signIns);
      server.issSupported = true;
      const started = pageOf(yield* signIns.start(server.mcpUrl));
      yield* browse(started.url);
      expect(yield* messageOf(signIns.finish(started.attemptId, wanted))).toContain(
        "didn't finish",
      );
    }),
  );

  it.effect("uses resource metadata only when it describes this server", () =>
    Effect.gen(function* () {
      const signIns = makeSharedSignIns(store);
      server.resource = "https://other-resource.example.test/";
      expect(yield* messageOf(signIns.start(server.mcpUrl))).toContain("another address");
      for (const beside of ["/mcp-and-more", "/mc"]) {
        server.resource = `${server.origin}${beside}`;
        expect(yield* messageOf(signIns.start(server.mcpUrl))).toContain("another address");
      }
      server.resource = `${server.origin}/`;
      expect("url" in (yield* signIns.start(server.mcpUrl))).toBe(true);
    }),
  );

  it.effect("refuses an authorization server that describes itself as another issuer", () =>
    Effect.gen(function* () {
      const signIns = makeSharedSignIns(
        store,
        network(async (url, answer) =>
          url.endsWith("/.well-known/oauth-authorization-server")
            ? Response.json(
                Object.assign({}, await answer.json(), { issuer: "https://issuer.example.test" }),
              )
            : answer,
        ),
      );
      expect(yield* messageOf(signIns.start(server.mcpUrl))).toContain("didn't describe itself");
      expect(server.registered).toEqual([]);
    }),
  );

  it.effect("reads a kept sign-in only for the address it was kept for", () =>
    Effect.gen(function* () {
      const vault = makeMemoryVault();
      const asked = "https://mcp.example.test/mcp";
      const elsewhere = "https://elsewhere.example.test/mcp";
      yield* vault.set(
        sharedOAuthRef(asked),
        Redacted.make(
          JSON.stringify({
            for: elsewhere,
            issuer: "https://auth.example.test",
            authorizationEndpoint: "https://auth.example.test/authorize",
            tokenEndpoint: "https://auth.example.test/token",
            client: { id: "client-9", redirectUri: "http://127.0.0.1:1/callback" },
            tokens: { access: "at-planted" },
          }),
        ),
      );
      const signIns = makeSharedSignIns(makeSharedOAuthStore(vault));
      expect(yield* signIns.accessToken(asked)).toBeUndefined();
      expect(yield* signIns.signedIn(asked)).toBe(false);
    }),
  );
});
