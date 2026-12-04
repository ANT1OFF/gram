import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { appToolsAt, type AppToolsHandshake } from "./remote-app-tools.ts";

const reply = (res: ServerResponse, id: unknown, result: unknown) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
};

const QUICK: AppToolsHandshake = { attemptMs: 200, attempts: 3, backoffMs: 10 };

/**
 * A synthetic app-tools endpoint: the first `silent` initialize requests get no answer, as when a
 * joined machine's route to the server is down, and `status` answers every request with that HTTP
 * status instead, as for a revoked token.
 */
const endpoint = (behaviour: { readonly silent?: number; readonly status?: number }) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const seen = { initialize: 0, refused: 0 };
      const held: Array<ServerResponse> = [];
      const server = createServer((req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== "POST") {
          res.writeHead(405).end();
          return;
        }
        let body = "";
        req.on("data", (chunk: Buffer) => (body += chunk.toString()));
        req.on("end", () => {
          if (behaviour.status !== undefined) {
            seen.refused += 1;
            res.writeHead(behaviour.status).end();
            return;
          }
          const message = JSON.parse(body) as {
            id?: unknown;
            method: string;
            params?: { protocolVersion?: string };
          };
          if (message.method === "initialize") {
            seen.initialize += 1;
            if (seen.initialize <= (behaviour.silent ?? 0)) {
              held.push(res);
              return;
            }
            reply(res, message.id, {
              protocolVersion: message.params?.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "synthetic", version: "1.0.0" },
            });
          } else if (message.method === "tools/list") {
            reply(res, message.id, { tools: [{ name: "echo", inputSchema: { type: "object" } }] });
          } else {
            res.writeHead(202).end();
          }
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      return { url: `http://127.0.0.1:${port}/mcp`, seen, server, held };
    }),
    ({ server, held }) =>
      Effect.promise(async () => {
        for (const res of held) res.destroy();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }),
  );

describe("appToolsAt", () => {
  it.live("tries the handshake again when the endpoint doesn't answer at first", () =>
    Effect.gen(function* () {
      const at = yield* endpoint({ silent: 1 });
      const tools = yield* appToolsAt({ url: at.url, headers: {} }, QUICK);
      expect(tools.tools.map((tool) => tool.name)).toEqual(["echo"]);
      expect(at.seen.initialize).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.live("gives up after its tries when the endpoint never answers", () =>
    Effect.gen(function* () {
      const at = yield* endpoint({ silent: 99 });
      const exit = yield* Effect.exit(appToolsAt({ url: at.url, headers: {} }, QUICK));
      expect(Exit.isFailure(exit)).toBe(true);
      expect(at.seen.initialize).toBe(QUICK.attempts);
    }).pipe(Effect.scoped),
  );

  it.live("doesn't try again when the endpoint refuses the token", () =>
    Effect.gen(function* () {
      const at = yield* endpoint({ status: 401 });
      const exit = yield* Effect.exit(appToolsAt({ url: at.url, headers: {} }, QUICK));
      expect(Exit.isFailure(exit)).toBe(true);
      expect(at.seen.refused).toBe(1);
    }).pipe(Effect.scoped),
  );
});
