// What the companion's sign-in sees of threads it doesn't reach, over a real server: the private
// screen a solo thread uses, and that thread in the app's events.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, layer } from "@effect/vitest";
import { type ComputerViewEvent, GramRpcs, ThreadId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ScreenDriverChoice } from "../computer/screens.ts";
import { ServerConfig } from "../config.ts";
import { gitPlatformTest } from "../git/platform.ts";
import { removeDir } from "../git/test-repo.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { RpcClient, RpcSerialization, Socket } from "../platform/unstable.ts";
import { asLocalAppAnswerForTests } from "../runtime/answer-reach.ts";
import { makeFakeAgentAdapter } from "../runtime/fake-agent.ts";
import { TurnHooks } from "../runtime/hooks.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { COMPANION_SOCKET_PATH, ORIGIN_KEY_FRAGMENT, ORIGIN_KEY_HEADER } from "./auth.ts";
import { CompanionSignIn } from "./companion-sign-in.ts";
import { ServerLayer } from "./server.ts";
import { raw, serverInfo } from "./server.testing.ts";

const dataDir = mkdtempSync(join(tmpdir(), "gram-companion-screen-"));

let captures = 0;
const fakeScreen = Layer.succeed(ScreenDriverChoice, {
  unavailable: () => undefined,
  start: () =>
    Promise.resolve({
      width: 640,
      height: 400,
      capture: () => Promise.resolve(Buffer.from(`frame-${++captures}`)),
      pointer: () => undefined,
      key: () => undefined,
      open: () => undefined,
      stop: () => Promise.resolve(),
      onEnded: () => undefined,
    }),
  reap: () => Promise.resolve(),
});

const TestServer = ServerLayer.pipe(
  Layer.provide(fakeScreen),
  Layer.provideMerge(makeFakeAgentAdapter({ reply: "echo" })),
  Layer.provide(TurnHooks.layerNoop),
  Layer.provide(gitPlatformTest()),
  Layer.provide(ServerConfig.layer({ ...TEST_CONFIG, dataDir })),
  Layer.orDie,
);

const WORKSPACE_THREAD = ThreadId.make("t-workspace");
const SOLO = ThreadId.make("t-solo");

const seedThreads = Effect.gen(function* () {
  const store = yield* ThreadStore;
  if ((yield* Effect.exit(store.getThread(WORKSPACE_THREAD)))._tag === "Success") return;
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
  yield* store.insertThread({
    ...base,
    id: WORKSPACE_THREAD,
    title: "orchestrator",
    workspaceId: WorkspaceId.make("w-companion"),
  });
  yield* store.insertThread({ ...base, id: SOLO, title: "solo" });
});

const companionClient = Effect.gen(function* () {
  const { port } = yield* serverInfo;
  const token = (yield* CompanionSignIn).mint();
  const boot = yield* raw(port, { path: `/?boot=${token}`, noKey: true });
  const location = boot.headers.location ?? "";
  const key = location.slice(location.indexOf(ORIGIN_KEY_FRAGMENT) + ORIGIN_KEY_FRAGMENT.length);
  const cookie = (boot.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
  const headers = { cookie, [ORIGIN_KEY_HEADER]: key };
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(Socket.layerWebSocket(`ws://127.0.0.1:${port}${COMPANION_SOCKET_PATH}`)),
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

/** Gives `threadId` the private screen as its agent would: the computer tool, its card allowed. */
const takeScreen = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const registry = yield* AppToolRegistry;
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const computer = registry.definitions.find((each) => each.descriptor.name === "computer");
    if (computer === undefined) return yield* Effect.die(new Error("no computer tool"));
    const using = yield* Effect.forkScoped(computer.handle(threadId, { action: "screenshot" }, {}));
    for (;;) {
      const card = (yield* store.listRequests(threadId))[0];
      if (card !== undefined) {
        yield* asLocalAppAnswerForTests(
          runtimes.respond(threadId, card.id, {
            kind: "approval",
            decision: "allow",
            scope: "once",
          }),
        );
        break;
      }
      yield* Effect.sleep("10 millis");
    }
    yield* Fiber.join(using);
  });

const until = (label: string, check: () => boolean) =>
  Effect.gen(function* () {
    for (let i = 0; i < 500; i++) {
      if (check()) return;
      yield* Effect.sleep("10 millis");
    }
    return yield* Effect.die(new Error(`timed out waiting for ${label}`));
  });

const ownerOf = (event: ComputerViewEvent) =>
  event.type === "screen" ? event.screen?.threadId : undefined;

describe("the companion's sign-in, beside threads it doesn't reach", () => {
  afterAll(() => removeDir(dataDir));

  layer(TestServer, { excludeTestServices: true })("over a real server", (it) => {
    it.effect("sees no frame, summary or owner of a solo thread's private screen", () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* seedThreads;
          yield* takeScreen(SOLO);
          const rpc = yield* companionClient;
          const seen: ComputerViewEvent[] = [];
          yield* Effect.forkScoped(
            Stream.runForEach(rpc["computerView.subscribe"]({ frames: true }), (event) =>
              Effect.sync(() => seen.push(event)),
            ),
          );
          const before = captures;
          yield* until("the solo screen's frames", () => captures >= before + 2);
          yield* until("the companion's first event", () => seen.length > 0);
          expect(seen.some((event) => event.type === "frame")).toBe(false);
          expect(seen.some((event) => ownerOf(event) === SOLO)).toBe(false);

          yield* takeScreen(WORKSPACE_THREAD);
          yield* until("a frame of the workspace thread's screen", () =>
            seen.some((event) => event.type === "frame"),
          );
          const shown = seen.findIndex((event) => ownerOf(event) === WORKSPACE_THREAD);
          const firstFrame = seen.findIndex((event) => event.type === "frame");
          expect(shown).toBeGreaterThanOrEqual(0);
          expect(firstFrame).toBeGreaterThan(shown);
        }),
      ),
    );

    it.effect("gets a snapshot of the app's threads without the solo one", () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* seedThreads;
          const rpc = yield* companionClient;
          const first = yield* rpc["events.subscribe"](undefined).pipe(
            Stream.filter((event) => event.type === "threads.snapshot"),
            Stream.take(1),
            Stream.runCollect,
          );
          const ids = first.flatMap((event) =>
            event.type === "threads.snapshot" ? event.threads.map((each) => each.thread.id) : [],
          );
          expect(ids).toContain(WORKSPACE_THREAD);
          expect(ids).not.toContain(SOLO);
        }),
      ),
    );
  });
});
