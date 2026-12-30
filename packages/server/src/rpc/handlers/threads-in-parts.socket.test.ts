import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, layer } from "@effect/vitest";
import {
  GramRpcs,
  ThreadId,
  type ServerEvent,
  type ThreadsPart,
  type ThreadSummary,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { ServerConfig } from "../../config.ts";
import { THREADS_PART_CHARS } from "../../events/threads-in-parts.ts";
import { gitPlatformTest } from "../../git/platform.ts";
import { removeDir } from "../../git/test-repo.ts";
import { ServerLayer } from "../../http/server.ts";
import { bootCookie, keyed, serverInfo } from "../../http/server.testing.ts";
import { ThreadStore } from "../../persistence/thread-store.ts";
import { RpcClient, RpcSerialization, Socket } from "../../platform/unstable.ts";
import { FakeAgentAdapter } from "../../runtime/fake-agent.ts";
import { TurnHooks } from "../../runtime/hooks.ts";
import { TEST_CONFIG } from "../../runtime/test-harness.ts";

const folder = mkdtempSync(join(tmpdir(), "gram-threads-in-parts-"));
afterAll(() => removeDir(folder));

const TestServer = ServerLayer.pipe(
  Layer.provide(FakeAgentAdapter),
  Layer.provide(TurnHooks.layerNoop),
  Layer.provide(gitPlatformTest()),
  Layer.provide(ServerConfig.layer({ ...TEST_CONFIG, dataDir: join(folder, "data") })),
  Layer.orDie,
);

/** A window's client, and how long each frame its socket was given is. */
const window = Effect.gen(function* () {
  const { port } = yield* serverInfo;
  const cookie = yield* bootCookie;
  const frames: Array<number> = [];
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(Socket.layerWebSocket(`ws://127.0.0.1:${port}/ws`)),
      Layer.provide(
        Layer.succeed(Socket.WebSocketConstructor)((url) => {
          const socket = new (globalThis.WebSocket as unknown as new (
            url: string,
            init: { headers: Record<string, string> },
          ) => globalThis.WebSocket)(url, { headers: keyed({ cookie }) });
          socket.addEventListener("message", ({ data }) => frames.push(String(data).length));
          return socket;
        }),
      ),
      Layer.provide(RpcSerialization.layerJson),
    ),
  );
  return { frames, client: yield* RpcClient.make(GramRpcs).pipe(Effect.provideContext(protocol)) };
});

layer(TestServer, { excludeTestServices: true })("a long thread list over a socket", (it) => {
  it.effect("comes in small frames to a window that takes parts, and as ever to an older one", () =>
    Effect.gen(function* () {
      const { client, frames } = yield* window;
      const store = yield* ThreadStore;
      const profile = { charter: "Review the work. ".repeat(500), models: ["allowed"] };
      const ids: Array<ThreadId> = [];
      for (let n = 0; n < 60; n += 1) {
        const { id } = yield* client["thread.create"]({
          projectRoot: folder,
          checkout: { kind: "current" },
        });
        ids.push(id);
        yield* store.updateThread(id, (thread) => ({
          ...thread,
          profile,
          title: "t".repeat(60_000),
          worktreeHooks: [
            {
              checkout: folder,
              kind: "setup",
              generation: "g",
              result: { status: "passed", durationMs: 1, log: `${n} `.repeat(2_000) },
            },
          ],
        }));
      }
      frames.length = 0;
      const older = yield* client["events.subscribe"]().pipe(Stream.take(1), Stream.runCollect);
      expect(Math.max(...frames)).toBeGreaterThan(3_000_000);
      frames.length = 0;
      const threads: Array<ThreadSummary> = [];
      const held: Record<string, string> = {};
      yield* client["events.subscribeInParts"](undefined).pipe(
        Stream.takeUntil((event) => event.type === "threads.snapshot"),
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if ("threads" in event) threads.push(...event.threads);
            if (event.type === "threads.part")
              event.threads.forEach(({ thread }, at) => (held[thread.id] = event.marks![at]!));
          }),
        ),
      );
      expect(frames.length).toBeGreaterThan(5);
      expect(Math.max(...frames)).toBeLessThan(THREADS_PART_CHARS + 50_000);
      const [list] = older;
      const whole = list?.type === "threads.snapshot" ? list.threads : [];
      expect(threads.map(({ thread }) => thread.id)).toEqual(whole.map(({ thread }) => thread.id));
      expect(threads.every(({ light }) => light === true)).toBe(true);
      expect(whole.some((each) => "light" in each)).toBe(false);
      expect(threads.every(({ thread }) => thread.profile?.charter === "")).toBe(true);
      expect(whole.every(({ thread }) => thread.profile?.charter === profile.charter)).toBe(true);
      const [id] = ids;
      const fetched = yield* client["thread.whole"]({ threadId: id! });
      expect(fetched).toEqual(whole.find(({ thread }) => thread.id === id)?.thread);
      expect(yield* client["thread.summary"]({ threadId: id! })).toEqual(
        whole.find(({ thread }) => thread.id === id),
      );
      const missing = yield* Effect.flip(
        client["thread.summary"]({ threadId: ThreadId.make("t-none") }),
      );
      expect(missing).toMatchObject({ _tag: "ThreadNotFound" });

      frames.length = 0;
      const resumed: Array<ServerEvent | ThreadsPart> = [];
      yield* client["events.subscribeInParts"]({ held }).pipe(
        Stream.takeUntil((event) => event.type === "threads.snapshot"),
        Stream.runForEach((event) => Effect.sync(() => resumed.push(event))),
      );
      const again = resumed.flatMap((event) => ("threads" in event ? event.threads : []));
      expect(again).toHaveLength(threads.length - Object.keys(held).length);
      expect(frames.reduce((sum, size) => sum + size, 0)).toBeLessThan(THREADS_PART_CHARS + 50_000);

      const listed = threads.find(({ thread }) => thread.id === id)!.thread;
      yield* client["thread.rename"]({ threadId: listed.id, title: "Updated" });
      const updated = yield* client["thread.whole"]({ threadId: listed.id });
      expect(updated.title).toBe("Updated");
      expect(updated.profile).toEqual(profile);
    }),
  );
});
