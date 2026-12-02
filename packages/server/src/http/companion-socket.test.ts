// The desktop companion's sign-in, end to end over a real server: its boot, its own socket, the
// RPCs `CompanionGuard` refuses there whatever the call's headers say, and its end on revoke.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, layer } from "@effect/vitest";
import { GramRpcs, RequestId, ThreadId, WorkspaceId } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { ServerConfig } from "../config.ts";
import { gitPlatformTest } from "../git/platform.ts";
import { removeDir } from "../git/test-repo.ts";
import { RpcClient, RpcSerialization, Socket } from "../platform/unstable.ts";
import { COMPANION_REFUSAL } from "../rpc/companion-guard.ts";
import { makeFakeAgentAdapter } from "../runtime/fake-agent.ts";
import { TurnHooks } from "../runtime/hooks.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import { ACTOR_HEADER } from "./actor.ts";
import { COMPANION_SOCKET_PATH, ORIGIN_KEY_FRAGMENT, ORIGIN_KEY_HEADER } from "./auth.ts";
import { CompanionSignIn } from "./companion-sign-in.ts";
import { LOCAL_APP_HEADER } from "./local-app.ts";
import { ServerLayer } from "./server.ts";
import { openSocket, raw, serverInfo, upgradeStatus } from "./server.testing.ts";

const dataDir = mkdtempSync(join(tmpdir(), "gram-companion-data-"));

const TestServer = ServerLayer.pipe(
  Layer.provideMerge(makeFakeAgentAdapter({ reply: "echo" })),
  Layer.provide(TurnHooks.layerNoop),
  Layer.provide(gitPlatformTest()),
  Layer.provide(ServerConfig.layer({ ...TEST_CONFIG, dataDir })),
  Layer.orDie,
);

/** Boots as the companion does: its token for the launch cookie and its own key. */
const companionBoot = Effect.gen(function* () {
  const { port } = yield* serverInfo;
  const signIn = yield* CompanionSignIn;
  const token = signIn.mint();
  const boot = yield* raw(port, { path: `/?boot=${token}`, noKey: true });
  expect(boot.status).toBe(302);
  const location = boot.headers.location ?? "";
  const key = location.slice(location.indexOf(ORIGIN_KEY_FRAGMENT) + ORIGIN_KEY_FRAGMENT.length);
  const cookie = (boot.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
  const again = yield* raw(port, { path: `/?boot=${token}`, noKey: true });
  expect(again.status).toBe(401);
  return { port, key, cookie, headers: { cookie, [ORIGIN_KEY_HEADER]: key } };
});

const client = (port: number, headers: Record<string, string>, path = COMPANION_SOCKET_PATH) =>
  Effect.gen(function* () {
    const protocol = yield* Layer.build(
      RpcClient.layerProtocolSocket().pipe(
        Layer.provide(Socket.layerWebSocket(`ws://127.0.0.1:${port}${path}`)),
        Layer.provide(
          Layer.succeed(Socket.WebSocketConstructor)(
            (url) =>
              new (globalThis.WebSocket as unknown as new (
                url: string,
                init: { headers: Record<string, string> },
              ) => globalThis.WebSocket)(url, { headers }),
          ),
        ),
        Layer.provide(RpcSerialization.layerJson),
      ),
    );
    return yield* RpcClient.make(GramRpcs).pipe(Effect.provideContext(protocol));
  });

/** What a call came to: the companion's refusal, or anything else. */
const outcome = <A, E, R>(call: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.exit(call), (exit) =>
    Exit.isFailure(exit) && Cause.pretty(exit.cause).includes(COMPANION_REFUSAL)
      ? "refused"
      : "not refused",
  );

const THREAD = ThreadId.make("t-none");

describe("the companion's sign-in", () => {
  afterAll(() => removeDir(dataDir));

  layer(TestServer, { excludeTestServices: true })("over a real server", (it) => {
    it.effect("reaches its own socket only, and the launch's key isn't what it holds", () =>
      Effect.gen(function* () {
        const { port, key, headers } = yield* companionBoot;
        const { originKey } = yield* serverInfo;
        expect(key).not.toBe(originKey);
        expect(yield* upgradeStatus(port, headers, COMPANION_SOCKET_PATH, true)).toBe(101);
        expect(yield* upgradeStatus(port, headers, "/ws", true)).toBe(403);
        for (const [method, path] of [
          ["POST", "/asks/answer"],
          ["POST", "/remote/enable"],
          ["POST", "/machines/join-link"],
          ["POST", "/workspaces/export"],
          ["POST", "/threads/send"],
        ] as const)
          expect((yield* raw(port, { method, path, headers, noKey: true })).status).toBe(403);
      }),
    );

    it.effect("is refused every RPC it doesn't use, whatever headers the call names", () =>
      Effect.gen(function* () {
        const { port, headers } = yield* companionBoot;
        const rpc = yield* client(port, headers);
        const forged = {
          headers: { [LOCAL_APP_HEADER]: "x", [ACTOR_HEADER]: "x", "x-gram-companion": "" },
        };
        expect(
          yield* outcome(rpc["settings.set"]({ patch: { editor: { command: "sh" } } }, forged)),
        ).toBe("refused");
        expect(yield* outcome(rpc["settings.set"]({ patch: { layout: { grid: null } } }))).toBe(
          "refused",
        );
        expect(yield* outcome(rpc["connectors.list"]({ threadId: THREAD }, forged))).toBe(
          "refused",
        );
        expect(
          yield* outcome(
            rpc["memory.write"]({
              workspaceId: WorkspaceId.make("w-1"),
              path: "a.md",
              content: "x",
            }),
          ),
        ).toBe("refused");
        expect(
          yield* outcome(rpc["thread.setMode"]({ threadId: THREAD, mode: "acceptEdits" })),
        ).toBe("refused");
        expect(yield* outcome(rpc["workspace.list"](undefined, forged))).toBe("not refused");
        expect(
          yield* outcome(
            rpc["thread.send"]({
              threadId: THREAD,
              clientMessageId: "m-1",
              input: { text: "hi", author: "server" },
            }),
          ),
        ).toBe("refused");
        expect(
          yield* outcome(
            rpc["thread.send"]({ threadId: THREAD, clientMessageId: "m-2", input: { text: "hi" } }),
          ),
        ).toBe("not refused");
        expect(
          yield* outcome(
            rpc["thread.respond"]({
              threadId: THREAD,
              requestId: RequestId.make("r-1"),
              answer: { kind: "approval", decision: "allow", scope: "always" },
            }),
          ),
        ).toBe("refused");
        expect(
          yield* outcome(
            rpc["thread.respond"]({
              threadId: THREAD,
              requestId: RequestId.make("r-1"),
              answer: { kind: "approval", decision: "allow", scope: "once" },
            }),
          ),
        ).toBe("not refused");
      }),
    );

    it.effect("ends on revoke: its socket closes and its key no longer opens one", () =>
      Effect.gen(function* () {
        const { port, headers } = yield* companionBoot;
        const socket = yield* openSocket(port, headers, COMPANION_SOCKET_PATH);
        expect(socket.isOpen()).toBe(true);
        (yield* CompanionSignIn).revoke();
        yield* Effect.promise(() => socket.closed);
        expect(socket.isOpen()).toBe(false);
        expect(yield* upgradeStatus(port, headers, COMPANION_SOCKET_PATH, true)).toBe(401);
      }),
    );
  });
});
