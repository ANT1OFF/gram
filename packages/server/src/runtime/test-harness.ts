import type {
  GramUIMessageChunk,
  RequestAnswer,
  RequestId,
  ThreadId,
  TurnId,
  UserInput,
} from "@gram/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { SharedProxyTokens } from "../connectors/shared-proxy-tokens.ts";
import { ServerWork } from "../host/ownership.ts";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ServerConfig, type ServerConfigShape } from "../config.ts";
import { UsageLimitReadings } from "../usage/limit-readings.ts";
import { EventHub } from "../events/event-hub.ts";
import { folderExists } from "../fs/folders.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import type { SqlClient } from "../platform/unstable.ts";
import { AgentHosts } from "./agent-hosts.ts";
import { WorkerHosts } from "../host/worker-host.ts";
import { FakeAgentAdapter, FakeAgentControl } from "./fake-agent.ts";
import { CheckoutService, TurnHooks } from "./hooks.ts";
import {
  ThreadRuntimes,
  type ThreadRuntimesShape,
  type ObservedTurnEnd,
  type RuntimeObserver,
  type SystemDelivery,
} from "./thread-runtimes.ts";

export const TEST_CONFIG: ServerConfigShape = {
  dataDir: "/nonexistent/gram-test",
  databaseFile: ":memory:",
  port: 0,
  webRoot: undefined,
  extraOrigins: [],
  idleEvictAfter: Duration.minutes(15),
  interruptWatchdog: Duration.seconds(5),
};

/** The core services over an in-memory database and the fake agent, with no-op hooks. */
export const makeRuntimeTestLayer = (
  hooks: Layer.Layer<TurnHooks> = TurnHooks.layerNoop,
  checkouts: Layer.Layer<CheckoutService> = CheckoutService.layerNoGit,
  config: ServerConfigShape = TEST_CONFIG,
  agents: Layer.Layer<AgentHosts | FakeAgentControl> = FakeAgentAdapter,
  store: Layer.Layer<ThreadStore | SqlClient.SqlClient, unknown> = ThreadStore.layerSqlite(
    ":memory:",
  ),
  workerHosts: Layer.Layer<
    WorkerHosts,
    never,
    AgentHosts | CheckoutService | ThreadStore
  > = WorkerHosts.layerLocalForTests,
) =>
  AppToolRegistry.layer.pipe(
    Layer.provideMerge(ThreadRuntimes.layer.pipe(Layer.provideMerge(workerHosts))),
    Layer.provideMerge(UsageLimitReadings.layer),
    Layer.provideMerge(EventHub.layer),
    Layer.provideMerge(store),
    Layer.provideMerge(agents),
    Layer.provideMerge(hooks),
    Layer.provideMerge(checkouts),
    Layer.provideMerge(ServerConfig.layer(config)),
    Layer.provideMerge(Layer.succeed(ServerWork)(true)),
    Layer.orDie,
  );

export const RuntimeTestLayer = makeRuntimeTestLayer();

export const runtimeTestDir = (prefix: string) =>
  Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), prefix))),
    (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
  );

/**
 * For suites that repeatedly open a fresh store, migrate once and retain only the
 * closed, empty database image. Every test still opens its own store and runs the
 * normal startup checks. Keep large streaming fixtures on the in-memory layer.
 */
export const makeClonedRuntimeTestLayer = () => {
  let image: Uint8Array | undefined;
  const store = Layer.unwrap(
    Effect.gen(function* () {
      const file = join(yield* runtimeTestDir("gram-thread-"), "thread.sqlite");
      if (image === undefined) {
        yield* Layer.build(ThreadStore.layerSqlite(file)).pipe(Effect.scoped);
        image = readFileSync(file);
      } else {
        writeFileSync(file, image);
      }
      return ThreadStore.layerSqlite(file);
    }),
  );
  return makeRuntimeTestLayer(undefined, undefined, undefined, undefined, store);
};

/**
 * `RuntimeTestLayer` with an HTTP server on loopback and Gram's shared MCP proxy tokens, so a
 * session given a server through the proxy is issued a token as in the app.
 */
export const ProxiedRuntimeTestLayer = AppToolRegistry.layer.pipe(
  Layer.provideMerge(ThreadRuntimes.layer.pipe(Layer.provideMerge(WorkerHosts.layerLocalForTests))),
  Layer.provideMerge(SharedProxyTokens.layer),
  Layer.provideMerge(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 })),
  Layer.provideMerge(UsageLimitReadings.layer),
  Layer.provideMerge(EventHub.layer),
  Layer.provideMerge(ThreadStore.layerSqlite(":memory:")),
  Layer.provideMerge(FakeAgentAdapter),
  Layer.provideMerge(TurnHooks.layerNoop),
  Layer.provideMerge(CheckoutService.layerNoGit),
  Layer.provideMerge(ServerConfig.layer(TEST_CONFIG)),
  Layer.provideMerge(Layer.succeed(ServerWork)(true)),
  Layer.orDie,
);

/** `CheckoutService.layerNoGit`, but a folder deleted from disk reads as gone. */
export const CheckoutsOnDisk: Layer.Layer<CheckoutService> = Layer.effect(
  CheckoutService,
  Effect.gen(function* () {
    const base = yield* CheckoutService;
    return CheckoutService.of({ ...base, present: folderExists });
  }),
).pipe(Layer.provide(CheckoutService.layerNoGit));

/** Polls `check` across scheduler yields; fibers make progress without advancing the clock. */
export const waitFor = <A, E, R>(
  label: string,
  check: Effect.Effect<A | undefined | false, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    for (let i = 0; i < 2000; i++) {
      const value = yield* check;
      if (value !== undefined && value !== false) return value;
      yield* Effect.yieldNow;
    }
    return yield* Effect.die(new Error(`timed out waiting for ${label}`));
  });

/** Answers the card under `requestId` as it is shown now, naming its key when it has one. */
export const respondAsShown = (
  runtimes: Pick<ThreadRuntimesShape, "respond">,
  threadId: ThreadId,
  requestId: RequestId,
  answer: RequestAnswer,
) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const requests = yield* store.listRequests(threadId).pipe(Effect.orElseSucceed(() => []));
    const shown = requests.find((request) => request.id === requestId)?.shown;
    return yield* runtimes.respond(threadId, requestId, answer, shown);
  });

/**
 * The fake agent, except that `send` dies with `defect` for an input whose text contains `marker`:
 * an adapter whose transport broke under it, which the fake has no switch for.
 */
export const fakeAgentWithFailingSend = (
  marker: string,
  defect: () => unknown = () => new Error("the transport is gone"),
): Layer.Layer<AgentHosts | FakeAgentControl> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const hosts = yield* AgentHosts;
      const control = yield* FakeAgentControl;
      return Context.make(
        AgentHosts,
        AgentHosts.of({
          get: (kind) =>
            hosts.get(kind).pipe(
              Effect.map((host) => ({
                ...host,
                open: (options) =>
                  host.open(options).pipe(
                    Effect.map((session) => ({
                      ...session,
                      send: (input, sendOptions) =>
                        input.text.includes(marker)
                          ? Effect.die(defect())
                          : session.send(input, sendOptions),
                    })),
                  ),
              })),
            ),
        }),
      ).pipe(Context.add(FakeAgentControl, control));
    }),
  ).pipe(Layer.provide(FakeAgentAdapter));

/** A system delivery that writes down what it was asked and told, in order. */
export const recordingDelivery = (
  build: UserInput | ((turnId: TurnId) => UserInput | undefined),
): {
  readonly delivery: SystemDelivery;
  /** `build`, `accepted` or `failed:<reason>`, in the order they were called. */
  readonly calls: Array<string>;
  /** The turn ids `build`, then `accepted` or `failed`, were given. */
  readonly turnIds: Array<TurnId | undefined>;
} => {
  const calls: Array<string> = [];
  const turnIds: Array<TurnId | undefined> = [];
  const note = (call: string, turnId: TurnId | undefined) =>
    Effect.sync(() => {
      calls.push(call);
      turnIds.push(turnId);
    });
  return {
    calls,
    turnIds,
    delivery: {
      build: (turnId) =>
        note("build", turnId).pipe(
          Effect.map(() => (typeof build === "function" ? build(turnId) : build)),
        ),
      accepted: (turnId) => note("accepted", turnId),
      failed: (turnId, reason) => note(`failed:${reason}`, turnId),
    },
  };
};

/** One line per observer callback, e.g. `start`, `end:completed:adapter:empty`, `retrying:true`. */
export const recordingObserver = (): {
  readonly observer: RuntimeObserver;
  readonly seen: Array<string>;
  readonly ends: Array<ObservedTurnEnd>;
} => {
  const seen: Array<string> = [];
  const ends: Array<ObservedTurnEnd> = [];
  return {
    seen,
    ends,
    observer: {
      onTurnStart: () => Effect.sync(() => void seen.push("start")),
      onTurnEnd: (_thread, end) =>
        Effect.sync(() => {
          ends.push(end);
          seen.push(
            `end:${end.reason}:${end.synthesized ? "synthesized" : "adapter"}:${
              end.queueEmpty ? "empty" : "more"
            }`,
          );
        }),
      onRetrying: (_threadId, retrying) =>
        Effect.sync(() => void seen.push(`retrying:${retrying}`)),
      onUserInput: (_thread, input) => Effect.sync(() => void seen.push(`input:${input.text}`)),
    },
  };
};

/** The first chunk of an assistant reply, which is all a turn needs to show the agent has its input. */
export const replyStart = (messageId: string): GramUIMessageChunk => ({
  type: "start",
  messageId,
});
