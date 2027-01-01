import { spawnDescription } from "../orchestration/spawn-description.ts";
import { LOCAL_HOST_ID, mergesWhenReadyByDefault, sessionHostOf } from "@gram/contracts";
import { ThreadStore } from "../persistence/thread-store.ts";
import * as Option from "effect/Option";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import {
  ProtocolError,
  ProtocolErrorCode,
  Server,
  type CallToolResult,
  type RequestId,
  type Tool,
} from "@modelcontextprotocol/server";
import {
  appToolAnnotations,
  appToolResultContent,
  listedInputSchema,
  type AppTool,
} from "@gram/agents";
import { CORE_APP_TOOLS } from "@gram/agents/claude";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { IncomingMessage, ServerResponse } from "node:http";
import { bearerToken, MCP_PATH } from "../http/auth.ts";
import { HOST_MCP_PATH } from "../host/machine-keys.ts";
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "../platform/unstable.ts";
import { CodexCallLimit, endedWhenHung } from "./call-limit.ts";
import { McpTokens } from "./mcp-tokens.ts";
import { AppToolRegistry } from "./registry.ts";
import { withTupleItems } from "./tuple-items.ts";

/** An app tool's input as an MCP `inputSchema`; throws unless the schema is an object. */
export const toolInputSchema = (tool: AppTool): Tool["inputSchema"] => {
  const doc = Schema.toJsonSchemaDocument(tool.input);
  if (doc.schema["type"] !== "object") {
    throw new Error(`App tool ${tool.descriptor.name} input must be an object schema`);
  }
  return {
    ...withTupleItems(
      listedInputSchema({
        ...doc.schema,
        ...(Object.keys(doc.definitions).length === 0 ? {} : { $defs: doc.definitions }),
      }),
    ),
    type: "object",
  };
};

export const listedToolInput = (tool: AppTool, offerHold: boolean) => {
  const schema = toolInputSchema(tool);
  if (offerHold || tool.descriptor.name !== "spawn_worker" || !schema.properties) return schema;
  const { holdMerge: _, ...properties } = schema.properties;
  return { ...schema, properties };
};

const textResult = (text: string, isError = false): CallToolResult =>
  isError
    ? { isError: true, content: [{ type: "text", text }] }
    : { content: [{ type: "text", text }] };

/** Runs the tool (which decodes its own input) and renders the outcome. Fails only on defects. */
export const callAppTool = (tool: AppTool, args: unknown): Effect.Effect<CallToolResult> =>
  tool.run(args).pipe(
    Effect.map((output): CallToolResult => ({ content: appToolResultContent(output) })),
    Effect.catchTag("AppToolError", (error) =>
      Effect.succeed({
        ...textResult(error.message, true),
        ...(error.approvalResolution === undefined
          ? {}
          : {
              structuredContent: {
                tool: error.tool,
                executionStarted: false,
                approvalResolution: error.approvalResolution,
              },
            }),
      }),
    ),
  );

interface McpCalls {
  readonly offerHold: Effect.Effect<boolean>;
  start(id: RequestId): AbortController;
  finish(id: RequestId, controller: AbortController): void;
  cancel(id: RequestId): void;
  readonly disconnected: AbortSignal;
  readonly authorization: AbortSignal;
}

export const makeMcpServer = (tools: () => ReadonlyArray<AppTool>, calls?: McpCalls): Server => {
  const server = new Server({ name: "gram", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler("tools/list", async () => {
    const offerHold = calls !== undefined && (await Effect.runPromise(calls.offerHold));
    return {
      tools: tools().map((tool) => ({
        name: tool.descriptor.name,
        description:
          tool.descriptor.name === "spawn_worker"
            ? spawnDescription(offerHold)
            : tool.descriptor.description,
        inputSchema: listedToolInput(tool, offerHold),
        annotations: appToolAnnotations(tool.descriptor.class),
        ...(CORE_APP_TOOLS.has(tool.descriptor.name)
          ? { _meta: { "anthropic/alwaysLoad": true } }
          : {}),
      })),
    };
  });
  server.setRequestHandler("tools/call", (request, ctx) => {
    const tool = tools().find((t) => t.descriptor.name === request.params.name);
    if (tool === undefined) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `Unknown tool: ${request.params.name}`,
      );
    }
    const controller = calls?.start(ctx.mcpReq.id);
    const signal =
      controller === undefined || calls === undefined
        ? ctx.mcpReq.signal
        : AbortSignal.any([
            ctx.mcpReq.signal,
            controller.signal,
            calls.disconnected,
            calls.authorization,
          ]);
    return Effect.runPromise(callAppTool(tool, request.params.arguments ?? {}), { signal }).finally(
      () => {
        if (controller !== undefined) calls?.finish(ctx.mcpReq.id, controller);
      },
    );
  });
  if (calls !== undefined)
    server.setNotificationHandler("notifications/cancelled", (notification) => {
      if (notification.params.requestId !== undefined) calls.cancel(notification.params.requestId);
    });
  return server;
};

const methodNotAllowed = HttpServerResponse.text(
  JSON.stringify({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed." },
    id: null,
  }),
  { status: 405, contentType: "application/json", headers: { allow: "POST" } },
);

/**
 * `POST /mcp`: the app-tool registry over stateless streamable HTTP, for the thread the bearer token
 * was issued to. Stateless mode offers no standalone SSE stream or session to delete, so GET and
 * DELETE get 405, which clients treat as "not supported".
 */
export const McpRoute = Layer.unwrap(
  Effect.gen(function* () {
    const store = Option.getOrUndefined(yield* Effect.serviceOption(ThreadStore));
    const tokens = yield* McpTokens;
    const registry = yield* AppToolRegistry;
    const scope = yield* Effect.scope;
    const codexLimit = yield* CodexCallLimit;
    const running = new Map<AbortSignal, Map<RequestId, AbortController>>();
    const handle = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        if (request.method !== "POST") return methodNotAllowed;
        const token = bearerToken(request.headers);
        const identity = token === undefined ? undefined : yield* tokens.authorizationFor(token);
        if (identity === undefined) {
          return HttpServerResponse.text("unauthorized: bearer token required", { status: 401 });
        }
        const { threadId, signal: authorization } = identity;
        const audience = yield* registry.audienceOf(threadId);
        const thread =
          store === undefined
            ? undefined
            : yield* store.getThread(threadId).pipe(Effect.orElseSucceed(() => undefined));
        const localAntigravity =
          thread?.model.agent === "antigravity" && sessionHostOf(thread) === LOCAL_HOST_ID;
        const disconnected = new AbortController();
        const incoming = NodeHttpServerRequest.toIncomingMessage(request);
        const response = NodeHttpServerRequest.toServerResponse(request);
        if (!(incoming instanceof IncomingMessage) || !(response instanceof ServerResponse)) {
          return HttpServerResponse.text("MCP is served over HTTP/1.1", { status: 505 });
        }
        const onClose = () => {
          if (!response.writableEnded) disconnected.abort();
        };
        response.once("close", onClose);
        const bound = yield* registry.boundFor(threadId);
        const tools = () => {
          const all = bound.forTransport(threadId, audience, localAntigravity);
          return thread?.model.agent === "codex"
            ? all.map((tool) => endedWhenHung(tool, codexLimit, scope))
            : all;
        };
        const server = makeMcpServer(tools, {
          offerHold:
            audience !== "orchestrator" || !store
              ? Effect.succeed(false)
              : store.getThreadWithAuthority(threadId, threadId).pipe(
                  Effect.map(
                    ({ context }) =>
                      context.workspace !== undefined &&
                      mergesWhenReadyByDefault(context.workspace.charter),
                  ),
                  Effect.orElseSucceed(() => false),
                ),
          disconnected: disconnected.signal,
          authorization,
          start: (id) => {
            if (authorization.aborted)
              throw new ProtocolError(ProtocolErrorCode.InvalidRequest, "Authorization revoked.");
            const active = running.get(authorization) ?? new Map<RequestId, AbortController>();
            if (active.has(id))
              throw new ProtocolError(
                ProtocolErrorCode.InvalidRequest,
                "Duplicate active request id.",
              );
            const controller = new AbortController();
            active.set(id, controller);
            running.set(authorization, active);
            return controller;
          },
          finish: (id, controller) => {
            const active = running.get(authorization);
            if (active?.get(id) !== controller) return;
            active.delete(id);
            if (active.size === 0) running.delete(authorization);
          },
          cancel: (id) => running.get(authorization)?.get(id)?.abort(),
        });
        const transport = new NodeStreamableHTTPServerTransport({ enableJsonResponse: true });
        yield* Effect.acquireUseRelease(
          Effect.promise(() => server.connect(transport)),
          () => Effect.promise(() => transport.handleRequest(incoming, response)),
          () =>
            Effect.promise(async () => {
              response.off("close", onClose);
              await server.close();
            }),
        );
        return HttpServerResponse.empty();
      });
    return Layer.mergeAll(
      HttpRouter.add("*", MCP_PATH, handle),
      HttpRouter.add("*", HOST_MCP_PATH, handle),
    );
  }),
);
