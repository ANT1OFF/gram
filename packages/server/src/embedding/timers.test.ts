import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Embedding } from "./embedding.ts";
import { EmbedInbound, type EmbedHandler } from "./inbound.ts";
import { Timers, TimersLive } from "./timers.ts";

/** What a scheduler was told, in order, and the token it was told with. */
interface Told {
  readonly method: string;
  readonly path: string;
  readonly auth: string | undefined;
  readonly body: unknown;
}

const TOKEN = "scheduler-token-0123456789abcdef0123";

/** A scheduler that records each call; `status` is what it answers. */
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
                method: req.method ?? "",
                path: req.url ?? "",
                auth: req.headers.authorization,
                body: text === "" ? undefined : JSON.parse(text),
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

/** The routes the timers registered, to call as the inbound paths would. */
const routes = new Map<string, EmbedHandler>();
const FakeInbound = Layer.succeed(EmbedInbound, {
  route: (method, name, handler) =>
    Effect.sync(() => void routes.set(`${method} ${name}`, handler)),
  respond: () => Effect.succeed(undefined),
});

const withTimers = <A, E>(
  options: { readonly url?: string | undefined; readonly on?: boolean },
  use: (timers: (typeof Timers)["Service"]) => Effect.Effect<A, E, Scope.Scope>,
) =>
  Effect.flatMap(Timers, use).pipe(
    Effect.provide(
      TimersLive.pipe(
        Layer.provide(FakeInbound),
        Layer.provide(
          Embedding.layerOf(
            options.url === undefined ? {} : { scheduler: { url: options.url, token: TOKEN } },
            Effect.succeed(options.on ?? true),
          ),
        ),
      ),
    ),
  );

/** Waits, on real time, until what the scheduler was told passes `done`. */
const toldUntil = (told: ReadonlyArray<Told>, done: (told: ReadonlyArray<Told>) => boolean) =>
  Effect.gen(function* () {
    const deadline = Date.now() + 10_000;
    while (!done(told) && Date.now() < deadline) yield* Effect.sleep(Duration.millis(5));
  });
/** Waits until the scheduler has been told `count` calls, and no more. */
const toldAt = (told: ReadonlyArray<Told>, count: number) =>
  toldUntil(told, (each) => each.length >= count).pipe(
    Effect.andThen(Effect.sync(() => expect(told.length).toBe(count))),
  );
// For "nothing more was told": loopback calls land in a few milliseconds.
const quiet = Effect.sleep(Duration.millis(100));
const fire = (key: unknown) => routes.get("POST timers/fire")!({ key });

/** The live clock, but each sleep wakes 5 ms before it should, as a timer may by the wall clock. */
const earlyClock = (live: Clock.Clock): Clock.Clock => ({
  ...live,
  currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe(),
  currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
  monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
  sleep: (duration) => live.sleep(Duration.millis(Math.max(0, Duration.toMillis(duration) - 5))),
});

describe("Timers", () => {
  it.live("never ends a wait before its time, though a timer wakes early", () =>
    Effect.gen(function* () {
      const live = yield* Clock.Clock;
      yield* withTimers({}, (timers) =>
        Effect.gen(function* () {
          const at = Date.now() + 40;
          yield* timers.until("wake:early", at);
          expect(Date.now()).toBeGreaterThanOrEqual(at);
        }),
      ).pipe(Effect.provideService(Clock.Clock, earlyClock(live)));
    }),
  );

  it.live("ends a wait for no time at once", () =>
    withTimers({}, (timers) =>
      timers.until("wake:nan", Number.NaN).pipe(
        Effect.timeout("1 second"),
        Effect.map(() => undefined),
      ),
    ),
  );

  it.live("is a sleep with no scheduler, and with the hosted features off", () =>
    Effect.gen(function* () {
      const { told, url } = yield* scheduler;
      for (const options of [{}, { url, on: false }]) {
        yield* withTimers(options, (timers) =>
          Effect.gen(function* () {
            const started = Date.now();
            yield* timers.until("wake:a", started + 50);
            expect(Date.now() - started).toBeGreaterThanOrEqual(45);
          }),
        );
      }
      expect(told).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("registers a wait, and ends it when the scheduler calls", () =>
    Effect.gen(function* () {
      const { told, url } = yield* scheduler;
      yield* withTimers({ url }, (timers) =>
        Effect.gen(function* () {
          const at = Date.now() + 400;
          const wait = yield* Effect.forkScoped(timers.until("wake:b", at));
          yield* toldAt(told, 1);
          expect(told).toEqual([
            {
              method: "PUT",
              path: "/v1/timers/wake%3Ab",
              auth: `Bearer ${TOKEN}`,
              body: { key: "wake:b", at: new Date(at).toISOString(), atMs: at },
            },
          ]);
          expect((yield* routes.get("GET timers")!(undefined)).body).toEqual({
            timers: [{ key: "wake:b", at: new Date(at).toISOString(), atMs: at }],
          });
          // A key nothing waits on, and one that is no key: the scheduler drops the first.
          expect((yield* fire("wake:gone")).body).toEqual({ fired: false });
          expect((yield* fire("../x")).status).toBe(400);

          expect((yield* fire("wake:b")).body).toEqual({ fired: true });
          yield* Fiber.join(wait);
          // Called a moment early by the scheduler's clock, it still ends at its time by this one.
          expect(Date.now()).toBeGreaterThanOrEqual(at);
          expect((yield* routes.get("GET timers")!(undefined)).body).toEqual({ timers: [] });
          yield* quiet;
          // Fired from there: nothing to take back.
          expect(told.length).toBe(1);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.live(
    "ends at once when the scheduler calls long before the time, and takes the wait back",
    () =>
      Effect.gen(function* () {
        const { told, url } = yield* scheduler;
        yield* withTimers({ url }, (timers) =>
          Effect.gen(function* () {
            const wait = yield* Effect.forkScoped(timers.until("limit:t", Date.now() + 86_400_000));
            yield* toldAt(told, 1);
            expect((yield* fire("limit:t")).body).toEqual({ fired: true });
            yield* Fiber.join(wait).pipe(Effect.timeout("5 seconds"));
            yield* toldAt(told, 2);
            expect(told.at(-1)).toMatchObject({ method: "DELETE", path: "/v1/timers/limit%3At" });
          }),
        );
      }).pipe(Effect.scoped),
  );

  it.live("takes a cancelled wait back, and a wait armed again ends registered", () =>
    Effect.gen(function* () {
      const { told, url } = yield* scheduler;
      yield* withTimers({ url }, (timers) =>
        Effect.gen(function* () {
          const first = yield* Effect.forkScoped(timers.until("routine:w:r", Date.now() + 60_000));
          yield* toldAt(told, 1);
          yield* Fiber.interrupt(first);
          yield* toldAt(told, 2);
          expect(told.map((each) => each.method)).toEqual(["PUT", "DELETE"]);

          // Cancelled and armed again at once, as a rescheduled routine is.
          const later = Date.now() + 120_000;
          const second = yield* Effect.forkScoped(timers.until("routine:w:r", later));
          yield* Fiber.interrupt(second);
          const third = yield* Effect.forkScoped(timers.until("routine:w:r", later));
          yield* toldUntil(
            told,
            (each) => (each.at(-1)?.body as { atMs?: number } | undefined)?.atMs === later,
          );
          yield* quiet;
          expect(told.at(-1)).toMatchObject({ method: "PUT", body: { atMs: later } });
          yield* Fiber.interrupt(third);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.live("leaves every wait with the scheduler when the server goes down with it", () =>
    Effect.gen(function* () {
      const { told, url } = yield* scheduler;
      yield* withTimers({ url }, (timers) =>
        Effect.gen(function* () {
          const wait = yield* Effect.forkScoped(timers.until("limit:t", Date.now() + 60_000));
          yield* toldAt(told, 1);
          yield* timers.keepRegistered;
          yield* Fiber.interrupt(wait);
          yield* quiet;
          expect(told.map((each) => each.method)).toEqual(["PUT"]);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.live(
    "fires nothing it needn't wait for, and never loses a wait to a scheduler that is down",
    () =>
      Effect.gen(function* () {
        const { told, url, answer } = yield* scheduler;
        yield* withTimers({ url }, (timers) =>
          Effect.gen(function* () {
            yield* timers.until("wake:past", Date.now() - 1);
            expect(told).toEqual([]);
            // The scheduler refuses the registration: the wait goes on, and is still listed.
            answer.status = 503;
            const wait = yield* Effect.forkScoped(timers.until("wake:c", Date.now() + 60_000));
            yield* toldAt(told, 1);
            expect((yield* fire("wake:c")).body).toEqual({ fired: true });
            yield* Fiber.interrupt(wait);
          }),
        );
      }).pipe(Effect.scoped),
  );
});
