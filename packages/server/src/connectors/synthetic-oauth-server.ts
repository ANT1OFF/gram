import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

/** What the synthetic server saw and can be made to do, for a test to read and steer. */
export interface SyntheticOAuthServer {
  readonly origin: string;
  /** The MCP endpoint: answers only a live access token. */
  readonly mcpUrl: string;
  readonly registered: Array<{ readonly redirectUris: ReadonlyArray<string> }>;
  readonly authorizations: Array<URLSearchParams>;
  readonly refreshes: Array<URLSearchParams>;
  readonly revoked: Array<string>;
  /** Seconds each access token lasts. */
  expiresIn: number;
  /** Refuse every refresh token from now on, as a provider does once access is withdrawn. */
  refuseRefresh: boolean;
  /** Leave S256 out of what it offers. */
  noPkce: boolean;
  /** Send this `iss` back with the code instead of its own. */
  issOverride: string | undefined;
  /** Offer no dynamic registration: the person registers a client by hand. */
  noRegistration: boolean;
  /** The client each token request named, and whether it sent a secret. */
  readonly tokenClients: Array<{ readonly id: string | null; readonly secret: string | null }>;
  /** Name this authorization server for the MCP endpoint instead of itself. */
  authorizationServer: string | undefined;
  /** Name this as the protected resource its metadata describes, instead of the MCP endpoint. */
  resource: string | undefined;
  /** Say it sends `iss` with the code (RFC 9207). */
  issSupported: boolean;
  /** Send no `iss` with the code. */
  omitIss: boolean;
  /** Answer every revocation with a server error. */
  refuseRevoke: boolean;
  /** Answer its protected-resource metadata with a redirect to where it now is. */
  movedMetadata: boolean;
  /**
   * Hold the next token request until `release`; `arrived` settles once it is in. A test's way to
   * act while a sign-in or refresh is under way.
   */
  readonly holdNextToken: () => { readonly arrived: Promise<void>; readonly release: () => void };
  readonly close: () => Promise<void>;
}

const bodyOf = (request: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let text = "";
    request.on("data", (chunk: Buffer) => (text += chunk.toString()));
    request.on("end", () => resolve(text));
  });

const answer = (
  response: ServerResponse,
  status: number,
  value: unknown,
  headers: Record<string, string> = {},
) => {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(value));
};

/**
 * A synthetic OAuth-protected MCP server on loopback, for tests only: protected-resource and
 * authorization-server metadata, dynamic client registration, an authorization endpoint that
 * consents at once, PKCE-checked codes, rotating refresh tokens, and revocation.
 */
export const startSyntheticOAuthServer = async (): Promise<SyntheticOAuthServer> => {
  const codes = new Map<string, { challenge: string; redirectUri: string; resource: string }>();
  const access = new Set<string>();
  const refresh = new Set<string>();
  let issued = 0;
  let origin = "";
  const state: Omit<SyntheticOAuthServer, "origin" | "mcpUrl" | "close" | "holdNextToken"> = {
    registered: [],
    authorizations: [],
    refreshes: [],
    revoked: [],
    expiresIn: 3600,
    refuseRefresh: false,
    noPkce: false,
    issOverride: undefined,
    noRegistration: false,
    tokenClients: [],
    authorizationServer: undefined,
    resource: undefined,
    issSupported: false,
    omitIss: false,
    movedMetadata: false,
    refuseRevoke: false,
  };
  let held: { arrive: () => void; released: Promise<void> } | undefined;
  const holdNextToken = () => {
    const arrived = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    held = { arrive: arrived.resolve, released: released.promise };
    return { arrived: arrived.promise, release: released.resolve };
  };
  const tokens = () => {
    issued += 1;
    const pair = { access: `at-${issued}`, refresh: `rt-${issued}` };
    access.add(pair.access);
    refresh.add(pair.refresh);
    return {
      access_token: pair.access,
      token_type: "Bearer",
      expires_in: state.expiresIn,
      refresh_token: pair.refresh,
    };
  };
  const tokenAnswer = (form: URLSearchParams): [number, unknown] => {
    if (form.get("grant_type") === "authorization_code") {
      const code = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      const verifier = form.get("code_verifier") ?? "";
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      if (
        code === undefined ||
        code.challenge !== challenge ||
        code.redirectUri !== form.get("redirect_uri") ||
        code.resource !== form.get("resource")
      )
        return [400, { error: "invalid_grant" }];
      return [200, tokens()];
    }
    state.refreshes.push(form);
    const given = form.get("refresh_token") ?? "";
    if (state.refuseRefresh || !refresh.has(given)) return [400, { error: "invalid_grant" }];
    refresh.delete(given);
    return [200, tokens()];
  };
  const server: Server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", origin);
      const body = await bodyOf(request);
      if (url.pathname === "/mcp") {
        const bearer = (request.headers.authorization ?? "").replace(/^Bearer /, "");
        if (!access.has(bearer))
          return answer(
            response,
            401,
            { error: "unauthorized" },
            {
              "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="tools"`,
            },
          );
        return answer(response, 200, { jsonrpc: "2.0", id: 1, result: { tools: [] } });
      }
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp" && state.movedMetadata) {
        response.writeHead(302, { location: `${origin}/moved/oauth-protected-resource` });
        response.end();
        return;
      }
      if (
        url.pathname === "/.well-known/oauth-protected-resource/mcp" ||
        url.pathname === "/moved/oauth-protected-resource"
      )
        return answer(response, 200, {
          resource: state.resource ?? `${origin}/mcp`,
          authorization_servers: [state.authorizationServer ?? origin],
        });
      if (url.pathname === "/.well-known/oauth-authorization-server")
        return answer(response, 200, {
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          ...(state.noRegistration ? {} : { registration_endpoint: `${origin}/register` }),
          revocation_endpoint: `${origin}/revoke`,
          code_challenge_methods_supported: state.noPkce ? ["plain"] : ["S256"],
          ...(state.issSupported ? { authorization_response_iss_parameter_supported: true } : {}),
        });
      if (url.pathname === "/register") {
        const asked: unknown = JSON.parse(body);
        const uris =
          typeof asked === "object" && asked !== null && "redirect_uris" in asked
            ? asked.redirect_uris
            : undefined;
        state.registered.push({
          redirectUris: Array.isArray(uris)
            ? uris.filter((each): each is string => typeof each === "string")
            : [],
        });
        return answer(response, 201, { client_id: `client-${state.registered.length}` });
      }
      if (url.pathname === "/authorize") {
        state.authorizations.push(url.searchParams);
        const redirect = new URL(url.searchParams.get("redirect_uri") ?? "");
        const code = `code-${state.authorizations.length}`;
        codes.set(code, {
          challenge: url.searchParams.get("code_challenge") ?? "",
          redirectUri: redirect.href,
          resource: url.searchParams.get("resource") ?? "",
        });
        redirect.searchParams.set("code", code);
        redirect.searchParams.set("state", url.searchParams.get("state") ?? "");
        if (!state.omitIss) redirect.searchParams.set("iss", state.issOverride ?? origin);
        response.writeHead(302, { location: redirect.href });
        response.end();
        return;
      }
      if (url.pathname === "/token") {
        const form = new URLSearchParams(body);
        state.tokenClients.push({ id: form.get("client_id"), secret: form.get("client_secret") });
        const [status, value] = tokenAnswer(form);
        const hold = held;
        held = undefined;
        if (hold !== undefined) {
          hold.arrive();
          await hold.released;
        }
        return answer(response, status, value);
      }
      if (url.pathname === "/revoke" && state.refuseRevoke) return answer(response, 500, {});
      if (url.pathname === "/revoke") {
        const token = new URLSearchParams(body).get("token") ?? "";
        state.revoked.push(token);
        access.delete(token);
        refresh.delete(token);
        response.writeHead(200);
        response.end();
        return;
      }
      answer(response, 404, { error: "not_found" });
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
  return Object.assign(state, {
    holdNextToken,
    origin,
    mcpUrl: `${origin}/mcp`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  });
};
