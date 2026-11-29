import { mkdtempSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, layer } from "@effect/vitest";
import { GramRpcs, RequestId, ThreadId, WorkspaceId } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { ServerConfig } from "../config.ts";
import { ASK_ANSWER_PATH } from "../embedding/ask-answer.ts";
import { gitPlatformTest } from "../git/platform.ts";
import { removeDir } from "../git/test-repo.ts";
import { HttpServer, RpcClient, RpcSerialization, Socket } from "../platform/unstable.ts";
import { WINDOW_REFUSAL } from "../rpc/window-reach.ts";
import { makeFakeAgentAdapter } from "../runtime/fake-agent.ts";
import { TurnHooks } from "../runtime/hooks.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import { IDENTITY_HEADER, WINDOW_PARAM } from "./fronted-identity.ts";
import { makeTestProxy } from "./fronted-identity.testing.ts";
import { serverPort, ServerLayer } from "./server.ts";

// A person the proxy says signed in through a window's sign-in (`Actor.window`), end to end: the
// statement over a real socket, the RPC guard, and an answer over HTTP. They do the workspace's
// work and change nothing that would outlast that sign-in (`rpc/window-reach.ts`).

const proxy = makeTestProxy();
const dataDirs: string[] = [];
const WINDOW = { header: { crit: [WINDOW_PARAM], [WINDOW_PARAM]: true } };

const server = () => {
  const dataDir = mkdtempSync(join(tmpdir(), "gram-window-data-"));
  dataDirs.push(dataDir);
  return ServerLayer.pipe(
    Layer.provideMerge(makeFakeAgentAdapter({ reply: "echo" })),
    Layer.provide(TurnHooks.layerNoop),
    Layer.provide(gitPlatformTest()),
    Layer.provide(
      ServerConfig.layer({
        ...TEST_CONFIG,
        dataDir,
        frontedIdentity: proxy.config,
        embedding: true,
      }),
    ),
    Layer.orDie,
  );
};

const client = (port: number, statement: string) =>
  Effect.gen(function* () {
    const protocol = yield* Layer.build(
      RpcClient.layerProtocolSocket().pipe(
        Layer.provide(Socket.layerWebSocket(`ws://127.0.0.1:${port}/ws`)),
        Layer.provide(
          Layer.succeed(Socket.WebSocketConstructor)(
            (url) =>
              new (globalThis.WebSocket as unknown as new (
                url: string,
                init: { headers: Record<string, string> },
              ) => globalThis.WebSocket)(url, { headers: { [IDENTITY_HEADER]: statement } }),
          ),
        ),
        Layer.provide(RpcSerialization.layerJson),
      ),
    );
    return yield* RpcClient.make(GramRpcs).pipe(Effect.provideContext(protocol));
  });

const post = (port: number, path: string, body: string, statement: string) =>
  Effect.promise(
    () =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest(
          {
            host: "127.0.0.1",
            port,
            path,
            method: "POST",
            agent: false,
            headers: {
              "content-type": "application/json",
              "content-length": String(Buffer.byteLength(body)),
              [IDENTITY_HEADER]: statement,
            },
          },
          (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => (text += chunk));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
          },
        );
        req.on("error", reject);
        req.end(body);
      }),
  );

/** What a call came to: the window's refusal, or anything else (done, or refused for another reason). */
const outcome = <A, E, R>(call: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.exit(call), (exit) =>
    Exit.isFailure(exit) && Cause.pretty(exit.cause).includes(WINDOW_REFUSAL)
      ? "refused"
      : "not refused",
  );

describe("a window's sign-in", () => {
  afterAll(() => {
    for (const dir of dataDirs) removeDir(dir);
  });

  layer(server(), { excludeTestServices: true })("behind a fronting proxy", (it) => {
    it.effect("does the workspace's work and changes nothing that would outlast it", () =>
      Effect.gen(function* () {
        const port = serverPort(yield* HttpServer.HttpServer);
        const window = yield* client(port, proxy.statement({}, WINDOW));
        const browser = yield* client(port, proxy.statement());
        const workspaceId = WorkspaceId.make("w-shared");
        const lasting: Array<(c: typeof window) => Effect.Effect<unknown, unknown>> = [
          (c: typeof window) => c["memory.write"]({ workspaceId, path: "a.md", content: "x" }),
          (c: typeof window) => c["memory.delete"]({ workspaceId, path: "a.md" }),
          (c: typeof window) => c["memory.restore"]({ workspaceId, version: "v1" }),
          (c: typeof window) => c["orchestrator.releaseHeldBrief"]({ workspaceId, id: "held-1" }),
          (c: typeof window) => c["orchestrator.setPaused"]({ workspaceId, paused: false }),
          (c: typeof window) =>
            c["orchestrator.setFeaturePaused"]({ workspaceId, feature: "f", paused: false }),
          (c: typeof window) => c["workspace.remove"]({ workspaceId }),
          (c: typeof window) =>
            c["thread.park"]({ threadId: ThreadId.make("t-orchestrator"), parked: false }),
        ];
        for (const [index, call] of lasting.entries()) {
          expect([index, yield* outcome(call(window))]).toEqual([index, "refused"]);
          expect([index, yield* outcome(call(browser))]).toEqual([index, "not refused"]);
        }
        // Stopping and pausing, reading, and the thread's own work stay the window's.
        expect(
          yield* outcome(window["orchestrator.setPaused"]({ workspaceId, paused: true })),
        ).toBe("not refused");
        expect(yield* outcome(window["memory.list"]({ workspaceId }))).toBe("not refused");
        expect(yield* outcome(window["workspace.list"]())).toBe("not refused");
        expect(
          yield* outcome(window["thread.park"]({ threadId: ThreadId.make("t-1"), parked: true })),
        ).toBe("not refused");

        // An approval kept as a rule for every later session is refused it; once is its to give.
        const answer = (scope: "once" | "always", statement: string) =>
          post(
            port,
            ASK_ANSWER_PATH,
            JSON.stringify({
              threadId: "t-1",
              requestId: RequestId.make("no-such-request"),
              answer: { kind: "approval", decision: "allow", scope },
            }),
            statement,
          );
        const always = yield* answer("always", proxy.statement({}, WINDOW));
        expect(always.status).toBe(403);
        expect(always.body).toContain(WINDOW_REFUSAL);
        expect((yield* answer("once", proxy.statement({}, WINDOW))).status).toBe(404);
        expect((yield* answer("always", proxy.statement())).status).toBe(404);
      }).pipe(Effect.scoped),
    );
  });
});
