import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";

/** Why a sign-in stopped, in words the person can act on; never the provider's own answer. */
export class SharedOAuthError extends Error {}

/** The subset of `fetch` the OAuth client uses; injected in tests. */
export type OAuthFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Every address a host name resolves to. */
export type OAuthLookup = (host: string) => Promise<ReadonlyArray<string>>;

/** How long one OAuth request may take, its answer read whole included. */
export const OAUTH_TIMEOUT_MS = 10_000;

/** The most an OAuth answer may hold. */
export const OAUTH_MOST_BYTES = 1024 * 1024;

const INSIDE = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  INSIDE.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  INSIDE.addSubnet(network, prefix, "ipv6");

/**
 * Whether `address` is on this computer or a network behind it: loopback, private (RFC 1918, ULA),
 * link-local (the cloud metadata address included), CGNAT, multicast or reserved, as given or
 * mapped into IPv6. Anything that isn't an address counts as inside.
 */
export const insideAddress = (address: string): boolean => {
  const bare = address.replace(/^\[|\]$/g, "");
  const kind = isIP(bare);
  if (kind === 4) return INSIDE.check(bare, "ipv4");
  if (kind === 6) return INSIDE.check(bare, "ipv6");
  return true;
};

const hostOf = (url: URL) => url.hostname.toLowerCase().replace(/\.$/, "");

/** The system resolver's addresses for `host`. */
export const systemLookup: OAuthLookup = async (host) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((entry) => entry.address);

const refusedHere = (target: URL) =>
  new SharedOAuthError(
    `Gram doesn't sign in through ${target.host}: it is on this computer or a private network, and the server isn't.`,
  );

const mayReach = async (target: URL, server: URL, lookup: OAuthLookup): Promise<boolean> => {
  const host = hostOf(target);
  if (host === hostOf(server)) return true;
  if (isIP(host.replace(/^\[|\]$/g, "")) !== 0) return !insideAddress(host);
  const addresses = await lookup(host).catch(() => []);
  return addresses.length > 0 && !addresses.some(insideAddress);
};

const readCapped = async (response: Response, most: number, host: string) => {
  if (response.body === null) return new Uint8Array();
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > most) {
      await reader.cancel().catch(() => undefined);
      throw new SharedOAuthError(`${host} answered with more than Gram reads.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
};

/**
 * `transport` held to what the sign-in of the server at `serverUrl` may do: it reaches no address
 * on this computer or a private network unless the server itself is on that host, follows no
 * redirect (a redirect is an answer that isn't `ok`, which every caller refuses), and gives up
 * after `timeoutMs` or past `mostBytes` of answer. The answer it gives is read whole.
 */
export const guardedOAuthFetch =
  (
    serverUrl: string,
    deps: {
      readonly transport: OAuthFetch;
      readonly lookup: OAuthLookup;
      readonly timeoutMs?: number | undefined;
      readonly mostBytes?: number | undefined;
    },
  ): OAuthFetch =>
  async (url, init) => {
    const server = new URL(serverUrl);
    const target = new URL(url);
    const controller = new AbortController();
    const late = new Promise<never>((_, reject) =>
      controller.signal.addEventListener("abort", () =>
        reject(new SharedOAuthError(`${target.host} didn't answer in time.`)),
      ),
    );
    late.catch(() => undefined);
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? OAUTH_TIMEOUT_MS);
    try {
      return await Promise.race([
        late,
        (async () => {
          if (!(await mayReach(target, server, deps.lookup))) throw refusedHere(target);
          const response = await deps.transport(url, {
            ...init,
            redirect: "error",
            signal: controller.signal,
          });
          const body = await readCapped(response, deps.mostBytes ?? OAUTH_MOST_BYTES, target.host);
          return new Response(body.byteLength === 0 ? null : body, {
            status: response.status,
            headers: response.headers,
          });
        })(),
      ]);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  };

const NO_BODY = new Set([204, 205, 304]);

const headersOf = (answer: IncomingMessage) => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(answer.headers))
    for (const each of Array.isArray(value) ? value : value === undefined ? [] : [value])
      headers.append(name, each);
  return headers;
};

const requestHeaders = (init: RequestInit | undefined): Record<string, string> =>
  Object.fromEntries(new Headers(init?.headers).entries());

const checkedLookup =
  (lookup: OAuthLookup, mayConnect: (address: string) => boolean): LookupFunction =>
  (hostname, options, callback) => {
    lookup(hostname).then(
      (found) => {
        const family = options.family === 4 || options.family === 6 ? options.family : undefined;
        const addresses = found
          .map((address) => ({ address, family: isIP(address) }))
          .filter((each) => family === undefined || each.family === family);
        if (addresses.length === 0 || addresses.some((each) => !mayConnect(each.address))) {
          callback(refusedHere(new URL(`https://${hostname}`)), "", 0);
          return;
        }
        if (options.all === true) callback(null, addresses);
        else callback(null, addresses[0]!.address, addresses[0]!.family);
      },
      (error: unknown) =>
        callback(error instanceof Error ? error : new Error("lookup failed"), "", 0),
    );
  };

/**
 * The OAuth client's way out for the server at `serverUrl`, over Node's own `http` and `https`:
 * every connection to another host goes only to a public address, checked on the very addresses
 * it connects to, and no redirect is followed.
 */
export const pinnedOAuthFetch =
  (serverUrl: string, lookup: OAuthLookup = systemLookup): OAuthFetch =>
  (url, init) =>
    new Promise((resolve, reject) => {
      const target = new URL(url);
      const own = hostOf(target) === hostOf(new URL(serverUrl));
      const literal = target.hostname.replace(/^\[|\]$/g, "");
      if (!own && isIP(literal) !== 0 && insideAddress(literal)) {
        reject(refusedHere(target));
        return;
      }
      const send = target.protocol === "https:" ? httpsRequest : httpRequest;
      const request = send(
        target,
        {
          method: init?.method ?? "GET",
          headers: requestHeaders(init),
          lookup: checkedLookup(lookup, (address) => own || !insideAddress(address)),
          ...(init?.signal ? { signal: init.signal } : {}),
        },
        (answer) => {
          try {
            const status = answer.statusCode ?? 0;
            if (status < 200 || status > 599)
              throw new SharedOAuthError(`${target.host} answered ${status}.`);
            if (NO_BODY.has(status)) answer.resume();
            resolve(
              new Response(NO_BODY.has(status) ? null : Readable.toWeb(answer), {
                status,
                headers: headersOf(answer),
              }),
            );
          } catch (error) {
            answer.destroy();
            reject(
              error instanceof SharedOAuthError
                ? error
                : new SharedOAuthError(`${target.host} answered in a way Gram can't read.`),
            );
          }
        },
      );
      request.once("error", reject);
      request.end(typeof init?.body === "string" ? init.body : undefined);
    });
