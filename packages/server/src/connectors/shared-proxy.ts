import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import {
  confirmedSharedServers,
  sharedAddress,
  sharedMcpServersOf,
  sharedValuesFor,
  type SessionMcpServer,
  type ThreadId,
} from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { request as httpRequest, IncomingMessage, ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Transform } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { bearerToken, SHARED_MCP_PREFIX } from "../http/auth.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "../platform/unstable.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { sharedSeal, sharedSignIns, sharedValueStore, type SharedSeal } from "./shared-seal.ts";
import type { SharedSignIns } from "./shared-sign-ins.ts";
import type { SharedValueStore } from "./shared-values.ts";
import { SharedProxyTokens } from "./shared-proxy-tokens.ts";

/** Where the proxy sends one request, and the headers it adds there. */
export interface SharedProxyTarget {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /** For a sign-in: the target again with a refreshed token, once the server refused this one. */
  readonly refreshed?: Effect.Effect<SharedProxyTarget | undefined>;
}

/**
 * Decides, on every request, where the proxy may send `threadId`'s request for `name`: only to a
 * server the thread's session is given through the proxy right now, by the same decision a
 * session open takes (`given`), with the values kept for exactly its confirmed address.
 */
export class SharedProxyTargets extends Context.Service<
  SharedProxyTargets,
  {
    readonly targetFor: (
      threadId: ThreadId,
      name: string,
    ) => Effect.Effect<SharedProxyTarget | undefined>;
    /** What a target's server answered, for its row. */
    readonly learned: (url: string, status: number) => Effect.Effect<void>;
  }
>()("@gram/server/SharedProxyTargets") {}

/** `SharedProxyTargets` over the thread's delivery decision, the stored list, the seal and values. */
export const makeSharedProxyTargets = (deps: {
  readonly given: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<SessionMcpServer>>;
  readonly store: Pick<ThreadStoreShape, "getSettings">;
  readonly seal: SharedSeal;
  readonly values: SharedValueStore;
  readonly signIns: SharedSignIns;
  readonly platform?: "windows" | "posix";
}): SharedProxyTargets["Service"] => {
  const withToken = (
    url: string,
    headers: Readonly<Record<string, string>>,
    stale: boolean,
  ): Effect.Effect<SharedProxyTarget | undefined> =>
    Effect.map(deps.signIns.accessToken(url, stale), (token) =>
      token === undefined
        ? undefined
        : {
            url,
            headers: { ...headers, authorization: `Bearer ${token}` },
            ...(stale ? {} : { refreshed: withToken(url, headers, true) }),
          },
    );
  return {
    targetFor: (threadId, name) =>
      Effect.gen(function* () {
        const given = yield* deps.given(threadId);
        if (!given.some((each) => each.name === name && each.type === "http" && each.viaProxy))
          return undefined;
        const list = sharedMcpServersOf((yield* deps.store.getSettings).agents);
        const confirmed = yield* deps.seal.confirmed;
        const entry = confirmedSharedServers(list, confirmed, deps.platform).find(
          (each) => each.name === name,
        );
        if (entry?.server.type !== "http") return undefined;
        const kept = yield* deps.values.read(sharedAddress(entry.server));
        const headers = sharedValuesFor(entry, kept);
        if (headers === undefined) return undefined;
        return entry.server.oauth === true
          ? yield* withToken(entry.server.url, headers, false)
          : { url: entry.server.url, headers };
      }).pipe(Effect.orElseSucceed(() => undefined)),
    learned: (url, status) =>
      Effect.sync(() =>
        deps.signIns.learned(
          url,
          status >= 200 && status < 300
            ? "working"
            : status === 401 || status === 403
              ? "refused"
              : "failing",
        ),
      ),
  };
};

/** `SharedProxyTargets` over this server's threads, settings, seal and values. */
export const SharedProxyTargetsLive = Layer.effect(
  SharedProxyTargets,
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    return makeSharedProxyTargets({
      given: runtimes.sharedMcpServersOf,
      store,
      seal: sharedSeal(),
      values: sharedValueStore(),
      signIns: sharedSignIns(),
      platform: process.platform === "win32" ? "windows" : "posix",
    });
  }),
);

const RETRY = -1;

const SIGN_IN_AGAIN = JSON.stringify({
  jsonrpc: "2.0",
  error: {
    code: -32000,
    message: "The server refused Gram's sign-in. Sign in again in Settings → Connectors.",
  },
  id: null,
});

const SENT = ["content-type", "accept", "mcp-protocol-version", "mcp-session-id", "last-event-id"];
const RETURNED = ["content-type", "mcp-session-id", "cache-control"];
const BODY_MOST_BYTES = 8 * 1024 * 1024;

const jsonRpcError = (status: number, message: string) =>
  HttpServerResponse.text(
    JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }),
    {
      status,
      contentType: "application/json",
    },
  );

const NOT_GIVEN = HttpServerResponse.text("not found", { status: 404 });

/** Whether a peer at `address` is on this machine. */
export const loopbackPeer = (address: string | undefined): boolean => {
  if (address === undefined) return false;
  const bare = address.startsWith("::ffff:") ? address.slice(7) : address;
  return bare === "::1" || (isIP(bare) === 4 && bare.startsWith("127."));
};

const BODY_WITHIN_MS = 30_000;

const readBody = (incoming: IncomingMessage) =>
  Effect.callback<Buffer | "too large" | "unread">((resume) => {
    const chunks: Array<Buffer> = [];
    let size = 0;
    const timer = setTimeout(() => resume(Effect.succeed("unread")), BODY_WITHIN_MS);
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > BODY_MOST_BYTES) {
        incoming.off("data", onData);
        clearTimeout(timer);
        resume(Effect.succeed("too large"));
        return;
      }
      chunks.push(chunk);
    };
    incoming.on("data", onData);
    incoming.once("end", () => {
      clearTimeout(timer);
      resume(Effect.succeed(Buffer.concat(chunks)));
    });
    incoming.once("error", () => {
      clearTimeout(timer);
      resume(Effect.succeed("unread"));
    });
    return Effect.sync(() => clearTimeout(timer));
  });

/** How long the proxy waits for a server to start answering. */
export const ANSWER_WITHIN_MS = 60_000;

/** The most requests one session may have in flight through the proxy at once. */
export const IN_FLIGHT_MOST = 16;

const heldBack = (text: string, keys: ReadonlyArray<string>): number => {
  let held = 0;
  for (const key of keys)
    for (let length = Math.min(key.length - 1, text.length); length > held; length--)
      if (text.endsWith(key.slice(0, length))) {
        held = length;
        break;
      }
  return held;
};

const withoutKeys = (keys: ReadonlyArray<string>, name: string) => {
  const sought = keys.filter((key) => key.length >= 8);
  const decoder = new StringDecoder("utf8");
  let tail = "";
  const clean = (text: string) =>
    sought.reduce((said, key) => said.replaceAll(key, `<${name}>`), text);
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const text = clean(tail + decoder.write(chunk));
      const held = heldBack(text, sought);
      tail = text.slice(text.length - held);
      done(null, text.slice(0, text.length - held));
    },
    flush(done) {
      done(null, clean(tail + decoder.end()));
    },
  });
};

const forward = (
  target: SharedProxyTarget,
  method: string,
  incoming: IncomingMessage,
  body: Buffer,
  response: ServerResponse,
  revoked: AbortSignal,
  name: string,
  retryable: boolean,
) =>
  Effect.callback<number>((resume) => {
    const headers: Record<string, string> = {};
    for (const header of SENT) {
      const value = incoming.headers[header];
      if (typeof value === "string") headers[header] = value;
    }
    Object.assign(headers, target.headers);
    if (body.length > 0) headers["content-length"] = String(body.length);
    const url = new URL(target.url);
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const upstream = send(url, { method, headers, signal: revoked });
    const stop = () => upstream.destroy();
    response.once("close", stop);
    const waiting = setTimeout(() => {
      response.off("close", stop);
      upstream.destroy();
      if (!response.headersSent) {
        response.writeHead(504, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32000, message: "The server didn't answer in time." },
            id: null,
          }),
        );
      }
      resume(Effect.succeed(504));
    }, ANSWER_WITHIN_MS);
    upstream.once("error", () => {
      clearTimeout(waiting);
      response.off("close", stop);
      if (!response.headersSent) {
        response.writeHead(502, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32000, message: "Gram couldn't reach this server." },
            id: null,
          }),
        );
      } else response.destroy();
      resume(Effect.succeed(502));
    });
    upstream.once("response", (answer) => {
      clearTimeout(waiting);
      const status = answer.statusCode ?? 502;
      if (status === 401 && retryable) {
        answer.resume();
        response.off("close", stop);
        resume(Effect.succeed(RETRY));
        return;
      }
      if (status < 200 || status >= 300) {
        answer.resume();
        response.writeHead(502, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            error: {
              code: -32000,
              message:
                status === 401 || status === 403
                  ? `The server refused the key or sign-in Gram keeps for it (${status}). Check it in Settings → Connectors.`
                  : `The server answered ${status}.`,
            },
            id: null,
          }),
        );
        response.off("close", stop);
        resume(Effect.succeed(status));
        return;
      }
      const returned: Record<string, string> = {};
      for (const header of RETURNED) {
        const value = answer.headers[header];
        if (typeof value === "string") returned[header] = value;
      }
      response.writeHead(status, returned);
      answer.pipe(withoutKeys(Object.values(target.headers), name)).pipe(response);
      response.once("finish", () => {
        response.off("close", stop);
        resume(Effect.succeed(status));
      });
      answer.once("error", () => {
        response.destroy();
        resume(Effect.succeed(502));
      });
    });
    upstream.end(body);
    return Effect.sync(() => {
      clearTimeout(waiting);
      upstream.destroy();
    });
  });

/**
 * `/mcp/shared/<name>`: Gram's proxy to a shared http server that has a key, for agents on this
 * machine. Only a loopback peer with a live session token (`SharedProxyTokens`) reaches it, and
 * only for a server its thread is given through the proxy at this moment (`SharedProxyTargets`).
 * The agent's own `authorization` never goes on; the key Gram keeps does.
 */
export const SharedProxyRoute = Layer.unwrap(
  Effect.gen(function* () {
    const tokens = yield* SharedProxyTokens;
    const targets = yield* SharedProxyTargets;
    const inFlight = new Map<ThreadId, number>();
    const handle = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const incoming = NodeHttpServerRequest.toIncomingMessage(request);
        const response = NodeHttpServerRequest.toServerResponse(request);
        if (!(incoming instanceof IncomingMessage) || !(response instanceof ServerResponse))
          return HttpServerResponse.text("served over HTTP/1.1 only", { status: 505 });
        if (!loopbackPeer(incoming.socket.remoteAddress))
          return HttpServerResponse.text("forbidden: this machine only", { status: 403 });
        if (!["POST", "GET", "DELETE"].includes(request.method))
          return HttpServerResponse.text("method not allowed", {
            status: 405,
            headers: { allow: "POST, GET, DELETE" },
          });
        const path = new URL(request.url, "http://127.0.0.1").pathname;
        const name = decodeURIComponent(path.slice(SHARED_MCP_PREFIX.length));
        const token = bearerToken(request.headers);
        const holder = token === undefined ? undefined : yield* tokens.holderOf(token);
        if (holder === undefined)
          return HttpServerResponse.text("forbidden: this session's token is required", {
            status: 403,
          });
        const target = yield* targets.targetFor(holder.threadId, name);
        if (target === undefined) return NOT_GIVEN;
        const running = inFlight.get(holder.threadId) ?? 0;
        if (running >= IN_FLIGHT_MOST)
          return jsonRpcError(429, "Too many requests to this server at once. Try again.");
        inFlight.set(holder.threadId, running + 1);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            const left = (inFlight.get(holder.threadId) ?? 1) - 1;
            if (left <= 0) inFlight.delete(holder.threadId);
            else inFlight.set(holder.threadId, left);
          }),
        );
        const body = request.method === "POST" ? yield* readBody(incoming) : Buffer.alloc(0);
        if (body === "too large") return jsonRpcError(413, "The request is too large.");
        if (body === "unread") return jsonRpcError(400, "The request didn't arrive whole.");
        const send = (to: SharedProxyTarget, retryable: boolean) =>
          forward(to, request.method, incoming, body, response, holder.revoked, name, retryable);
        let status = yield* send(target, target.refreshed !== undefined);
        if (status === RETRY) {
          const again = yield* target.refreshed ?? Effect.succeed(undefined);
          if (again === undefined) {
            status = 401;
            response.writeHead(502, { "content-type": "application/json" });
            response.end(SIGN_IN_AGAIN);
          } else status = yield* send(again, false);
        }
        yield* targets.learned(target.url, status);
        return HttpServerResponse.empty();
      }).pipe(Effect.scoped);
    return HttpRouter.add("*", `${SHARED_MCP_PREFIX}*`, handle);
  }),
);

/** The proxy's route over this server's own targets. */
export const SharedProxyLive = SharedProxyRoute.pipe(Layer.provide(SharedProxyTargetsLive));

export { SharedProxyTokens } from "./shared-proxy-tokens.ts";
