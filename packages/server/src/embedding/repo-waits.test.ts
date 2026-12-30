import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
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
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    const sleeps = yield* Queue.unbounded<Duration.Duration>();
    let reads = 0;
    yield* Layer.build(
      RepoWaitsLive.pipe(
        Layer.provide(
          Layer.succeed(RepoEvents, {
            pushed: () => Effect.succeed(0),
            waits: Effect.sync(() => {
              reads++;
              return waiting.now;
            }),
          }),
        ),
        Layer.provide(Embedding.layerOf(config, Effect.succeed(on))),
      ),
    ).pipe(
      Effect.provideService(Clock.Clock, {
        ...clock,
        sleep: (duration) =>
          Queue.offer(sleeps, duration).pipe(Effect.andThen(clock.sleep(duration))),
      }),
    );
    // The real loopback response must reach the client before we advance its next timer.
    const sleepingFor = (duration: Duration.Duration) =>
      Effect.gen(function* () {
        expect(
          yield* Queue.take(sleeps).pipe(Effect.timeout("12 seconds"), TestClock.withLive),
        ).toEqual(duration);
      });
    return { sleepingFor, reads: () => reads };
  });

describe("RepoWaitsLive", () => {
  it.effect(
    "tells the whole list at the start, even an empty one, and again only when it changed",
    () =>
      Effect.gen(function* () {
        const { told, url } = yield* scheduler;
        const waiting = { now: [] as ReadonlyArray<RepoWait> };
        const { sleepingFor } = yield* running(
          { scheduler: { url, token: TOKEN }, repoEvents: "pushed" },
          waiting,
        );
        yield* sleepingFor(Duration.seconds(5));
        yield* TestClock.adjust(WAKES_ARMED_AFTER);
        yield* sleepingFor(Duration.seconds(5));
        expect(told).toHaveLength(1);
        expect(told[0]).toEqual({
          call: "PUT /v1/repo-waits",
          auth: `Bearer ${TOKEN}`,
          waits: [],
        });
        waiting.now = [wait(1), wait(2)];
        yield* TestClock.adjust(Duration.seconds(5));
        yield* sleepingFor(Duration.seconds(5));
        expect(told).toHaveLength(2);
        expect(told[1]?.waits).toEqual([wait(1), wait(2)]);
        yield* TestClock.adjust("6 seconds");
        yield* sleepingFor(Duration.seconds(5));
        expect(told).toHaveLength(2);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.effect(
    "holds back while a scheduler keeps only timers, and does not call that a failure",
    () =>
      Effect.gen(function* () {
        const { told, url, answer } = yield* scheduler;
        answer.status = 404;
        const waiting = { now: [wait(1)] };
        const { sleepingFor } = yield* running(
          { scheduler: { url, token: TOKEN }, repoEvents: "pushed" },
          waiting,
        );
        yield* sleepingFor(Duration.seconds(5));
        yield* TestClock.adjust(WAKES_ARMED_AFTER);
        yield* sleepingFor(Duration.minutes(10));
        expect(told).toHaveLength(1);
        waiting.now = [wait(2)];
        yield* TestClock.adjust("6 seconds");
        expect(told).toHaveLength(1);
        yield* TestClock.adjust(Duration.subtract(Duration.minutes(10), Duration.seconds(6)));
        yield* sleepingFor(Duration.minutes(10));
        expect(told).toHaveLength(2);
        expect(told[1]?.waits).toEqual([wait(2)]);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.effect(
    "tells nobody without pushed events, or with the hosted features off",
    () =>
      Effect.gen(function* () {
        const { told, url } = yield* scheduler;
        const waiting = { now: [wait(1)] };
        const noEvents = yield* running({ scheduler: { url, token: TOKEN } }, waiting);
        const off = yield* running(
          { scheduler: { url, token: TOKEN }, repoEvents: "pushed" },
          waiting,
          false,
        );
        const noScheduler = yield* running({ repoEvents: "pushed" }, waiting);
        yield* TestClock.adjust(Duration.sum(WAKES_ARMED_AFTER, Duration.seconds(1)));
        expect([noEvents.reads(), off.reads(), noScheduler.reads()]).toEqual([0, 0, 0]);
        expect(told).toEqual([]);
      }).pipe(Effect.scoped),
    30_000,
  );
});
