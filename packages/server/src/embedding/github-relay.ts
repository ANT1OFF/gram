import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { ConnectionOptions } from "node:tls";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { markGhRouted } from "@gram/git";
import { embeddingOn, type ThreadId } from "@gram/contracts";
import { CAN_WAIT_HEADER } from "@gram/contracts/server";
import { ENDPOINT_UNUSABLE, type EndpointConfig, ServerConfig } from "../config.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { bytesOf } from "../shared/bytes.ts";

/** A relay configured on a server that runs work itself: refused at start. */
export const GITHUB_ROUTE_NEEDS_HEADLESS =
  "GRAM_GITHUB_ROUTE_URL is for a headless control plane (GRAM_HEADLESS=1), which runs no agent that could inherit it.";

/**
 * The relay's answer to a call made for no thread, which it never sends on: the route can hold a
 * read to what a thread may see only when it knows the thread, and an answer read for nobody in
 * particular could otherwise reach an agent.
 */
export const NO_THREAD =
  "this GitHub call names no thread, and behind a GitHub route every call must name the thread it is made for.";

const PLACEHOLDER = "gram-relay";
const THREAD_PREFIX = "gram-thread:";
const AWAITED_PREFIX = "gram-awaited:";
const THREAD_ID = /^[A-Za-z0-9_.:-]{1,200}$/;

const ROUTES: Readonly<Record<string, string>> = {
  "api.github.com": "api",
  "uploads.github.com": "uploads",
  "codeload.github.com": "codeload",
};

const DROPPED_REQUEST = new Set([
  "authorization",
  "host",
  "connection",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "x-gram-thread",
  "x-gram-upstream-host",
  CAN_WAIT_HEADER,
]);
const DROPPED_RESPONSE = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "content-encoding",
  "content-length",
]);

const MAX_REQUEST_BYTES = 1024 * 1024;
const CALL_TIMEOUT_MS = 60_000;

let relaying = false;

/**
 * The environment a `gh` call made for `threadId` runs with: its handle, where a relay runs, and
 * nothing anywhere else, so a person's own `gh` sign-in is never overridden.
 */
export const ghThreadEnv = (threadId: ThreadId | string): Readonly<Record<string, string>> =>
  relaying && THREAD_ID.test(threadId) ? { GH_TOKEN: `${THREAD_PREFIX}${threadId}` } : {};

/** `env`, a `gh` call's, saying that none of its reads can wait. As it is where it names no thread. */
export const ghAwaitedEnv = (
  env: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> =>
  env["GH_TOKEN"]?.startsWith(THREAD_PREFIX) === true
    ? { ...env, GH_TOKEN: `${AWAITED_PREFIX}${env["GH_TOKEN"].slice(THREAD_PREFIX.length)}` }
    : env;

/** Whether this server's `gh` goes through a relay: true once one started. */
export const githubRelayed = (): boolean => relaying;

/**
 * Says whether this server's `gh` goes through a relay. `GitHubRelayLive` marks it as its relay
 * starts and stops; a test of code that acts differently under a relay marks it the same way.
 */
export const markGithubRelayed = (on: boolean): void => {
  relaying = on;
  markGhRouted(on);
};

/** The thread a request's `Authorization` names, if it names one, and whether its reads can wait. */
export const callerOfAuthorization = (
  value: string | undefined,
): { readonly thread: string; readonly canWait: boolean } | undefined => {
  const match = /^(?:token|bearer)\s+(\S+)$/i.exec(value?.trim() ?? "");
  const credential = match?.[1];
  const prefix = [THREAD_PREFIX, AWAITED_PREFIX].find((each) => credential?.startsWith(each));
  if (credential === undefined || prefix === undefined) return undefined;
  const thread = credential.slice(prefix.length);
  return THREAD_ID.test(thread) ? { thread, canWait: prefix === THREAD_PREFIX } : undefined;
};

const bearerOf = async (endpoint: EndpointConfig): Promise<string | undefined> => {
  if (endpoint.tokenFile === undefined) return endpoint.token;
  const token = (await readFile(endpoint.tokenFile, "utf8")).trim();
  if (!/^[\x21-\x7e]+$/.test(token)) throw new Error("the token file holds no usable token");
  return token;
};

/** What a host's route, or this relay, says in `code` of a merge that never reached GitHub. */
export const MERGE_NOT_MADE = "merge_not_made";

const NEVER_CONNECTED: ReadonlySet<unknown> = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);
const neverConnected = (error: unknown) =>
  error instanceof Error &&
  typeof error.cause === "object" &&
  error.cause !== null &&
  "code" in error.cause &&
  NEVER_CONNECTED.has(error.cause.code);

const answer = (res: ServerResponse, status: number, message: string, code?: string) => {
  if (res.headersSent) return void res.destroy();
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(
    JSON.stringify({
      message: `Gram's GitHub relay: ${message}`,
      ...(code === undefined ? {} : { code }),
    }),
  );
};

const bodyOf = async (req: IncomingMessage): Promise<Buffer | undefined> => {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of bytesOf(req)) {
    size += chunk.byteLength;
    if (size > MAX_REQUEST_BYTES) return undefined;
    parts.push(chunk);
  }
  return Buffer.concat(parts);
};

/**
 * Whether a request only reads GitHub. Gram makes its reads again by itself, so the route may leave
 * one unanswered. GraphQL that can't be read, or that names a mutation anywhere, isn't one.
 */
export const onlyReads = (method: string | undefined, path: string, body: Buffer): boolean => {
  if (method === "GET" || method === "HEAD") return true;
  if (method !== "POST" || path.split("?", 1)[0] !== "/graphql") return false;
  try {
    const asked: unknown = JSON.parse(body.toString("utf8"));
    if (typeof asked !== "object" || asked === null || !("query" in asked)) return false;
    return typeof asked.query === "string" && !/\bmutation\b/.test(asked.query);
  } catch {
    return false;
  }
};

export interface RouteCall {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: Uint8Array<ArrayBuffer>;
  readonly signal: AbortSignal;
}

const SAYS_IT_CAN_WAIT: ConnectionOptions = { ALPNProtocols: ["http/1.1", CAN_WAIT_HEADER] };

/** Sends a call that can wait over TLS that says so, on a connection of its own. */
export const sendWaiting = (
  url: string,
  { method, headers, body, signal }: RouteCall,
  tls: RequestOptions = {},
): Promise<Response> =>
  new Promise((resolve, reject) => {
    const sent = httpsRequest(
      url,
      {
        method,
        headers: { ...headers, "accept-encoding": "identity" },
        signal,
        agent: false,
        ...SAYS_IT_CAN_WAIT,
        ...tls,
      },
      (reply) => {
        const status = reply.statusCode ?? 502;
        const answered = new Headers();
        for (const [name, value] of Object.entries(reply.headers))
          for (const each of [value ?? []].flat()) answered.append(name, each);
        const empty = method === "HEAD" || [204, 205, 304].includes(status);
        if (empty) reply.resume();
        try {
          const content = empty ? null : (Readable.toWeb(reply) as ReadableStream<Uint8Array>);
          resolve(new Response(content, { status, headers: answered }));
        } catch (error) {
          sent.destroy();
          reject(error);
        }
      },
    );
    sent.once("error", reject);
    sent.end(body);
  });

const send = (url: string, call: RouteCall): Promise<Response> =>
  CAN_WAIT_HEADER in call.headers && url.startsWith("https:")
    ? sendWaiting(url, call)
    : fetch(url, { ...call, redirect: "manual" });

/** One request from `gh`, sent on to the route; exported for its tests. */
export const relayRequest =
  (endpoint: EndpointConfig, sendOn: typeof send = send) =>
  async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const host = (req.headers.host ?? "").toLowerCase().replace(/:443$/, "");
    const kind = ROUTES[host];
    const path = req.url ?? "";
    if (kind === undefined) return answer(res, 400, `${host || "no host"} is not GitHub's`);
    if (!path.startsWith("/") || path.startsWith("//"))
      return answer(res, 400, "the request has no path");
    const body =
      req.method === "GET" || req.method === "HEAD" ? Buffer.alloc(0) : await bodyOf(req);
    if (body === undefined) return answer(res, 413, "the request is too large");
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined || DROPPED_REQUEST.has(name)) continue;
      headers[name] = Array.isArray(value) ? value.join(", ") : value;
    }
    const caller = callerOfAuthorization(req.headers.authorization);
    if (caller === undefined) return answer(res, 403, NO_THREAD);
    let token: string | undefined;
    try {
      token = await bearerOf(endpoint);
    } catch {
      return answer(res, 502, "the route's token could not be read");
    }
    if (token !== undefined) headers.authorization = `Bearer ${token}`;
    headers["x-gram-upstream-host"] = host;
    headers["x-gram-thread"] = caller.thread;
    if (caller.canWait && kind === "api" && onlyReads(req.method, path, body))
      headers[CAN_WAIT_HEADER] = "1";
    let response: Response;
    try {
      response = await sendOn(`${endpoint.url.replace(/\/+$/, "")}/${kind}${path}`, {
        method: req.method ?? "GET",
        headers,
        ...(body.length > 0 ? { body: new Uint8Array(body) } : {}),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (error) {
      const code = neverConnected(error) ? MERGE_NOT_MADE : undefined;
      return answer(res, 502, "the route did not answer", code);
    }
    const out: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      if (!DROPPED_RESPONSE.has(name)) out[name] = value;
    });
    res.writeHead(response.status, out);
    if (response.body === null) return void res.end();
    try {
      for await (const chunk of response.body) res.write(chunk);
    } catch {
      return void res.destroy();
    }
    res.end();
  };

/** The folder the relay keeps `gh`'s config and its socket in, under the server's data. */
export const relayFolder = (dataDir: string) => join(dataDir, "github-relay");

/** `gh`'s config pointing it at `socket`. */
export const ghConfig = (socket: string) =>
  `# Written by Gram: every gh this server runs goes through its GitHub relay.\nhttp_unix_socket: ${JSON.stringify(socket)}\nprompt: disabled\n`;

/**
 * Starts the relay where one is configured, for as long as the server runs, and points every
 * `gh` the server starts at it. Inert while the hosted features are off. A route that was given
 * and can't be used, or one on a server that runs work itself, fails the start: a control plane
 * whose `gh` silently reached GitHub some other way would be the wrong way to fail.
 */
export const GitHubRelayLive: Layer.Layer<never, Error, ServerConfig | ThreadStore> =
  Layer.effectDiscard(
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const route = config.githubRoute;
      if (route === undefined) return;
      if (route === ENDPOINT_UNUSABLE)
        return yield* Effect.fail(
          new Error("GRAM_GITHUB_ROUTE_URL or its token can't be used; the server won't start."),
        );
      if (config.headless !== true)
        return yield* Effect.fail(new Error(GITHUB_ROUTE_NEEDS_HEADLESS));
      if (!embeddingOn(yield* (yield* ThreadStore).getSettings)) return;
      const folder = relayFolder(config.dataDir);
      const socket = join(folder, "gh.sock");
      const configDir = join(folder, "config");
      yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: async () => {
            await mkdir(configDir, { recursive: true, mode: 0o700 });
            await writeFile(join(configDir, "config.yml"), ghConfig(socket), { mode: 0o600 });
            await rm(socket, { force: true });
            const server = createServer((req, res) => {
              relayRequest(route)(req, res).catch(() => answer(res, 502, "the call failed"));
            });
            await new Promise<void>((resolve, reject) => {
              server.once("error", reject);
              server.listen(socket, () => resolve());
            });
            return server;
          },
          catch: (error) =>
            new Error(
              `Gram's GitHub relay could not start: ${error instanceof Error ? error.message : "unknown"}`,
            ),
        }),
        (server) =>
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                markGithubRelayed(false);
                server.close(() => resolve());
              }),
          ),
      );
      process.env["GH_CONFIG_DIR"] = configDir;
      process.env["GH_TOKEN"] = PLACEHOLDER;
      delete process.env["GITHUB_TOKEN"];
      delete process.env["GH_ENTERPRISE_TOKEN"];
      markGithubRelayed(true);
      yield* Effect.logInfo("GitHub relay: gh goes through the configured route");
    }),
  );
