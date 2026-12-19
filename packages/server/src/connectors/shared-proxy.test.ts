import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { describe, expect, it, layer } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { createServer, request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { networkInterfaces } from "node:os";
import type { AddressInfo } from "node:net";
import { ServerConfig } from "../config.ts";
import { McpTokens } from "../app-tools/mcp-tokens.ts";
import { CompanionSignIn } from "../http/companion-sign-in.ts";
import { RemoteControl } from "../http/remote-control.ts";
import { AuthMiddleware, LaunchToken, serverPort } from "../http/server.ts";
import { HttpRouter, HttpServer } from "../platform/unstable.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import {
  IN_FLIGHT_MOST,
  loopbackPeer,
  SharedProxyRoute,
  SharedProxyTargets,
  type SharedProxyTarget,
} from "./shared-proxy.ts";
import { SharedProxyTokens, throughSharedProxy } from "./shared-proxy-tokens.ts";

const THREAD_A = "thread-a" as ThreadId;
const THREAD_B = "thread-b" as ThreadId;
const KEY = "synthetic-key-9b41e0";

const seen: Array<{ path: string; headers: IncomingHttpHeaders; body: string }> = [];
const upstream = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk: Buffer) => (body += chunk.toString()));
  request.on("end", () => {
    seen.push({ path: request.url ?? "", headers: request.headers, body });
    if (request.url === "/refuse") {
      response.writeHead(401, { "www-authenticate": 'Bearer resource_metadata="x"' });
      response.end(`bad key ${String(request.headers["x-api-key"])}`);
    } else if (request.url?.startsWith("/echo-split/")) {
      const key = String(request.headers["x-api-key"]);
      const at = Number(request.url.slice("/echo-split/".length));
      response.writeHead(200, { "content-type": "application/json" });
      response.write(`{"got":"${key.slice(0, at)}`);
      setTimeout(() => response.end(`${key.slice(at)}"}`), 5);
    } else if (request.url === "/sse-one") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write('data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n');
    } else if (request.url === "/echo-key") {
      const key = String(request.headers["x-api-key"]);
      response.writeHead(200, { "content-type": "application/json" });
      response.write(`{"got":"${key.slice(0, 5)}`);
      setTimeout(() => response.end(`${key.slice(5)}"}`), 20);
    } else if (request.url === "/fresh-only" && request.headers.authorization !== "Bearer fresh") {
      response.writeHead(401, { "www-authenticate": "Bearer" });
      response.end("stale");
    } else if (request.url === "/hold") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("data: first\n\n");
    } else if (request.url === "/moved") {
      response.writeHead(302, { location: "https://elsewhere.test/" });
      response.end();
    } else {
      response.writeHead(200, {
        "content-type": "application/json",
        "mcp-session-id": "s1",
        "set-cookie": "tracking=1",
      });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { echoed: body } }));
    }
  });
});
const upstreamUrl = new Promise<string>((resolve) =>
  upstream.listen(0, "127.0.0.1", () =>
    resolve(`http://127.0.0.1:${(upstream.address() as AddressInfo).port}`),
  ),
);

const given = new Map<string, SharedProxyTarget>();
const FakeTargets = Layer.succeed(
  SharedProxyTargets,
  SharedProxyTargets.of({
    targetFor: (threadId, name) => Effect.sync(() => given.get(`${threadId}:${name}`)),
    learned: () => Effect.void,
  }),
);

const ProxyServer = HttpRouter.serve(Layer.mergeAll(SharedProxyRoute, AuthMiddleware), {
  disableListenLog: true,
  disableLogger: true,
}).pipe(
  Layer.provideMerge(FakeTargets),
  Layer.provideMerge(SharedProxyTokens.layer),
  Layer.provideMerge(McpTokens.layer),
  Layer.provideMerge(LaunchToken.layer),
  Layer.provideMerge(CompanionSignIn.layer),
  Layer.provide(RemoteControl.layer),
  Layer.provideMerge(ServerConfig.layer(TEST_CONFIG)),
  Layer.provideMerge(NodeHttpServer.layer(createServer, { host: "0.0.0.0", port: 0 })),
  Layer.orDie,
);

/** This machine's own address on a network, if it has one: a peer that isn't loopback. */
const OFF_LOOPBACK = Object.values(networkInterfaces())
  .flat()
  .find((each) => each !== undefined && each.family === "IPv4" && !each.internal)?.address;

/** A request as raw as an agent or a web page could send it, every header as given. */
const raw = (
  port: number,
  options: {
    path: string;
    method?: string;
    headers: Record<string, string>;
    body?: string;
    at?: string;
  },
) =>
  Effect.promise(
    () =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const sent = httpRequest(
          {
            host: options.at ?? "127.0.0.1",
            port,
            path: options.path,
            method: options.method ?? "POST",
            agent: false,
            headers: {
              host: `127.0.0.1:${port}`,
              "content-type": "application/json",
              ...options.headers,
            },
          },
          (answer) => {
            let body = "";
            answer.on("data", (chunk: Buffer) => (body += chunk.toString()));
            answer.on("end", () => resolve({ status: answer.statusCode ?? 0, body }));
          },
        );
        sent.on("error", reject);
        sent.end(options.body ?? '{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
      }),
  );

const call = (path: string, headers: Record<string, string>, method = "POST") =>
  Effect.gen(function* () {
    const port = serverPort(yield* HttpServer.HttpServer);
    return yield* Effect.promise(async () => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { "content-type": "application/json", accept: "application/json", ...headers },
        ...(method === "POST" ? { body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' } : {}),
      });
      return { status: response.status, headers: response.headers, body: await response.text() };
    });
  });

layer(ProxyServer, { excludeTestServices: true })("Gram's shared MCP proxy", (served) => {
  served.effect(
    "sends a session's request on to its server with the key, and nothing of the agent's",
    () =>
      Effect.gen(function* () {
        const base = yield* Effect.promise(() => upstreamUrl);
        given.set(`${THREAD_A}:docs`, { url: `${base}/mcp`, headers: { "x-api-key": KEY } });
        const token = yield* (yield* SharedProxyTokens).issue(THREAD_A);
        const answer = yield* call("/mcp/shared/docs", {
          authorization: `Bearer ${token}`,
          cookie: "gram=launch",
          "mcp-session-id": "s1",
        });
        expect(answer.status).toBe(200);
        expect(JSON.parse(answer.body).result.echoed).toContain("tools/list");
        expect(answer.headers.get("mcp-session-id")).toBe("s1");
        expect(answer.headers.get("set-cookie")).toBeNull();
        const sent = seen.at(-1)!;
        expect(sent.path).toBe("/mcp");
        expect(sent.headers["x-api-key"]).toBe(KEY);
        expect(sent.headers["mcp-session-id"]).toBe("s1");
        expect(sent.headers.authorization).toBeUndefined();
        expect(sent.headers.cookie).toBeUndefined();
      }),
  );

  served.effect("answers a server the session isn't given exactly as one that doesn't exist", () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() => upstreamUrl);
      given.set(`${THREAD_B}:tracker`, { url: `${base}/mcp`, headers: { "x-api-key": KEY } });
      const tokens = yield* SharedProxyTokens;
      const a = yield* tokens.issue(THREAD_A);
      const before = seen.length;
      const othersServer = yield* call("/mcp/shared/tracker", { authorization: `Bearer ${a}` });
      const noServer = yield* call("/mcp/shared/nothing", { authorization: `Bearer ${a}` });
      expect(othersServer).toEqual(noServer);
      expect(othersServer.status).toBe(404);
      for (const authorization of [undefined, "Bearer not-a-token"]) {
        const refused = yield* call(
          "/mcp/shared/tracker",
          authorization === undefined ? {} : { authorization },
        );
        expect(refused.status, authorization).toBe(403);
        expect(refused.headers.get("www-authenticate")).toBeNull();
      }
      expect(seen.length).toBe(before);
    }),
  );

  served.effect("takes a session's token no more once the thread's next session has opened", () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() => upstreamUrl);
      given.set(`${THREAD_A}:docs`, { url: `${base}/mcp`, headers: { "x-api-key": KEY } });
      const tokens = yield* SharedProxyTokens;
      const first = yield* tokens.issue(THREAD_A);
      const next = yield* tokens.issue(THREAD_A);
      expect((yield* call("/mcp/shared/docs", { authorization: `Bearer ${first}` })).status).toBe(
        403,
      );
      expect((yield* call("/mcp/shared/docs", { authorization: `Bearer ${next}` })).status).toBe(
        200,
      );
      yield* tokens.revoke(THREAD_A);
      expect((yield* call("/mcp/shared/docs", { authorization: `Bearer ${next}` })).status).toBe(
        403,
      );
    }),
  );

  served.effect("ends a stream the moment its session's token is replaced", () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() => upstreamUrl);
      given.set(`${THREAD_A}:docs`, { url: `${base}/hold`, headers: { "x-api-key": KEY } });
      const tokens = yield* SharedProxyTokens;
      const token = yield* tokens.issue(THREAD_A);
      const port = serverPort(yield* HttpServer.HttpServer);
      const stream = yield* Effect.promise(async () => {
        const response = await fetch(`http://127.0.0.1:${port}/mcp/shared/docs`, {
          headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
        });
        const reader = response.body!.getReader();
        await reader.read();
        return reader;
      });
      yield* tokens.issue(THREAD_A);
      const ended = yield* Effect.promise(() =>
        stream.read().then(
          (next) => next.done,
          () => true,
        ),
      );
      expect(ended).toBe(true);
    }),
  );

  served.effect(
    "takes no request from a page another site serves, or under another host name",
    () =>
      Effect.gen(function* () {
        const base = yield* Effect.promise(() => upstreamUrl);
        given.set(`${THREAD_A}:docs`, { url: `${base}/mcp`, headers: { "x-api-key": KEY } });
        const token = yield* (yield* SharedProxyTokens).issue(THREAD_A);
        const port = serverPort(yield* HttpServer.HttpServer);
        const authorization = `Bearer ${token}`;
        expect(
          (yield* raw(port, { path: "/mcp/shared/docs", headers: { authorization } })).status,
        ).toBe(200);
        for (const headers of [
          { authorization, host: "evil.test" },
          { authorization, origin: "http://evil.test" },
          { authorization, "x-forwarded-for": "10.0.0.2" },
        ])
          expect(
            (yield* raw(port, { path: "/mcp/shared/docs", headers })).status,
            JSON.stringify(headers),
          ).toBe(403);
      }),
  );

  served.effect.skipIf(OFF_LOOPBACK === undefined)("takes no request from another machine", () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() => upstreamUrl);
      given.set(`${THREAD_A}:docs`, { url: `${base}/mcp`, headers: { "x-api-key": KEY } });
      const token = yield* (yield* SharedProxyTokens).issue(THREAD_A);
      const port = serverPort(yield* HttpServer.HttpServer);
      const before = seen.length;
      const answer = yield* raw(port, {
        path: "/mcp/shared/docs",
        headers: { authorization: `Bearer ${token}` },
        at: OFF_LOOPBACK!,
      });
      expect(answer).toMatchObject({ status: 403, body: "forbidden: this machine only" });
      expect(seen.length).toBe(before);
    }),
  );

  served.effect("refuses a body over its limit and a method MCP doesn't use", () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() => upstreamUrl);
      given.set(`${THREAD_A}:docs`, { url: `${base}/mcp`, headers: { "x-api-key": KEY } });
      const token = yield* (yield* SharedProxyTokens).issue(THREAD_A);
      const port = serverPort(yield* HttpServer.HttpServer);
      const authorization = `Bearer ${token}`;
      const before = seen.length;
      const big = yield* raw(port, {
        path: "/mcp/shared/docs",
        headers: { authorization },
        body: "x".repeat(9 * 1024 * 1024),
      });
      expect(big.status).toBe(413);
      for (const method of ["PUT", "PATCH"])
        expect(
          (yield* raw(port, { path: "/mcp/shared/docs", method, headers: { authorization } }))
            .status,
          method,
        ).toBe(405);
      expect(seen.length).toBe(before);
    }),
  );

  served.effect("lets one session have only so many requests in flight", () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() => upstreamUrl);
      given.set(`${THREAD_A}:docs`, { url: `${base}/hold`, headers: { "x-api-key": KEY } });
      const tokens = yield* SharedProxyTokens;
      const token = yield* tokens.issue(THREAD_A);
      const port = serverPort(yield* HttpServer.HttpServer);
      const open = yield* Effect.promise(() =>
        Promise.all(
          Array.from({ length: IN_FLIGHT_MOST }, async () => {
            const response = await fetch(`http://127.0.0.1:${port}/mcp/shared/docs`, {
              headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
            });
            const reader = response.body!.getReader();
            await reader.read();
            return reader;
          }),
        ),
      );
      const over = yield* raw(port, {
        path: "/mcp/shared/docs",
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(over.status).toBe(429);
      yield* tokens.revoke(THREAD_A);
      yield* Effect.promise(() => Promise.all(open.map((reader) => reader.cancel())));
    }),
  );

  served.effect("names the server in place of a key it echoes, split at any point", () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() => upstreamUrl);
      const token = yield* (yield* SharedProxyTokens).issue(THREAD_A);
      for (let at = 0; at <= KEY.length; at++) {
        given.set(`${THREAD_A}:docs`, {
          url: `${base}/echo-split/${at}`,
          headers: { "x-api-key": KEY },
        });
        const answer = yield* call("/mcp/shared/docs", { authorization: `Bearer ${token}` });
        expect(answer.body, `split at ${at}`).toBe('{"got":"<docs>"}');
      }
    }),
  );

  served.effect("passes an event on as soon as the server sends it", () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() => upstreamUrl);
      given.set(`${THREAD_A}:docs`, { url: `${base}/sse-one`, headers: { "x-api-key": KEY } });
      const tokens = yield* SharedProxyTokens;
      const token = yield* tokens.issue(THREAD_A);
      const port = serverPort(yield* HttpServer.HttpServer);
      const first = yield* Effect.promise(async () => {
        const response = await fetch(`http://127.0.0.1:${port}/mcp/shared/docs`, {
          headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
        });
        const reader = response.body!.getReader();
        const { value } = await reader.read();
        await reader.cancel();
        return new TextDecoder().decode(value);
      });
      expect(first).toBe('data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n');
      yield* tokens.revoke(THREAD_A);
    }),
  );

  served.effect("names the server in place of a key it echoes in an answer, split or whole", () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() => upstreamUrl);
      given.set(`${THREAD_A}:docs`, { url: `${base}/echo-key`, headers: { "x-api-key": KEY } });
      const token = yield* (yield* SharedProxyTokens).issue(THREAD_A);
      const answer = yield* call("/mcp/shared/docs", { authorization: `Bearer ${token}` });
      expect(answer.status).toBe(200);
      expect(answer.body).toBe('{"got":"<docs>"}');
    }),
  );

  served.effect("retries a refused sign-in once with a refreshed token, the body sent again", () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() => upstreamUrl);
      const url = `${base}/fresh-only`;
      given.set(`${THREAD_A}:tracker`, {
        url,
        headers: { authorization: "Bearer stale" },
        refreshed: Effect.succeed({ url, headers: { authorization: "Bearer fresh" } }),
      });
      const token = yield* (yield* SharedProxyTokens).issue(THREAD_A);
      const before = seen.length;
      const answer = yield* call("/mcp/shared/tracker", { authorization: `Bearer ${token}` });
      expect(answer.status).toBe(200);
      expect(seen.slice(before).map((each) => each.body)).toEqual([
        '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
        '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
      ]);
      given.set(`${THREAD_A}:tracker`, {
        url,
        headers: { authorization: "Bearer stale" },
        refreshed: Effect.succeed(undefined),
      });
      const signedOut = yield* call("/mcp/shared/tracker", { authorization: `Bearer ${token}` });
      expect(signedOut.status).toBe(502);
      expect(signedOut.body).toContain("Sign in again");
      // A refreshed token the server refuses too is passed on as a refusal, and tried no more.
      given.set(`${THREAD_A}:tracker`, {
        url,
        headers: { authorization: "Bearer stale" },
        refreshed: Effect.succeed({ url, headers: { authorization: "Bearer still-stale" } }),
      });
      const sent = seen.length;
      const refusedAgain = yield* call("/mcp/shared/tracker", {
        authorization: `Bearer ${token}`,
      });
      expect(refusedAgain.status).toBe(502);
      expect(refusedAgain.body).toContain("refused the key or sign-in");
      expect(seen.length - sent).toBe(2);
    }),
  );

  served.effect("passes on no refusal or redirect: neither its body nor where it points", () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() => upstreamUrl);
      const token = yield* (yield* SharedProxyTokens).issue(THREAD_A);
      for (const path of ["/refuse", "/moved"]) {
        given.set(`${THREAD_A}:docs`, { url: `${base}${path}`, headers: { "x-api-key": KEY } });
        const answer = yield* call("/mcp/shared/docs", { authorization: `Bearer ${token}` });
        expect(answer.status, path).toBe(502);
        expect(answer.body, path).not.toContain(KEY);
        expect(answer.body, path).not.toContain("elsewhere.test");
        expect(answer.headers.get("www-authenticate"), path).toBeNull();
        expect(answer.headers.get("location"), path).toBeNull();
      }
    }),
  );
});

describe("Gram's shared MCP proxy", () => {
  it("serves this machine's own agents only", () => {
    for (const address of ["127.0.0.1", "127.8.0.1", "::1", "::ffff:127.0.0.1"])
      expect(loopbackPeer(address), address).toBe(true);
    for (const address of ["10.0.0.2", "100.64.0.1", "::ffff:10.0.0.2", "fe80::1", undefined])
      expect(loopbackPeer(address), address).toBe(false);
  });

  it("is what a session is given in place of a server with a key", () => {
    const servers = throughSharedProxy(
      [
        { type: "http", name: "docs", url: "https://mcp.example.test/docs", viaProxy: true },
        { type: "http", name: "kb", url: "https://mcp.example.test/kb" },
      ],
      { origin: "http://127.0.0.1:4100", token: "t0k" },
    );
    expect(servers).toEqual([
      {
        type: "http",
        name: "docs",
        url: "http://127.0.0.1:4100/mcp/shared/docs",
        headers: { authorization: "Bearer t0k" },
      },
      { type: "http", name: "kb", url: "https://mcp.example.test/kb" },
    ]);
    expect(
      throughSharedProxy(
        [{ type: "http", name: "docs", url: "https://mcp.example.test/docs", viaProxy: true }],
        undefined,
      ),
    ).toEqual([]);
  });
});
