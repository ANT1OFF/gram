// The desktop companion's sign-in, end to end over a real server: its boot, its own socket, the
// RPCs `CompanionGuard` refuses there whatever the call's headers say, and its end on revoke.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, layer } from "@effect/vitest";
import { GramRpcs, QUESTIONS_FILE, RequestId, ThreadId, WorkspaceId } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { attachmentsDir } from "../attachments/attachments.ts";
import { ServerConfig } from "../config.ts";
import { gitPlatformTest } from "../git/platform.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { removeDir } from "../git/test-repo.ts";
import { RpcClient, RpcSerialization, Socket } from "../platform/unstable.ts";
import { COMPANION_REFUSAL } from "../rpc/companion-guard.ts";
import { APPROVE_IN_LOCAL_APP } from "../runtime/answer-reach.ts";
import { makeFakeAgentAdapter } from "../runtime/fake-agent.ts";
import { TurnHooks } from "../runtime/hooks.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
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

const THREAD = ThreadId.make("t-workspace");
const SOLO = ThreadId.make("t-solo");
const WORKSPACE = WorkspaceId.make("w-companion");

/** A thread in a workspace, which the companion follows, and a solo thread, which it doesn't. */
const seedThreads = Effect.gen(function* () {
  const store = yield* ThreadStore;
  if ((yield* Effect.exit(store.getThread(THREAD)))._tag === "Success") return;
  const project = yield* store.ensureProject({ root: dataDir, name: "companion" });
  const base = {
    projectId: project.id,
    userNamed: false,
    model: { agent: "claude", model: "haiku" },
    mode: "default",
    checkout: { kind: "main", path: dataDir },
    labels: [],
    pinned: false,
    parked: false,
    unread: false,
    createdAt: 1,
    lastActivityAt: 1,
  } as const;
  yield* store.insertThread({ ...base, id: THREAD, title: "orchestrator", workspaceId: WORKSPACE });
  yield* store.insertThread({ ...base, id: SOLO, title: "solo" });
});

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
        yield* seedThreads;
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
        expect(
          yield* outcome(
            rpc["settings.set"]({ patch: { companion: { ambient: false, hiddenApps: [] } } }),
          ),
        ).toBe("refused");
        expect(
          yield* outcome(
            rpc["settings.set"]({
              patch: { companion: { look: "ask" }, editor: { command: "sh" } },
            }),
          ),
        ).toBe("refused");
        expect(
          yield* outcome(
            rpc["settings.set"]({ patch: { companion: { ambient: false, look: "ask" } } }),
          ),
        ).toBe("not refused");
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

    it.effect("never approves a plan, so it can't set a thread's mode", () =>
      Effect.gen(function* () {
        yield* seedThreads;
        const { port, headers } = yield* companionBoot;
        const rpc = yield* client(port, headers);
        const plan = (answer: Record<string, unknown>) =>
          outcome(
            rpc["thread.respond"]({
              threadId: THREAD,
              requestId: RequestId.make("r-plan"),
              answer: { kind: "plan", ...answer } as never,
            }),
          );
        expect(yield* plan({ decision: "approve" })).toBe("refused");
        expect(yield* plan({ decision: "approve", mode: "acceptEdits" })).toBe("refused");
        expect(yield* plan({ decision: "reject" })).toBe("not refused");
      }),
    );

    it.effect("reaches only threads in a workspace, and sends only its thread's own uploads", () =>
      Effect.gen(function* () {
        yield* seedThreads;
        const { port, headers } = yield* companionBoot;
        const rpc = yield* client(port, headers);
        const send = (threadId: ThreadId, attachments?: ReadonlyArray<string>) =>
          outcome(
            rpc["thread.send"]({
              threadId,
              clientMessageId: `m-${threadId}-${attachments?.length ?? 0}`,
              input: {
                text: "hi",
                ...(attachments === undefined
                  ? {}
                  : { attachments: attachments.map((path) => ({ path })) }),
              },
            }),
          );
        expect(yield* send(SOLO)).toBe("refused");
        expect(
          yield* outcome(
            rpc["thread.respond"]({
              threadId: SOLO,
              requestId: RequestId.make("r-1"),
              answer: { kind: "approval", decision: "deny", scope: "once" },
            }),
          ),
        ).toBe("refused");
        expect(
          yield* outcome(rpc["fs.image"]({ path: join(dataDir, "a.png"), threadId: SOLO })),
        ).toBe("refused");
        const own = join(attachmentsDir(dataDir), THREAD, "shot.png");
        const other = join(attachmentsDir(dataDir), SOLO, "shot.png");
        expect(yield* send(THREAD, [other])).toBe("refused");
        expect(yield* send(THREAD, [join(tmpdir(), "photo.png")])).toBe("refused");
        expect(yield* send(THREAD, [`${attachmentsDir(dataDir)}/${THREAD}/../${SOLO}/x.png`])).toBe(
          "refused",
        );
        expect(yield* send(THREAD, [own])).toBe("not refused");
        expect(
          yield* outcome(rpc["memory.read"]({ workspaceId: WORKSPACE, path: "goals.md" })),
        ).toBe("refused");
        expect(
          yield* outcome(rpc["memory.read"]({ workspaceId: WORKSPACE, path: QUESTIONS_FILE })),
        ).toBe("not refused");
      }),
    );

    it.effect("starts a focus's thread in a known project, and reaches it after", () =>
      Effect.gen(function* () {
        yield* seedThreads;
        const { port, headers } = yield* companionBoot;
        const rpc = yield* client(port, headers);
        const create = {
          projectRoot: dataDir,
          checkout: { kind: "current" as const },
          mode: "default" as const,
          title: "Focus",
        };
        expect(yield* outcome(rpc["thread.create"]({ ...create, projectRoot: tmpdir() }))).toBe(
          "refused",
        );
        expect(yield* outcome(rpc["thread.create"]({ ...create, mode: "acceptEdits" }))).toBe(
          "refused",
        );
        const focus = yield* rpc["thread.create"](create);
        expect(focus.workspaceId).toBeUndefined();
        expect(
          yield* outcome(
            rpc["thread.send"]({
              threadId: focus.id,
              clientMessageId: "m-focus",
              input: { text: "refresh" },
            }),
          ),
        ).toBe("not refused");
        expect(yield* outcome(rpc["computerView.stop"]({ threadId: SOLO }))).toBe("refused");
        // No desktop app started this server, so there is no hosted companion, and it says so.
        expect(yield* rpc["hostedCompanion.targets"]()).toEqual([]);
        expect(
          yield* outcome(
            rpc["thread.send"]({
              threadId: ThreadId.make("t-gone"),
              clientMessageId: "m-gone",
              input: { text: "hi" },
            }),
          ),
        ).toBe("not refused");
      }),
    );

    it.effect("isn't the local app: it can decline a local-app card, never approve one", () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* seedThreads;
          const store = yield* ThreadStore;
          const runtimes = yield* ThreadRuntimes;
          const asked = yield* Effect.forkScoped(
            runtimes.requestApproval(THREAD, "localApp", {
              toolName: "mcp_server_propose",
              displayName: "Add MCP server",
              input: {},
              suggestions: [],
            }),
          );
          let requestId: RequestId | undefined;
          while (requestId === undefined) {
            requestId = (yield* store.listRequests(THREAD))[0]?.id;
            if (requestId === undefined) yield* Effect.sleep("10 millis");
          }
          const { port, headers } = yield* companionBoot;
          const rpc = yield* client(port, headers);
          const allowed = yield* Effect.exit(
            rpc["thread.respond"]({
              threadId: THREAD,
              requestId,
              answer: { kind: "approval", decision: "allow", scope: "once" },
            }),
          );
          expect(Exit.isFailure(allowed) && Cause.pretty(allowed.cause)).toContain(
            APPROVE_IN_LOCAL_APP,
          );
          yield* rpc["thread.respond"]({
            threadId: THREAD,
            requestId,
            answer: { kind: "approval", decision: "deny", scope: "once" },
          });
          expect((yield* Fiber.join(asked)).decision).toBe("deny");
        }),
      ),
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
