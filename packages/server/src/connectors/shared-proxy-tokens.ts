import type { SessionMcpServer, ThreadId } from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { HttpServer } from "../platform/unstable.ts";
import { makeLaunchToken, SHARED_MCP_PREFIX, tokensEqual } from "../http/auth.ts";

/**
 * The tokens Gram's shared MCP proxy takes, one per session: a session that is given a server
 * through the proxy carries its thread's token, and nothing else reaches the proxy. Each open
 * revokes the thread's last one, which aborts what it still streams, and a session's token is
 * revoked when that session ends, when its thread closes, and when Gram restarts (they live in
 * memory). Not the app-tools bearer: this token can't call Gram's tools, nor that one a shared
 * server.
 */
export class SharedProxyTokens extends Context.Service<
  SharedProxyTokens,
  {
    /** A new random 256-bit hex token for the thread's session; its earlier one is revoked. */
    readonly issue: (threadId: ThreadId) => Effect.Effect<string>;
    /** The thread a live token was issued to, compared in constant time, and its revocation. */
    readonly holderOf: (
      token: string,
    ) => Effect.Effect<{ readonly threadId: ThreadId; readonly revoked: AbortSignal } | undefined>;
    readonly revoke: (threadId: ThreadId) => Effect.Effect<void>;
    /** Revokes `token` if it is still the thread's: its session ended. */
    readonly retire: (threadId: ThreadId, token: string) => Effect.Effect<void>;
  }
>()("@gram/server/SharedProxyTokens") {
  static readonly layer = Layer.sync(SharedProxyTokens, () => {
    const byThread = new Map<ThreadId, { token: string; controller: AbortController }>();
    const revoke = (threadId: ThreadId) => {
      byThread.get(threadId)?.controller.abort();
      byThread.delete(threadId);
    };
    return SharedProxyTokens.of({
      issue: (threadId) =>
        Effect.sync(() => {
          revoke(threadId);
          const token = makeLaunchToken();
          byThread.set(threadId, { token, controller: new AbortController() });
          return token;
        }),
      holderOf: (token) =>
        Effect.sync(() => {
          let found: { threadId: ThreadId; revoked: AbortSignal } | undefined;
          for (const [threadId, held] of byThread)
            if (tokensEqual(held.token, token))
              found = { threadId, revoked: held.controller.signal };
          return found;
        }),
      revoke: (threadId) => Effect.sync(() => revoke(threadId)),
      retire: (threadId, token) =>
        Effect.sync(() => {
          const held = byThread.get(threadId);
          if (held !== undefined && tokensEqual(held.token, token)) revoke(threadId);
        }),
    });
  });
}

/**
 * `servers` as a session opens with them: each one Gram reaches through its proxy (`viaProxy`)
 * becomes the proxy's address for it with the session's `token`, so the agent never holds the
 * server's key or even its address. Without a proxy (`origin` undefined) those are left out.
 */
export const throughSharedProxy = (
  servers: ReadonlyArray<SessionMcpServer>,
  proxy: { readonly origin: string; readonly token: string } | undefined,
): ReadonlyArray<SessionMcpServer> =>
  servers.flatMap((server): ReadonlyArray<SessionMcpServer> => {
    if (server.type !== "http" || server.viaProxy !== true) return [server];
    if (proxy === undefined) return [];
    return [
      {
        type: "http",
        name: server.name,
        url: `${proxy.origin}${SHARED_MCP_PREFIX}${encodeURIComponent(server.name)}`,
        headers: { authorization: `Bearer ${proxy.token}` },
      },
    ];
  });

/** A session's shared servers as it opens with them, and what revokes its proxy token at its end. */
export interface SessionSharedServers {
  readonly servers: ReadonlyArray<SessionMcpServer> | undefined;
  readonly ended: Effect.Effect<void>;
}

/**
 * `throughSharedProxy` for a thread's next session: a new token for it from `tokens`, at the
 * address `server` listens on; without either, the servers that need the proxy are left out. Any
 * token the thread held is revoked, whether or not the session is given a proxied server.
 */
export const sharedThroughProxyWith =
  (
    tokens: Option.Option<SharedProxyTokens["Service"]>,
    server: Option.Option<HttpServer.HttpServer["Service"]>,
  ) =>
  (
    threadId: ThreadId,
    servers: ReadonlyArray<SessionMcpServer> | undefined,
  ): Effect.Effect<SessionSharedServers> =>
    Effect.gen(function* () {
      if (Option.isNone(tokens))
        return {
          servers: servers === undefined ? undefined : throughSharedProxy(servers, undefined),
          ended: Effect.void,
        };
      if (servers === undefined || !servers.some((each) => each.type === "http" && each.viaProxy)) {
        yield* tokens.value.revoke(threadId);
        return { servers, ended: Effect.void };
      }
      if (Option.isNone(server))
        return { servers: throughSharedProxy(servers, undefined), ended: Effect.void };
      const token = yield* tokens.value.issue(threadId);
      return {
        servers: throughSharedProxy(servers, {
          origin: `http://127.0.0.1:${"port" in server.value.address ? server.value.address.port : 0}`,
          token,
        }),
        ended: tokens.value.retire(threadId, token),
      };
    });
