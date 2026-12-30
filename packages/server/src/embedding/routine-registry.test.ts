import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ServerConfig } from "../config.ts";
import { Embedding } from "./embedding.ts";
import { EmbedInbound, type EmbedHandler } from "./inbound.ts";
import {
  type KeptRoutines,
  RoutineRegistry,
  RoutineRegistryLive,
  type ToldRoutine,
} from "./routine-registry.ts";

interface Call {
  readonly path: string;
  readonly auth: string | undefined;
  readonly body: { readonly routines: ReadonlyArray<ToldRoutine> };
}

const TOKEN = "scheduler-token-0123456789abcdef0123";

/** A scheduler that hands over each call it gets, answering `answer`. */
const scheduler = Effect.gen(function* () {
  const calls = yield* Queue.unbounded<Call>();
  const answer = { status: 200, body: { watching: ["routine:w:ci"] } as unknown };
  const server = yield* Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<Server>((resolve) => {
          const made = createServer((req, res) => {
            let text = "";
            req.on("data", (chunk: Buffer) => (text += chunk.toString()));
            req.on("end", () => {
              res.writeHead(answer.status, { "content-type": "application/json" });
              res.end(JSON.stringify(answer.body), () =>
                Queue.offerUnsafe(calls, {
                  path: `${req.method} ${req.url}`,
                  auth: req.headers.authorization,
                  body: JSON.parse(text) as Call["body"],
                }),
              );
            });
          });
          made.listen(0, "127.0.0.1", () => resolve(made));
        }),
    ),
    (made) => Effect.promise(() => new Promise((resolve) => made.close(resolve))),
  );
  return { calls, answer, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
});

const watch = { event: "ciFailed", repo: "acme/web", branch: "main" } as const;
const ci: ToldRoutine = {
  key: "routine:w:ci",
  workspace: "w",
  workspaceName: "Web",
  name: "CI triage",
  when: "when CI fails on main",
  state: "on",
  watch,
};

const withRegistry = <A, E, R>(
  url: string | undefined,
  use: (
    registry: (typeof RoutineRegistry)["Service"],
    routes: ReadonlyMap<string, EmbedHandler>,
  ) => Effect.Effect<A, E, R>,
  options: { hook?: boolean; hosted?: boolean; scheduled?: boolean } = {},
) => {
  const routes = new Map<string, EmbedHandler>();
  const inbound = Layer.succeed(EmbedInbound, {
    route: (method, name, handler) =>
      Effect.sync(() => void routes.set(`${method} ${name}`, handler)),
    respond: () => Effect.succeed(undefined),
  });
  return Effect.flatMap(RoutineRegistry, (registry) => use(registry, routes)).pipe(
    Effect.provide(
      RoutineRegistryLive.pipe(
        Layer.provide(inbound),
        Layer.provide(
          ServerConfig.layer(
            ServerConfig.fromEnv({
              GRAM_DECISION_HOOK_URL: options.hook === false ? undefined : url,
              GRAM_DECISION_HOOK_TOKEN: TOKEN,
            }),
          ),
        ),
        Layer.provide(
          Embedding.layerOf(
            url === undefined || options.scheduled === false
              ? {}
              : { scheduler: { url, token: TOKEN } },
            Effect.succeed(options.hosted !== false),
          ),
        ),
      ),
    ),
  );
};

const serve = (
  registry: (typeof RoutineRegistry)["Service"],
  routines: KeptRoutines["routines"],
  look: KeptRoutines["look"],
  turnOff: KeptRoutines["turnOff"] = () => Effect.void,
) => registry.serve({ routines, look, turnOff });

/** Waits for what the registry learnt from an answer it has just been sent. */
const until = (label: string, done: () => boolean) =>
  Effect.gen(function* () {
    for (let n = 0; n < 5000; n++) {
      if (done()) return;
      yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
    }
    return yield* Effect.die(new Error(`never: ${label}`));
  });

describe("RoutineRegistry", () => {
  it.effect("runs without asking when hosted checks do not apply", () =>
    Effect.gen(function* () {
      const { calls, url } = yield* scheduler;
      for (const options of [{ scheduled: false }, { hook: false }, { hosted: false }]) {
        expect(yield* withRegistry(url, (registry) => registry.mayRun("orc", "ada"), options)).toBe(
          true,
        );
      }
      expect(yield* withRegistry(url, (registry) => registry.mayRun("orc", undefined))).toBe(true);
      expect(yield* Queue.size(calls)).toBe(0);
    }),
  );

  it.effect("requires a fresh positive answer for each hosted run", () =>
    Effect.gen(function* () {
      const { calls, url, answer } = yield* scheduler;
      yield* withRegistry(url, (registry) =>
        Effect.gen(function* () {
          expect(yield* registry.mayRun("orc", undefined)).toBe(true);
          answer.body = { mayRun: true };
          expect(yield* registry.mayRun("orc", "ada")).toBe(true);
          expect(yield* Queue.take(calls)).toMatchObject({
            path: "POST /v1",
            auth: `Bearer ${TOKEN}`,
            body: { routineStart: { threadId: "orc", person: "ada" } },
          });
          const burst = yield* Effect.all(
            Array.from({ length: 32 }, () => registry.mayRun("orc", "ada")),
            { concurrency: "unbounded" },
          );
          expect(burst.every(Boolean)).toBe(true);
          answer.body = { mayRun: false };
          expect(yield* registry.mayRun("orc", "ada")).toBe(false);
          for (const body of [{}, { mayRun: "true" }, { mayRun: true, error: "unknown" }, null]) {
            answer.body = body;
            expect(yield* registry.mayRun("orc", "ada")).toBeUndefined();
          }
          answer.body = { mayRun: true };
          for (const status of [400, 401, 503]) {
            answer.status = status;
            expect(yield* registry.mayRun("orc", "ada")).toBeUndefined();
          }
        }),
      );
    }),
  );

  it.effect("tells the whole list at start and when it changed, and learns what is watched", () =>
    Effect.gen(function* () {
      const { calls, url, answer } = yield* scheduler;
      yield* withRegistry(url, (registry) =>
        Effect.gen(function* () {
          const routines = yield* Ref.make<ReadonlyArray<ToldRoutine>>([ci]);
          yield* TestClock.setTime(1000);
          const looked: Array<string> = [];
          yield* serve(registry, Ref.get(routines), (key) =>
            Effect.sync(() => void looked.push(key)),
          );
          expect(yield* Queue.take(calls)).toEqual({
            path: "PUT /v1/routines",
            auth: `Bearer ${TOKEN}`,
            body: { routines: [ci] },
          });
          yield* until("watched", () => registry.watchedSince(ci.key, watch) !== undefined);
          expect(registry.watchedSince(ci.key, watch)).toBe(1000);
          // Another branch than the one the scheduler took isn't watched.
          expect(registry.watchedSince(ci.key, { ...watch, branch: "dev" })).toBeUndefined();

          // The same list isn't told again; a changed one is, and an unchanged watch keeps its time.
          yield* TestClock.setTime(2000);
          yield* registry.changed;
          yield* Ref.set(routines, [{ ...ci, name: "Renamed" }]);
          yield* registry.changed;
          expect((yield* Queue.take(calls)).body.routines[0]?.name).toBe("Renamed");
          expect(registry.watchedSince(ci.key, watch)).toBe(1000);

          // A scheduler that keeps none any more: the routine is looked at, back on its own looks.
          answer.status = 404;
          yield* Ref.set(routines, [ci]);
          yield* registry.changed;
          yield* Queue.take(calls);
          yield* until("unwatched", () => registry.watchedSince(ci.key, watch) === undefined);
          yield* until("looked at", () => looked.length === 1);
          expect(looked).toEqual([ci.key]);

          // Replaced since by one that keeps them, it is told the same list again.
          answer.status = 200;
          yield* TestClock.adjust("15 minutes");
          expect((yield* Queue.take(calls)).body.routines).toEqual([ci]);
          yield* until("watched again", () => registry.watchedSince(ci.key, watch) !== undefined);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("tells a scheduler that was down again, until it answers", () =>
    Effect.gen(function* () {
      const { calls, url, answer } = yield* scheduler;
      answer.status = 503;
      yield* withRegistry(url, (registry) =>
        Effect.gen(function* () {
          yield* serve(registry, Effect.succeed([ci]), () => Effect.void);
          yield* Queue.take(calls);
          expect(registry.watchedSince(ci.key, watch)).toBeUndefined();
          answer.status = 200;
          yield* Effect.gen(function* () {
            while (registry.watchedSince(ci.key, watch) === undefined) {
              yield* TestClock.adjust("30 seconds");
              yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
            }
          });
          expect((yield* Queue.take(calls)).body.routines).toEqual([ci]);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("hands each routine whose event came to its look, one that came early included", () =>
    Effect.gen(function* () {
      const { url } = yield* scheduler;
      yield* withRegistry(url, (registry, routes) =>
        Effect.gen(function* () {
          const look = routes.get("POST routines/look")!;
          for (const keys of [undefined, [], "routine:w:ci", [1]]) {
            expect((yield* look({ keys })).status).toBe(400);
          }
          // Before the routines are armed, as a server started for the event gets it.
          expect((yield* look({ keys: ["routine:w:ci", "routine:w:ci"] })).status).toBe(200);
          const looked = yield* Deferred.make<string>();
          yield* serve(registry, Effect.succeed([]), (key) =>
            Deferred.succeed(looked, key).pipe(Effect.asVoid),
          );
          expect(yield* Deferred.await(looked)).toBe("routine:w:ci");
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("tells the list again after a look, and goes on past a look or a list that fails", () =>
    Effect.gen(function* () {
      const { calls, url } = yield* scheduler;
      yield* withRegistry(url, (registry, routes) =>
        Effect.gen(function* () {
          const look = routes.get("POST routines/look")!;
          let lists = 0;
          let looks = 0;
          yield* serve(
            registry,
            Effect.suspend(() => (++lists === 1 ? Effect.die("no list") : Effect.succeed([ci]))),
            () => Effect.suspend(() => (++looks === 1 ? Effect.die("no look") : Effect.void)),
          );
          yield* until("the first list", () => lists === 1);
          yield* TestClock.adjust("30 seconds");
          expect((yield* Queue.take(calls)).body.routines).toEqual([ci]);
          yield* until("watched", () => registry.watchedSince(ci.key, watch) !== undefined);

          expect((yield* look({ keys: [ci.key] })).status).toBe(200);
          expect((yield* Queue.take(calls)).body.routines).toEqual([ci]);
          yield* until("the first look", () => looks === 1);
          yield* TestClock.adjust("30 seconds");
          yield* until("the look tried again", () => looks === 2);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("turns off what the scheduler says to, before it looks at any", () =>
    Effect.gen(function* () {
      const { url, answer } = yield* scheduler;
      yield* withRegistry(url, (registry, routes) =>
        Effect.gen(function* () {
          const did: Array<string> = [];
          yield* serve(
            registry,
            Effect.succeed([ci]),
            (key) => Effect.sync(() => void did.push(`look ${key}`)),
            (keys) => Effect.sync(() => void did.push(`off ${[...keys].join()}`)),
          );
          yield* until("watched", () => registry.watchedSince(ci.key, watch) !== undefined);
          expect(did).toEqual([]);
          answer.body = { watching: [], off: [ci.key] };
          expect((yield* routes.get("POST routines/look")!({ keys: [ci.key] })).status).toBe(200);
          yield* until("looked at", () => did.length > 1);
          expect(did[0]).toBe(`off ${ci.key}`);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("is nothing without a scheduler", () =>
    withRegistry(undefined, (registry) =>
      Effect.gen(function* () {
        expect(yield* registry.outside).toBe(false);
        yield* serve(registry, Effect.die("asked for the routines"), () => Effect.void);
      }),
    ),
  );
});
