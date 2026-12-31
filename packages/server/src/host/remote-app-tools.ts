import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import type { McpEndpoint, RemoteAppTools } from "@gram/agents";
import { Client, SdkHttpError, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import { DAY_MS } from "../zone-time.ts";
import * as Predicate from "effect/Predicate";

const CALL_TIMEOUT_MS = DAY_MS;

const NO_BODY = new Set([101, 103, 204, 205, 304]);

const untimedFetch = (input: string | URL, init?: RequestInit): Promise<Response> =>
  new Promise((resolve, reject) => {
    const target = new URL(input);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const request = send(
      target,
      {
        method: init?.method ?? "GET",
        headers,
        ...(init?.signal == null ? {} : { signal: init.signal }),
      },
      (response) => {
        const status = response.statusCode ?? 500;
        const replyHeaders = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (value !== undefined)
            replyHeaders.set(name, Array.isArray(value) ? value.join(", ") : value);
        }
        if (NO_BODY.has(status)) response.resume();
        resolve(
          new Response(
            NO_BODY.has(status) ? null : (Readable.toWeb(response) as ReadableStream<Uint8Array>),
            { status, statusText: response.statusMessage ?? "", headers: replyHeaders },
          ),
        );
      },
    );
    request.once("error", reject);
    const body = init?.body;
    if (body === undefined || body === null) request.end();
    else if (typeof body === "string" || body instanceof Uint8Array) request.end(body);
    else {
      request.destroy();
      reject(new Error("The app-tools connection sends only text bodies."));
    }
  });

/**
 * How a session's first reach of its app tools is tried: each handshake (`initialize`, then
 * `tools/list`) may take `attemptMs`, and one that fails is tried again up to `attempts` in all,
 * `backoffMs` apart at first and doubling. A joined machine's route to the server drops for a few
 * seconds to a few minutes while the network in between is redeployed; the SDK's own single 60 s
 * try left the session unopened and its thread in error ("MCP error -32001: Request timed out")
 * though the route came back minutes later. A handshake has no side effects and no turn has
 * started, so trying it again repeats nothing. 20 s, 5 tries and 5 s doubling stay under 3 minutes.
 */
export interface AppToolsHandshake {
  readonly attemptMs: number;
  readonly attempts: number;
  readonly backoffMs: number;
}

export const APP_TOOLS_HANDSHAKE: AppToolsHandshake = {
  attemptMs: 20_000,
  attempts: 5,
  backoffMs: 5_000,
};

const TOKEN_REFUSED_STATUSES: ReadonlySet<number> = new Set([401, 403, 404]);

const statusOrCodeOf = (error: Error): number | string | undefined => {
  if (error instanceof SdkHttpError) return error.status;
  return "code" in error && (typeof error.code === "number" || typeof error.code === "string")
    ? error.code
    : undefined;
};

const refused = (error: Error): boolean =>
  error instanceof SdkHttpError &&
  error.status !== undefined &&
  TOKEN_REFUSED_STATUSES.has(error.status);

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

const handshake = (endpoint: McpEndpoint, attemptMs: number) =>
  Effect.tryPromise({
    try: async () => {
      const client = new Client({ name: "gram-host", version: "1.0.0" });
      const transport = new StreamableHTTPClientTransport(new URL(endpoint.url), {
        requestInit: { headers: { ...endpoint.headers } },
        fetch: untimedFetch,
      });
      try {
        await client.connect(transport, { timeout: attemptMs });
        const listed = await client.listTools(undefined, { timeout: attemptMs });
        return { client, listed };
      } catch (error) {
        await client.close().catch(() => undefined);
        throw error;
      }
    },
    catch: asError,
  });

/**
 * A thread's app tools as the server's MCP endpoint serves them, for a session the host opens: the
 * tools it lists now, and each call made to it. The endpoint's bearer token stays in this process;
 * the agent sees an in-process server. The connection closes with the scope.
 */
export const appToolsAt = (
  endpoint: McpEndpoint,
  timing: AppToolsHandshake = APP_TOOLS_HANDSHAKE,
): Effect.Effect<RemoteAppTools, Error, Scope.Scope> =>
  Effect.gen(function* () {
    const { client, listed } = yield* Effect.acquireRelease(
      handshake(endpoint, timing.attemptMs).pipe(
        Effect.tapError((error) =>
          Effect.logInfo("app tools: a handshake failed").pipe(
            Effect.annotateLogs({ error: error.name, code: statusOrCodeOf(error) ?? "" }),
          ),
        ),
        Effect.retry({
          times: Math.max(0, timing.attempts - 1),
          schedule: Schedule.exponential(Duration.millis(timing.backoffMs)),
          while: (error) => !refused(error),
        }),
      ),
      (open) => Effect.promise(() => open.client.close().catch(() => undefined)),
    );
    return {
      tools: listed.tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: tool.inputSchema,
        alwaysLoad: tool["_meta"]?.["anthropic/alwaysLoad"] === true,
        ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
      })),
      call: (name, args, signal) =>
        client.callTool(
          { name, arguments: Predicate.isObject(args) ? args : {} },
          { timeout: CALL_TIMEOUT_MS, ...(signal === undefined ? {} : { signal }) },
        ),
    } satisfies RemoteAppTools;
  });
