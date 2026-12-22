import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, layer } from "@effect/vitest";
import { GramRpcs } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { ServerConfig } from "../../config.ts";
import { gitPlatformTest } from "../../git/platform.ts";
import { removeDir } from "../../git/test-repo.ts";
import { ServerLayer } from "../../http/server.ts";
import { bootCookie, keyed, serverInfo } from "../../http/server.testing.ts";
import { sqliteProbe } from "../../perf/sqlite-probe.ts";
import { RpcClient, RpcSerialization, Socket } from "../../platform/unstable.ts";
import { FakeAgentAdapter } from "../../runtime/fake-agent.ts";
import { TurnHooks } from "../../runtime/hooks.ts";
import { TEST_CONFIG } from "../../runtime/test-harness.ts";

const folder = mkdtempSync(join(tmpdir(), "gram-shared-snapshot-"));
afterAll(() => removeDir(folder));

const TestServer = ServerLayer.pipe(
  Layer.provide(FakeAgentAdapter),
  Layer.provide(TurnHooks.layerNoop),
  Layer.provide(gitPlatformTest()),
  Layer.provide(ServerConfig.layer({ ...TEST_CONFIG, dataDir: join(folder, "data") })),
  Layer.orDie,
);

const makeClient = Effect.gen(function* () {
  const { port } = yield* serverInfo;
  const cookie = yield* bootCookie;
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(Socket.layerWebSocket(`ws://127.0.0.1:${port}/ws`)),
      Layer.provide(
        Layer.succeed(Socket.WebSocketConstructor)(
          (url) =>
            new (globalThis.WebSocket as unknown as new (
              url: string,
              init: { headers: Record<string, string> },
            ) => globalThis.WebSocket)(url, { headers: keyed({ cookie }) }),
        ),
      ),
      Layer.provide(RpcSerialization.layerJson),
    ),
  );
  return yield* RpcClient.make(GramRpcs).pipe(Effect.provideContext(protocol));
});

const WINDOWS = 12;
const THREADS = 40;

layer(TestServer, { excludeTestServices: true })("windows that open together", (it) => {
  it.effect("share one reading of every thread instead of each making its own", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      yield* Effect.forEach(Array.from({ length: THREADS }), () =>
        client["thread.create"]({ projectRoot: folder, checkout: { kind: "current" } }),
      );
      const probe = yield* Effect.acquireRelease(Effect.sync(sqliteProbe), (p) =>
        Effect.sync(p.restore),
      );
      probe.start();
      const heads = yield* Effect.forEach(
        Array.from({ length: WINDOWS }),
        () => client["events.subscribe"]().pipe(Stream.take(1), Stream.runCollect),
        { concurrency: "unbounded" },
      );
      const reads = probe.stop().calls.filter((call) => call.sql.includes("FROM pending_requests"));

      for (const [head] of heads)
        expect(head?.type === "threads.snapshot" && head.threads.length).toBe(THREADS);
      // One reading for the first window and one for those that asked while it ran; room for some
      // that connect later still.
      expect(reads.length).toBeLessThanOrEqual(4 * THREADS);
    }),
  );
});
