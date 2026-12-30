import { mkdtempSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it as test, layer } from "@effect/vitest";
import { GramRpcs, type SendResult, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { ServerConfig } from "../../config.ts";
import { gitPlatformTest } from "../../git/platform.ts";
import { removeDir } from "../../git/test-repo.ts";
import { LaunchToken, serverPort, ServerLayer } from "../../http/server.ts";
import { HttpServer, RpcClient, RpcSerialization, Socket } from "../../platform/unstable.ts";
import { FakeAgentAdapter, FakeAgentControl } from "../../runtime/fake-agent.ts";
import { TurnHooks } from "../../runtime/hooks.ts";
import { RuntimeTestLayer, TEST_CONFIG, waitFor } from "../../runtime/test-harness.ts";
import { ThreadStore } from "../../persistence/thread-store.ts";
import { ThreadRuntimes } from "../../runtime/thread-runtimes.ts";
import { ORIGIN_KEY_HEADER } from "../../http/auth.ts";
import { messageHandlers } from "./messages.ts";

const TestServer = ServerLayer.pipe(
  Layer.provideMerge(FakeAgentAdapter),
  Layer.provide(TurnHooks.layerNoop),
  Layer.provide(gitPlatformTest()),
  Layer.provide(ServerConfig.layer(TEST_CONFIG)),
  Layer.orDie,
);

/** Performs the boot navigation and returns the session cookie. */
const bootCookie = Effect.gen(function* () {
  const server = yield* HttpServer.HttpServer;
  const { token, originKey } = yield* LaunchToken;
  const port = serverPort(server);
  const setCookie = yield* Effect.promise(
    () =>
      new Promise<string>((resolve, reject) => {
        const req = httpRequest(
          { host: "127.0.0.1", port, path: `/?boot=${token}`, agent: false },
          (res) => {
            res.resume();
            resolve(res.headers["set-cookie"]?.[0] ?? "");
          },
        );
        req.on("error", reject);
        req.end();
      }),
  );
  return { port, cookie: setCookie.split(";")[0] ?? "", originKey };
});

const makeClient = (dropTag?: string) =>
  Effect.gen(function* () {
    const { port, cookie, originKey } = yield* bootCookie;
    const protocol = yield* Layer.build(
      RpcClient.layerProtocolSocket().pipe(
        Layer.provide(Socket.layerWebSocket(`ws://127.0.0.1:${port}/ws`)),
        Layer.provide(
          Layer.succeed(Socket.WebSocketConstructor)((url) => {
            const ws = new (globalThis.WebSocket as unknown as new (
              url: string,
              init: { headers: Record<string, string> },
            ) => globalThis.WebSocket)(url, {
              headers: { cookie, [ORIGIN_KEY_HEADER]: originKey },
            });
            let dropId: string | undefined;
            const send = ws.send.bind(ws);
            ws.send = (data) => {
              if (typeof data === "string") {
                const frame = JSON.parse(data);
                if (frame._tag === "Request" && frame.tag === dropTag) dropId = String(frame.id);
              }
              send(data);
            };
            // Registered before Effect's listener: the server has completed the handler, but
            // the client never sees its acknowledgement. No sleeps decide this race.
            ws.addEventListener("message", (event) => {
              const frames = JSON.parse(String(event.data));
              if (
                (Array.isArray(frames) ? frames : [frames]).some(
                  (frame: { _tag: string; requestId?: string }) =>
                    frame._tag === "Exit" && String(frame.requestId) === dropId,
                )
              ) {
                dropId = undefined;
                event.stopImmediatePropagation();
                ws.close();
              }
            });
            return ws;
          }),
        ),
        Layer.provide(RpcSerialization.layerJson),
      ),
    );
    return yield* RpcClient.make(GramRpcs).pipe(Effect.provideContext(protocol));
  });

test.effect("a late steer wakes a cold thread and another waits behind its launch", () =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const fake = yield* FakeAgentControl;
    const store = yield* ThreadStore;
    const thread = yield* runtimes.create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
      deferOpen: true,
    });
    const steer = (text: string) =>
      messageHandlers(runtimes, store, undefined)["thread.steer"]({
        threadId: thread.id,
        input: { text },
        clientMessageId: text,
      });
    yield* fake.setOpenDelay("1 second");
    yield* steer("first");
    expect(yield* runtimes.status(thread.id)).toBe("starting");
    yield* steer("second");
    expect((yield* runtimes.snapshot)[0]?.queue.map((q) => q.input.text)).toEqual(["second"]);
    yield* TestClock.adjust("1 second");
    const session = yield* waitFor(
      "the first send",
      fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
    );
    yield* session.completeTurn();
    yield* waitFor(
      "the second send",
      Effect.sync(() => session.sent.length === 2),
    );
    expect(session.sent.map((input) => input.text)).toEqual(["first", "second"]);
    expect(session.steered).toEqual([]);
  }).pipe(Effect.provide(RuntimeTestLayer)),
);

describe("message retry after a lost acknowledgement", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) removeDir(dir);
  });
  layer(TestServer, { excludeTestServices: true })("over a real socket", (it) => {
    for (const mode of ["send", "queue", "steer", "lateSteer", "queueSteer"] as const) {
      it.effect(`does not dispatch ${mode} twice`, () =>
        Effect.gen(function* () {
          const folder = mkdtempSync(join(tmpdir(), "gram-message-retry-"));
          dirs.push(folder);
          const tag =
            mode === "queueSteer"
              ? "thread.queue.steer"
              : mode === "steer" || mode === "lateSteer"
                ? "thread.steer"
                : "thread.send";
          const client = yield* makeClient(tag);
          const runtimes = yield* ThreadRuntimes;
          const control = yield* FakeAgentControl;
          const store = yield* ThreadStore;
          const thread = yield* runtimes.create({
            projectRoot: folder,
            checkout: { kind: "main", path: folder },
          });
          yield* waitFor(
            "the session",
            runtimes.session(thread.id).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            ),
          );
          if (mode !== "send") yield* runtimes.send(thread.id, { text: "hold the turn" });
          const session = control.sessions.at(-1)!;
          if (mode === "lateSteer") {
            yield* session.completeTurn();
            yield* waitFor(
              "idle before steering",
              runtimes.status(thread.id).pipe(Effect.map((status) => status === "idle")),
            );
          }
          const input = { text: "exactly once" };
          const clientMessageId = `lost-${mode}`;
          if (mode === "queueSteer") yield* runtimes.send(thread.id, input);
          const queued = yield* store.listQueue(thread.id);
          const dispatch = (rpc: typeof client): Effect.Effect<SendResult | void, unknown> =>
            mode === "queueSteer"
              ? rpc["thread.queue.steer"]({
                  threadId: thread.id,
                  itemId: queued[0]!.id,
                  clientMessageId,
                })
              : mode === "steer" || mode === "lateSteer"
                ? rpc["thread.steer"]({ threadId: thread.id, input, clientMessageId })
                : rpc["thread.send"]({ threadId: thread.id, input, clientMessageId });
          const lost = yield* dispatch(client).pipe(Effect.exit);
          expect(lost._tag).toBe("Failure");
          if (mode === "send" || mode === "lateSteer") {
            yield* session.completeTurn();
            yield* waitFor(
              "idle before retry",
              runtimes.status(thread.id).pipe(Effect.map((status) => status === "idle")),
            );
          }
          const retry = yield* makeClient();
          // What the page asks before it sends anything again.
          const standing = (id: string) =>
            retry["thread.messageStatus"]({ threadId: thread.id, clientMessageId: id });
          expect(yield* standing(clientMessageId)).toEqual({ state: "taken" });
          expect(yield* standing("never-sent")).toEqual({ state: "none" });
          const elsewhere = yield* retry["thread.messageStatus"]({
            threadId: ThreadId.make("no-such-thread"),
            clientMessageId,
          }).pipe(Effect.flip);
          expect(elsewhere).toMatchObject({ _tag: "ThreadNotFound" });
          const result = yield* dispatch(retry);
          if (mode === "send" || mode === "queue")
            expect(result).toMatchObject({ queued: mode === "queue" });
          if (mode === "queue") {
            expect((yield* store.listQueue(thread.id)).map((item) => item.input.text)).toEqual([
              "exactly once",
            ]);
          } else {
            expect(
              (mode === "steer" || mode === "queueSteer" ? session.steered : session.sent).filter(
                (sent) => sent.text === "exactly once",
              ),
            ).toHaveLength(1);
            expect(yield* store.listQueue(thread.id)).toHaveLength(0);
          }
          if (mode === "lateSteer") expect(session.steered).toEqual([]);
          if (mode === "queueSteer") return;
          // The one copy carries the id it was sent under, which the agent never reads.
          const ids =
            mode === "queue"
              ? (yield* store.listQueue(thread.id)).map(({ input: kept }) => kept.clientMessageId)
              : (yield* store.listMessages(thread.id)).flatMap(
                  ({ metadata }) => metadata?.clientMessageId ?? [],
                );
          expect(ids).toEqual([clientMessageId]);
          expect(JSON.stringify([session.sent, session.steered])).not.toContain(clientMessageId);
          if (mode !== "queue") return;
          const [item] = yield* store.listQueue(thread.id);
          yield* retry["thread.queue.edit"]({
            threadId: thread.id,
            itemId: item!.id,
            input: { text: "edited", clientMessageId: "another" },
          });
          expect((yield* store.listQueue(thread.id))[0]!.input).toMatchObject({
            text: "edited",
            clientMessageId,
          });
        }).pipe(Effect.scoped),
      );
    }
  });
});
