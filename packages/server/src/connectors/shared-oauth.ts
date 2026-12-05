import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type { KeyVault, VaultError } from "../gateway/key-vault.ts";
import { SharedOAuthError, type OAuthFetch } from "./shared-oauth-fetch.ts";

export { SharedOAuthError, type OAuthFetch } from "./shared-oauth-fetch.ts";

/** What Gram keeps for one OAuth server, in its key vault, for exactly the URL it signed in for. */
export const SharedOAuthRecord = Schema.Struct({
  for: Schema.String,
  issuer: Schema.String,
  authorizationEndpoint: Schema.String,
  tokenEndpoint: Schema.String,
  revocationEndpoint: Schema.optionalKey(Schema.String),
  scope: Schema.optionalKey(Schema.String),
  client: Schema.Struct({
    id: Schema.String,
    secret: Schema.optionalKey(Schema.String),
    redirectUri: Schema.String,
    /** The person registered it at the server and gave it to Gram; any loopback port will do. */
    given: Schema.optionalKey(Schema.Literal(true)),
  }),
  tokens: Schema.optionalKey(
    Schema.Struct({
      access: Schema.String,
      refresh: Schema.optionalKey(Schema.String),
      expiresAt: Schema.optionalKey(Schema.Number),
    }),
  ),
});
export type SharedOAuthRecord = typeof SharedOAuthRecord.Type;

const decodeRecord = Schema.decodeUnknownOption(Schema.fromJsonString(SharedOAuthRecord));

/** The key vault ref the OAuth record for `url` is kept under. */
export const sharedOAuthRef = (url: string): string =>
  `mcp-oauth:${createHash("sha256").update(url).digest("hex")}`;

/** The OAuth records Gram keeps for shared servers, by URL, read once each and then kept. */
export interface SharedOAuthStore {
  readonly read: (url: string) => Effect.Effect<SharedOAuthRecord | undefined, VaultError>;
  readonly write: (url: string, record: SharedOAuthRecord) => Effect.Effect<void, VaultError>;
  readonly forget: (url: string) => Effect.Effect<void, VaultError>;
}

export const makeSharedOAuthStore = (vault: KeyVault): SharedOAuthStore => {
  const known = new Map<string, SharedOAuthRecord | undefined>();
  return {
    read: (url) =>
      Effect.suspend(() =>
        known.has(url)
          ? Effect.succeed(known.get(url))
          : vault.get(sharedOAuthRef(url)).pipe(
              Effect.map((value) =>
                Option.match(value, {
                  onNone: () => undefined,
                  onSome: (text) => Option.getOrUndefined(decodeRecord(Redacted.value(text))),
                }),
              ),
              Effect.map((record) => (record?.for === url ? record : undefined)),
              Effect.tap((record) => Effect.sync(() => known.set(url, record))),
            ),
      ),
    write: (url, record) =>
      vault
        .set(sharedOAuthRef(url), Redacted.make(JSON.stringify({ ...record, for: url })))
        .pipe(Effect.tap(() => Effect.sync(() => known.set(url, { ...record, for: url })))),
    forget: (url) =>
      vault
        .remove(sharedOAuthRef(url))
        .pipe(Effect.tap(() => Effect.sync(() => known.set(url, undefined)))),
  };
};

/** An authorization server's endpoints, as discovered for one MCP server. */
export interface OAuthServerInfo {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint?: string | undefined;
  readonly revocationEndpoint?: string | undefined;
  readonly scope?: string | undefined;
  /** It says it sends `iss` with the code (RFC 9207), so a callback without one is refused. */
  readonly issRequired: boolean;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const allowedEndpoint = (endpoint: unknown, server: URL): endpoint is string => {
  if (typeof endpoint !== "string") return false;
  try {
    const url = new URL(endpoint);
    return (
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        server.protocol === "http:" &&
        LOOPBACK_HOSTS.has(server.hostname) &&
        LOOPBACK_HOSTS.has(url.hostname))
    );
  } catch {
    return false;
  }
};

const challengeParams = (header: string | null): Record<string, string> => {
  const params: Record<string, string> = {};
  for (const match of (header ?? "").matchAll(/([A-Za-z_]+)="([^"]*)"/g))
    params[match[1]!.toLowerCase()] = match[2]!;
  return params;
};

const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;

const firstJson = async (fetcher: OAuthFetch, urls: ReadonlyArray<string>) => {
  for (const url of urls) {
    const response = await fetcher(url, { headers: { accept: "application/json" } });
    const body = response.ok ? recordOf(await response.json().catch(() => undefined)) : undefined;
    if (body !== undefined) return body;
  }
  return undefined;
};

const segments = (url: URL) => url.pathname.split("/").filter((each) => each !== "");

const resourceFits = (resource: unknown, server: URL) => {
  if (typeof resource !== "string") return false;
  try {
    const named = new URL(resource);
    const path = segments(named);
    const own = segments(server);
    return (
      named.origin === server.origin &&
      named.search === "" &&
      path.length <= own.length &&
      path.every((each, i) => own[i] === each)
    );
  } catch {
    return false;
  }
};

const withSuffix = (base: URL, wellKnown: string) =>
  `${base.origin}/.well-known/${wellKnown}${base.pathname === "/" ? "" : base.pathname.replace(/\/$/, "")}`;

/**
 * How `serverUrl` signs in, by the MCP authorization spec: its protected-resource metadata (RFC
 * 9728), named by the `401` an unauthenticated `initialize` gets or found at its well-known path,
 * whose `resource` must be this server (its URL or a path above it, on its origin), then its
 * authorization server's metadata (RFC 8414, else OpenID discovery), whose issuer must match and
 * which must offer S256 PKCE. Every endpoint is `https`, or `http` on this machine when
 * the server is.
 */
export const discoverOAuth = async (
  serverUrl: string,
  fetcher: OAuthFetch,
): Promise<OAuthServerInfo> => {
  const server = new URL(serverUrl);
  const probe = await fetcher(serverUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "Gram", version: "1" },
      },
    }),
  });
  await probe.body?.cancel();
  const challenge = challengeParams(probe.headers.get("www-authenticate"));
  const named = challenge["resource_metadata"];
  const resource = await firstJson(fetcher, [
    ...(named !== undefined && allowedEndpoint(named, server) ? [named] : []),
    withSuffix(server, "oauth-protected-resource"),
    `${server.origin}/.well-known/oauth-protected-resource`,
  ]);
  if (resource !== undefined && !resourceFits(resource["resource"], server))
    throw new SharedOAuthError(`${server.host}'s sign-in details are for another address.`);
  const servers = resource?.["authorization_servers"];
  const issuer: unknown = Array.isArray(servers) ? servers[0] : undefined;
  if (!allowedEndpoint(issuer, server))
    throw new SharedOAuthError(`${server.host} doesn't say where to sign in to it.`);
  const issuerUrl = new URL(issuer);
  const meta = await firstJson(fetcher, [
    withSuffix(issuerUrl, "oauth-authorization-server"),
    withSuffix(issuerUrl, "openid-configuration"),
    `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
  ]);
  if (meta === undefined || String(meta["issuer"]).replace(/\/$/, "") !== issuer.replace(/\/$/, ""))
    throw new SharedOAuthError(`${issuerUrl.host} didn't describe itself as ${server.host} said.`);
  const methods = meta["code_challenge_methods_supported"];
  if (!Array.isArray(methods) || !methods.includes("S256"))
    throw new SharedOAuthError(`${issuerUrl.host} doesn't offer the sign-in Gram uses (PKCE).`);
  const authorizationEndpoint = meta["authorization_endpoint"];
  const tokenEndpoint = meta["token_endpoint"];
  if (!allowedEndpoint(authorizationEndpoint, server) || !allowedEndpoint(tokenEndpoint, server))
    throw new SharedOAuthError(`${issuerUrl.host}'s sign-in addresses aren't https.`);
  const registration = meta["registration_endpoint"];
  const revocation = meta["revocation_endpoint"];
  const supported = resource?.["scopes_supported"];
  const scope =
    challenge["scope"] ??
    (Array.isArray(supported) && supported.every((each) => typeof each === "string")
      ? supported.join(" ")
      : undefined);
  return {
    issuer,
    authorizationEndpoint,
    tokenEndpoint,
    ...(allowedEndpoint(registration, server) ? { registrationEndpoint: registration } : {}),
    ...(allowedEndpoint(revocation, server) ? { revocationEndpoint: revocation } : {}),
    ...(scope === undefined || scope === "" ? {} : { scope }),
    issRequired: meta["authorization_response_iss_parameter_supported"] === true,
  };
};

/** Registers Gram as a public client with `redirectUri` (RFC 7591). */
export const registerClient = async (
  info: OAuthServerInfo,
  redirectUri: string,
  fetcher: OAuthFetch,
): Promise<SharedOAuthRecord["client"]> => {
  if (info.registrationEndpoint === undefined)
    throw new SharedOAuthError(
      `${new URL(info.issuer).host} doesn't let Gram register itself, so it can't sign in there yet.`,
    );
  const response = await fetcher(info.registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: "Gram",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  const body = response.ok ? recordOf(await response.json().catch(() => undefined)) : undefined;
  const id = body?.["client_id"];
  if (typeof id !== "string")
    throw new SharedOAuthError(`${new URL(info.issuer).host} refused to register Gram.`);
  const secret = body?.["client_secret"];
  return { id, ...(typeof secret === "string" ? { secret } : {}), redirectUri };
};

/** A PKCE verifier: 43 unreserved characters. */
export const newVerifier = (): string => randomBytes(32).toString("base64url");

const challengeFor = (verifier: string): string =>
  createHash("sha256").update(verifier).digest("base64url");

/** Where the person signs in: authorization code, S256 PKCE, `state`, and the server as `resource`. */
export const authorizationUrl = (
  record: SharedOAuthRecord,
  verifier: string,
  state: string,
): string => {
  const url = new URL(record.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", record.client.id);
  url.searchParams.set("redirect_uri", record.client.redirectUri);
  url.searchParams.set("code_challenge", challengeFor(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("resource", record.for);
  if (record.scope !== undefined) url.searchParams.set("scope", record.scope);
  return url.href;
};

const page = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:15px system-ui,sans-serif;margin:15vh auto;max-width:28rem;padding:0 16px">` +
  `<h1 style="font-size:20px;font-weight:600">${title}</h1><p>${text}</p></body>`;

/** A one-shot loopback listener for one sign-in's redirect. */
export interface CallbackListener {
  readonly redirectUri: string;
  /** The code, once the person is back with this sign-in's `state` (and `iss`, if sent). */
  readonly code: Promise<string>;
  readonly close: () => void;
}

/**
 * Listens on `127.0.0.1` (on `port` when it is free, else any) for the redirect of one sign-in:
 * the first callback carrying `state` settles it, and the listener closes after it or `timeoutMs`.
 * A code comes only with `issuer` as its `iss`, or with no `iss` where the server doesn't say it
 * sends one.
 */
export const listenForCallback = ({
  state,
  issuer,
  issRequired,
  port,
  timeoutMs = 10 * 60_000,
}: {
  readonly state: string;
  readonly issuer: string;
  readonly issRequired: boolean;
  readonly port: number;
  readonly timeoutMs?: number;
}): Promise<CallbackListener> =>
  new Promise((resolveListener, rejectListener) => {
    let settle: { resolve: (code: string) => void; reject: (error: Error) => void } | undefined;
    const code = new Promise<string>((resolve, reject) => {
      settle = { resolve, reject };
    });
    code.catch(() => undefined);
    let server: Server | undefined;
    const done = () => {
      clearTimeout(timer);
      server?.close();
      server?.closeAllConnections();
    };
    const timer = setTimeout(() => {
      settle?.reject(new SharedOAuthError("You weren't sent back from the sign-in in time."));
      done();
    }, timeoutMs);
    timer.unref();
    server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.setHeader("cache-control", "no-store");
      response.setHeader("referrer-policy", "no-referrer");
      if (
        request.method !== "GET" ||
        url.pathname !== "/callback" ||
        url.searchParams.get("state") !== state
      ) {
        response.statusCode = 404;
        response.end(page("Not found", "This address is waiting for one sign-in only."));
        return;
      }
      const received = url.searchParams.get("code");
      const iss = url.searchParams.get("iss");
      if (
        received === null ||
        received === "" ||
        (iss === null ? issRequired : iss.replace(/\/$/, "") !== issuer.replace(/\/$/, ""))
      ) {
        response.statusCode = 400;
        response.end(page("Not signed in", "The sign-in didn't finish. Try again from Gram."));
        settle?.reject(new SharedOAuthError("The sign-in didn't finish."));
      } else {
        response.end(page("Signed in", "You can close this tab and go back to Gram."));
        settle?.resolve(received);
      }
      done();
    });
    const listen = (at: number) =>
      server?.listen(at, "127.0.0.1", () => {
        const address = server?.address();
        if (address === null || typeof address !== "object") {
          rejectListener(new SharedOAuthError("Gram couldn't listen for the sign-in."));
          return;
        }
        resolveListener({
          redirectUri: `http://127.0.0.1:${address.port}/callback`,
          code,
          close: () => {
            settle?.reject(new SharedOAuthError("The sign-in was closed."));
            done();
          },
        });
      });
    server.once("error", () => {
      if (port === 0) {
        rejectListener(new SharedOAuthError("Gram couldn't listen for the sign-in."));
        return;
      }
      server?.removeAllListeners("error");
      server?.once("error", () =>
        rejectListener(new SharedOAuthError("Gram couldn't listen for the sign-in.")),
      );
      listen(0);
    });
    listen(port);
  });

const tokenRequest = async (
  record: SharedOAuthRecord,
  grant: Record<string, string>,
  fetcher: OAuthFetch,
): Promise<{ readonly tokens?: SharedOAuthRecord["tokens"]; readonly invalidGrant?: true }> => {
  const form = new URLSearchParams({ ...grant, client_id: record.client.id, resource: record.for });
  if (record.client.secret !== undefined) form.set("client_secret", record.client.secret);
  const response = await fetcher(record.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: form.toString(),
  });
  const body = recordOf(await response.json().catch(() => undefined)) ?? {};
  if (!response.ok) {
    if (body["error"] === "invalid_grant") return { invalidGrant: true };
    throw new SharedOAuthError(
      `${new URL(record.tokenEndpoint).host} answered ${response.status}.`,
    );
  }
  const access = body["access_token"];
  const type = body["token_type"];
  if (typeof access !== "string" || typeof type !== "string" || type.toLowerCase() !== "bearer")
    throw new SharedOAuthError(`${new URL(record.tokenEndpoint).host} didn't give a usable token.`);
  const refresh = body["refresh_token"];
  const expiresIn = body["expires_in"];
  return {
    tokens: {
      access,
      ...(typeof refresh === "string"
        ? { refresh }
        : grant["refresh_token"] === undefined
          ? {}
          : { refresh: grant["refresh_token"] }),
      ...(typeof expiresIn === "number" ? { expiresAt: Date.now() + expiresIn * 1000 } : {}),
    },
  };
};

/** The tokens a sign-in's `code` is worth, with its PKCE `verifier`. */
export const exchangeCode = async (
  record: SharedOAuthRecord,
  code: string,
  verifier: string,
  fetcher: OAuthFetch,
): Promise<NonNullable<SharedOAuthRecord["tokens"]>> => {
  const answer = await tokenRequest(
    record,
    {
      grant_type: "authorization_code",
      code,
      redirect_uri: record.client.redirectUri,
      code_verifier: verifier,
    },
    fetcher,
  );
  if (answer.tokens === undefined) throw new SharedOAuthError("The sign-in's code was refused.");
  return answer.tokens;
};

/**
 * New tokens for `record` from its refresh token: `undefined` when the server no longer accepts
 * it (`invalid_grant`, the person signs in again); fails when it couldn't be asked.
 */
export const refreshTokens = async (
  record: SharedOAuthRecord,
  fetcher: OAuthFetch,
): Promise<SharedOAuthRecord["tokens"]> => {
  const refresh = record.tokens?.refresh;
  if (refresh === undefined) return undefined;
  const answer = await tokenRequest(
    record,
    { grant_type: "refresh_token", refresh_token: refresh },
    fetcher,
  );
  return answer.tokens;
};

/** Revokes the refresh token, then the access token (RFC 7009); whether the server could. */
export const revokeTokens = async (
  record: SharedOAuthRecord,
  fetcher: OAuthFetch,
): Promise<boolean> => {
  const endpoint = record.revocationEndpoint;
  if (endpoint === undefined || record.tokens === undefined) return false;
  let revoked = true;
  for (const [token, hint] of [
    [record.tokens.refresh, "refresh_token"],
    [record.tokens.access, "access_token"],
  ] as const) {
    if (token === undefined) continue;
    const form = new URLSearchParams({ token, token_type_hint: hint, client_id: record.client.id });
    if (record.client.secret !== undefined) form.set("client_secret", record.client.secret);
    const response = await fetcher(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    }).catch(() => undefined);
    if (response?.ok !== true) revoked = false;
  }
  return revoked;
};
