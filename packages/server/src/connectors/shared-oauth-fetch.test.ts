import { createServer as createTcpServer } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { makeMemoryVault } from "../gateway/key-vault.ts";
import { makeSharedOAuthStore } from "./shared-oauth.ts";
import { pinnedOAuthFetch, type OAuthLookup } from "./shared-oauth-fetch.ts";
import { makeSharedSignIns } from "./shared-sign-ins.ts";
import { startSyntheticOAuthServer, type SyntheticOAuthServer } from "./synthetic-oauth-server.ts";

const MCP = "https://mcp.example.test/mcp";
const AUTH = "https://auth.example.test";

/** Public names resolve to documentation addresses; the rest point inside. */
const lookup: OAuthLookup = (host) =>
  Promise.resolve(
    {
      "mcp.example.test": ["203.0.113.10"],
      "auth.example.test": ["203.0.113.20"],
      "inside.example.test": ["192.168.1.10"],
      "split.example.test": ["203.0.113.30", "10.0.0.7"],
      "rebind.example.test": ["127.0.0.1"],
    }[host] ?? [],
  );

/** Where the person's sign-in can be sent: one address on this computer or a private network each. */
const INSIDE = [
  "https://127.0.0.1:6443",
  "https://10.0.0.5",
  "https://172.16.4.4",
  "https://192.168.0.2",
  "https://[fe80::1]",
  "https://[fd00::2]",
  "https://[::1]",
  "https://[::ffff:127.0.0.1]",
  "https://169.254.169.254",
  "https://100.64.0.1",
  "https://0.0.0.0",
  "https://localhost",
  "https://api.localhost",
  "https://inside.example.test",
  "https://split.example.test",
];

type Endpoint = "metadata" | "issuer" | "registration" | "token" | "revocation";

/**
 * A synthetic remote MCP server and authorization server, answered in memory, whose `inside`
 * endpoint is sent to `to`; and every address Gram tried to reach.
 */
const world = (inside: Endpoint | undefined, to: string) => {
  const reached: Array<string> = [];
  const at = (endpoint: Endpoint, path: string) => (endpoint === inside ? to : AUTH) + path;
  const issuer = inside === "issuer" ? to : AUTH;
  const transport = (url: string, init?: RequestInit): Promise<Response> => {
    reached.push(url);
    const path = new URL(url);
    if (url === MCP)
      return Promise.resolve(
        new Response(null, {
          status: 401,
          headers: {
            "www-authenticate": `Bearer resource_metadata="${inside === "metadata" ? to : "https://mcp.example.test"}/.well-known/oauth-protected-resource/mcp"`,
          },
        }),
      );
    if (path.pathname === "/.well-known/oauth-protected-resource/mcp")
      return Promise.resolve(Response.json({ resource: MCP, authorization_servers: [issuer] }));
    if (path.pathname === "/.well-known/oauth-authorization-server")
      return Promise.resolve(
        Response.json({
          issuer,
          authorization_endpoint: `${AUTH}/authorize`,
          token_endpoint: at("token", "/token"),
          registration_endpoint: at("registration", "/register"),
          revocation_endpoint: at("revocation", "/revoke"),
          code_challenge_methods_supported: ["S256"],
        }),
      );
    if (path.pathname === "/register")
      return Promise.resolve(Response.json({ client_id: "client-1" }, { status: 201 }));
    if (path.pathname === "/token" && init?.method === "POST")
      return Promise.resolve(
        Response.json({ access_token: "at-1", refresh_token: "rt-1", token_type: "Bearer" }),
      );
    if (path.pathname === "/revoke") return Promise.resolve(new Response(null, { status: 200 }));
    return Promise.resolve(new Response(null, { status: 404 }));
  };
  const signIns = makeSharedSignIns(makeSharedOAuthStore(makeMemoryVault()), {
    transport: () => transport,
    lookup,
  });
  const insideReached = () => reached.filter((url) => new URL(url).host === new URL(to).host);
  return { signIns, insideReached, reached };
};

/** The person comes back from `page` to Gram's listener, as the authorization server sends them. */
const comeBack = (page: string) =>
  Effect.promise(async () => {
    const asked = new URL(page).searchParams;
    const callback = new URL(asked.get("redirect_uri")!);
    callback.searchParams.set("code", "code-1");
    callback.searchParams.set("state", asked.get("state")!);
    callback.searchParams.set("iss", AUTH);
    await fetch(callback).then((answer) => answer.text());
  });

const signIn = (signIns: ReturnType<typeof makeSharedSignIns>) =>
  Effect.gen(function* () {
    const started = yield* signIns.start(MCP);
    if (!("url" in started)) throw new Error("expected a sign-in page");
    yield* comeBack(started.url);
    return yield* signIns.finish(started.attemptId, () => Effect.succeed(true));
  });

describe("a remote server's sign-in", () => {
  it.effect("signs in when every endpoint is public", () =>
    Effect.gen(function* () {
      const { signIns } = world(undefined, AUTH);
      yield* signIn(signIns);
      expect(yield* signIns.accessToken(MCP)).toBe("at-1");
    }),
  );

  it.effect("reaches no address on this computer or a private network, from discovery on", () =>
    Effect.gen(function* () {
      for (const to of INSIDE)
        for (const inside of ["metadata", "issuer", "registration"] as const) {
          const { signIns, insideReached } = world(inside, to);
          const refused = yield* signIns.start(MCP).pipe(Effect.flip);
          expect([inside, to, refused.message]).toEqual([
            inside,
            to,
            expect.stringContaining("on this computer or a private network"),
          ]);
          expect(insideReached()).toEqual([]);
        }
    }),
  );

  it.effect("sends no code, verifier, token or secret to such an address either", () =>
    Effect.gen(function* () {
      for (const to of ["https://169.254.169.254", "https://inside.example.test"]) {
        const token = world("token", to);
        expect((yield* signIn(token.signIns).pipe(Effect.flip)).message).toContain(
          "private network",
        );
        expect(token.insideReached()).toEqual([]);
        const revocation = world("revocation", to);
        yield* signIn(revocation.signIns);
        expect(yield* revocation.signIns.signOut(MCP)).toBe(false);
        expect(revocation.insideReached()).toEqual([]);
        expect(yield* revocation.signIns.signedIn(MCP)).toBe(false);
      }
    }),
  );
});

describe("the sign-in's connection out", () => {
  let server: SyntheticOAuthServer;
  beforeEach(async () => {
    server = await startSyntheticOAuthServer();
  });
  afterEach(() => server.close());

  it.effect("connects only to the address it checked, so a name can't turn inside", () =>
    Effect.gen(function* () {
      const port = new URL(server.origin).port;
      const metadata = `http://rebind.example.test:${port}/.well-known/oauth-authorization-server`;
      const refused = yield* Effect.promise(() =>
        pinnedOAuthFetch(
          MCP,
          lookup,
        )(metadata).then(
          () => "connected",
          (error: unknown) => (error instanceof Error ? error.message : ""),
        ),
      );
      expect(refused).toContain("private network");
      const literal = yield* Effect.promise(() =>
        pinnedOAuthFetch(
          MCP,
          lookup,
        )(`${server.origin}/.well-known/oauth-authorization-server`).then(
          () => "connected",
          (error: unknown) => (error instanceof Error ? error.message : ""),
        ),
      );
      expect(literal).toContain("private network");
      const own = yield* Effect.promise(() =>
        pinnedOAuthFetch(`http://rebind.example.test:${port}/mcp`, lookup)(metadata),
      );
      expect(own.status).toBe(200);
    }),
  );

  it.effect("turns a status line no Response can hold into a refusal, not a crash", () =>
    Effect.gen(function* () {
      let status = 0;
      const raw = createTcpServer((socket) =>
        socket.once("data", () =>
          socket.end(`HTTP/1.1 ${status} Odd\r\ncontent-length: 0\r\n\r\n`),
        ),
      );
      const port = yield* Effect.promise(
        () =>
          new Promise<number>((resolve) =>
            raw.listen(0, "127.0.0.1", () => {
              const address = raw.address();
              resolve(typeof address === "object" && address !== null ? address.port : 0);
            }),
          ),
      );
      const origin = `http://127.0.0.1:${port}`;
      const answers: Array<number | string> = [];
      for (const each of [101, 205, 600, 999, 204]) {
        status = each;
        answers.push(
          yield* Effect.promise(() =>
            pinnedOAuthFetch(
              `${origin}/mcp`,
              lookup,
            )(`${origin}/token`).then(
              (answer) => answer.status,
              (error: unknown) => (error instanceof Error ? error.message : ""),
            ),
          ),
        );
      }
      raw.close();
      expect(answers).toEqual([
        `127.0.0.1:${port} answered 101.`,
        205,
        `127.0.0.1:${port} answered 600.`,
        `127.0.0.1:${port} answered 999.`,
        204,
      ]);
    }),
  );
});
