import { randomBytes, timingSafeEqual } from "node:crypto";
import { authTarget } from "./auth-target.ts";

/**
 * Three independent layers: a loopback Host/Origin allowlist, a per-launch token exchanged for an
 * HttpOnly per-port cookie, and a per-launch key only Gram's own origin holds.
 *
 * A foreign page can't be stopped from *sending* a cross-origin request or WebSocket upgrade to our
 * port (CORS only blocks reading the response), and DNS rebinding can forge same-origin reads. So
 * `Host` must be our loopback host:port and any `Origin` must be our own. Same-origin GETs omit
 * `Origin`, which is fine; the Host check still applies. The token then means loopback reachability
 * alone grants nothing.
 *
 * A cookie isn't kept to its port: a browser sends it to every port of the host, so a server on
 * another loopback port the browser visits reads it. So everything but the web app's own files also
 * takes the origin key, which the boot redirect hands the page in its URL fragment (never sent to a
 * server) and the page keeps in its origin's own storage: the page sends it as a header on a request
 * (`ORIGIN_KEY_HEADER`) and as a subprotocol on `/ws` (`ORIGIN_KEY_PROTOCOL`), which a browser can
 * give a socket where it can't give a header.
 */
export interface AuthOptions {
  readonly port: number;
  readonly token: string;
  /**
   * The launch cookie's value: its own random value, never the boot token, since every port of this
   * host is sent the cookie and a boot answers with the origin key.
   */
  readonly cookie: string;
  /** The per-launch key only Gram's own origin holds. */
  readonly originKey: string;
  readonly extraOrigins?: ReadonlyArray<string>;
  /** The desktop companion's narrower sign-in (`companion-sign-in.ts`), when the server has one. */
  readonly companion?: {
    readonly bootMatches: (token: string) => boolean;
    readonly keyMatches: (key: string) => boolean;
  };
}

export interface AuthRequest {
  readonly method: string;
  /** Path plus query, as received. */
  readonly url: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly cookies: Readonly<Record<string, string | undefined>>;
}

export type AuthDecision =
  | { readonly kind: "pass" }
  | { readonly kind: "shell" }
  | { readonly kind: "boot" }
  | { readonly kind: "companionBoot"; readonly token: string }
  | { readonly kind: "companion"; readonly key: string }
  | { readonly kind: "bearer"; readonly token: string }
  | { readonly kind: "sharedProxy" }
  | { readonly kind: "reject"; readonly status: 401 | 403; readonly message: string };

/** The app-tool MCP endpoint: per-thread bearer tokens, never the launch cookie. */
export const MCP_PATH = "/mcp";

/**
 * Gram's proxy to the shared MCP servers that have a key (`/mcp/shared/<name>`): a session's own
 * token, which its route checks, never the launch cookie; this machine's own agents only.
 */
export const SHARED_MCP_PREFIX = "/mcp/shared/";

/** The token of an `Authorization: Bearer <token>` header, if present. */
export const bearerToken = (
  headers: Readonly<Record<string, string | undefined>>,
): string | undefined => /^Bearer\s+(\S+)\s*$/i.exec(headers["authorization"] ?? "")?.[1];

/** The request header that carries the origin key. */
export const ORIGIN_KEY_HEADER = "x-gram-key";
/** The `/ws` subprotocol that carries the origin key: this, then the key. */
export const ORIGIN_KEY_PROTOCOL = "gram-key.";
/** The boot redirect's fragment that hands the page the origin key: this, then the key. */
export const ORIGIN_KEY_FRAGMENT = "gram-key=";

/** The origin key a request carries, as a header or as one of its WebSocket subprotocols. */
export const originKeyOf = (
  headers: Readonly<Record<string, string | undefined>>,
): string | undefined =>
  headers[ORIGIN_KEY_HEADER] ??
  (headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((protocol) => protocol.trim())
    .find((protocol) => protocol.startsWith(ORIGIN_KEY_PROTOCOL))
    ?.slice(ORIGIN_KEY_PROTOCOL.length);

/** The companion's sign-in socket; its key reaches nothing else past the app's files. */
export const COMPANION_SOCKET_PATH = "/ws/companion";

export const COMPANION_REACH_REFUSAL = "forbidden: the companion's sign-in can't reach this";

/** 256 random bits, hex-encoded. */
export const makeLaunchToken = (): string => randomBytes(32).toString("hex");

/** A launch's secrets, each its own random value. */
export interface LaunchSecrets {
  /** Carried by the boot URL; exchanged for the cookie and the key. */
  readonly token: string;
  /**
   * The launch cookie's value. Every port of this host is sent the cookie and a boot answers with
   * the key, so it must never also be the boot token.
   */
  readonly cookie: string;
  /** Handed to the page in the boot redirect's fragment. */
  readonly originKey: string;
}

export const makeLaunchSecrets = (): LaunchSecrets => ({
  token: makeLaunchToken(),
  cookie: makeLaunchToken(),
  originKey: makeLaunchToken(),
});

/** Cookies are host-scoped, not port-scoped: another instance's cookie must not shadow ours. */
export const tokenCookieName = (port: number): string => `sb_token_${port}`;

const allowedHosts = (port: number): ReadonlyArray<string> => [
  `127.0.0.1:${port}`,
  `localhost:${port}`,
  `[::1]:${port}`,
];

const allowedOrigins = (port: number, extra: ReadonlyArray<string> = []): ReadonlyArray<string> => [
  ...allowedHosts(port).map((host) => `http://${host}`),
  ...extra,
];

export const tokensEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/**
 * Served as a header: the renderer loads over http://127.0.0.1:<port>, where no meta tag or Electron
 * config applies. `style-src 'unsafe-inline'` covers inline style attributes set by React/Motion.
 *
 * `'wasm-unsafe-eval'` is there for one thing: the Terminal tab's emulator is Ghostty's VT parser
 * compiled to WebAssembly, and without the keyword Chromium refuses `WebAssembly.compile` outright
 * ("'unsafe-eval' is not an allowed source"). It permits compiling WebAssembly and nothing else:
 * `eval`, `new Function` and string timers stay blocked, which is what `'unsafe-eval'` would have
 * given away. What it does give away: a script already running here may compile any bytes it can
 * build, not only ones it fetched, so it is no defence against a script that is already malicious.
 * Which scripts run is still `'self'`, and the emulator itself can only be fetched from this
 * origin, since `connect-src` allows no CDN and no `data:` URL.
 */
export const contentSecurityPolicy = (port: number, remoteOrigin?: string): string =>
  [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    remoteOrigin === undefined
      ? `connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}`
      : `connect-src 'self' ${remoteOrigin.replace("https:", "wss:")}`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'none'",
    "frame-src 'none'",
  ].join("; ");

export const authorize = (options: AuthOptions, request: AuthRequest): AuthDecision => {
  const host = request.headers["host"];
  const origin = request.headers["origin"];
  const hostOk = host !== undefined && allowedHosts(options.port).includes(host);
  const originOk =
    origin === undefined || allowedOrigins(options.port, options.extraOrigins).includes(origin);
  const forwarded = [
    "forwarded",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-forwarded-for",
    "tailscale-user-login",
    "tailscale-funnel-request",
  ].some((name) => request.headers[name] !== undefined);
  if (!hostOk || !originOk || forwarded) {
    return { kind: "reject", status: 403, message: "forbidden: non-local request" };
  }

  const target = authTarget(request.url);
  if (target === undefined)
    return { kind: "reject", status: 403, message: "forbidden: noncanonical request target" };
  if (target.path.startsWith(SHARED_MCP_PREFIX)) return { kind: "sharedProxy" };
  if (target.path === MCP_PATH) {
    const token = bearerToken(request.headers);
    return token === undefined
      ? { kind: "reject", status: 401, message: "unauthorized: bearer token required" }
      : { kind: "bearer", token };
  }

  const boot = target.searchParams.get("boot");
  if (boot !== null && request.method === "GET" && target.path === "/") {
    if (tokensEqual(boot, options.token)) return { kind: "boot" };
    if (options.companion?.bootMatches(boot) === true)
      return { kind: "companionBoot", token: boot };
  }

  const cookie = request.cookies[tokenCookieName(options.port)];
  if (cookie === undefined || !tokensEqual(cookie, options.cookie))
    return { kind: "reject", status: 401, message: "unauthorized: launch token required" };
  const key = originKeyOf(request.headers);
  if (key !== undefined && tokensEqual(key, options.originKey)) return { kind: "pass" };
  const companion = key !== undefined && options.companion?.keyMatches(key) === true;
  if (companion && target.path === COMPANION_SOCKET_PATH) return { kind: "companion", key };
  if (
    (request.method === "GET" || request.method === "HEAD") &&
    target.path !== "/ws" &&
    target.path !== COMPANION_SOCKET_PATH &&
    boot === null
  )
    return { kind: "shell" };
  if (companion) return { kind: "reject", status: 403, message: COMPANION_REACH_REFUSAL };
  return { kind: "reject", status: 401, message: "unauthorized: this page's key is missing" };
};
