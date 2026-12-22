import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { RepoEvents } from "../git/publisher.ts";
import type { RepoWait } from "../git/repo-waits.ts";
import type { EmbedConfigShape } from "./config.ts";
import { Embedding } from "./embedding.ts";
import { RepoWaitsLive, WAKES_ARMED_AFTER } from "./repo-waits.ts";

const TOKEN = "scheduler-token-0123456789abcdef0123";

interface Told {
  readonly call: string;
  readonly auth: string | undefined;
  readonly waits: ReadonlyArray<RepoWait>;
}

/** A scheduler that records what it is told; `status` is what it answers. */
const scheduler = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{ server: Server; told: Array<Told>; url: string; answer: { status: number } }>(
        (resolve) => {
          const told: Array<Told> = [];
          const answer = { status: 200 };
          const server = createServer((req, res) => {
            let text = "";
            req.on("data", (chunk: Buffer) => (text += chunk.toString()));
            req.on("end", () => {
              told.push({
                call: `${req.method} ${req.url}`,
                auth: req.headers.authorization,
                waits: (JSON.parse(text) as { waits: ReadonlyArray<RepoWait> }).waits,
              });
              res.writeHead(answer.status).end();
            });
          });
          server.listen(0, "127.0.0.1", () =>
            resolve({
              server,
              told,
              answer,
              url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
            }),
          );
        },
      ),
  ),
  ({ server }) => Effect.promise(() => new Promise((resolve) => server.close(resolve))),
);

const wait = (number: number): RepoWait => ({ repo: "acme/web", number, kinds: ["pull_request"] });

/** Runs the layer over `waiting`, which a test changes as the agents would. */
const running = (
  config: Partial<EmbedConfigShape>,
  waiting: { now: ReadonlyArray<RepoWait> },
  on = true,
) =>
  Layer.build(
    RepoWaitsLive.pipe(
      Layer.provide(
        Layer.succeed(RepoEvents, {
          pushed: () => Effect.succeed(0),
          waits: Effect.sync(() => waiting.now),
        }),
      ),
      Layer.provide(Embedding.layerOf(config, Effect.succeed(on))),
    ),
  );

const toldAt = (told: ReadonlyArray<Told>, count: number) =>
  Effect.gen(function* () {
    const deadline = Date.now() + 12_000;
    while (told.length < count && Date.now() < deadline) yield* Effect.sleep(Duration.millis(20));
    expect(told.length).toBe(count);
  });

describe("RepoWaitsLive", () => {
  it.live(
    "tells the whole list at the start, even an empty one, and again only when it changed",
    () =>
      Effect.gen(function* () {
        const { told, url } = yield* scheduler;
        const waiting = { now: [] as ReadonlyArray<RepoWait> };
        yield* running({ scheduler: { url, token: TOKEN }, repoEvents: "pushed" }, waiting);
        yield* toldAt(told, 1);
        expect(told[0]).toEqual({
          call: "PUT /v1/repo-waits",
          auth: `Bearer ${TOKEN}`,
          waits: [],
        });
        waiting.now = [wait(1), wait(2)];
        yield* toldAt(told, 2);
        expect(told[1]?.waits).toEqual([wait(1), wait(2)]);
        yield* Effect.sleep("6 seconds");
        expect(told).toHaveLength(2);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "holds back while a scheduler keeps only timers, and does not call that a failure",
    () =>
      Effect.gen(function* () {
        const { told, url, answer } = yield* scheduler;
        answer.status = 404;
        const waiting = { now: [wait(1)] };
        yield* running({ scheduler: { url, token: TOKEN }, repoEvents: "pushed" }, waiting);
        yield* toldAt(told, 1);
        waiting.now = [wait(2)];
        yield* Effect.sleep("6 seconds");
        expect(told).toHaveLength(1);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "tells nobody without pushed events, or with the hosted features off",
    () =>
      Effect.gen(function* () {
        const { told, url } = yield* scheduler;
        const waiting = { now: [wait(1)] };
        yield* running({ scheduler: { url, token: TOKEN } }, waiting);
        yield* running({ scheduler: { url, token: TOKEN }, repoEvents: "pushed" }, waiting, false);
        yield* running({ repoEvents: "pushed" }, waiting);
        yield* Effect.sleep(Duration.sum(WAKES_ARMED_AFTER, Duration.seconds(1)));
        expect(told).toEqual([]);
      }).pipe(Effect.scoped),
    30_000,
  );
});
