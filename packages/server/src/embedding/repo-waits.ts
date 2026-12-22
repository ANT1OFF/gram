import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { RepoEvents } from "../git/publisher.ts";
import { Embedding } from "./embedding.ts";
import { callOutside } from "./outside.ts";

/** How many pull requests one call names; the server keeps looking for the rest while it runs. */
export const REPO_WAITS_MAX = 200;

/** How often what the agents wait on is compared with what the scheduler was last told. */
export const REPO_WAITS_EVERY = Duration.seconds(5);

/** What a scheduler that keeps only timers answers. It is told again at the next change. */
export const TIMERS_ALONE = 404;

const RETRY_EVERY = Duration.seconds(30);

/**
 * Tells the outside scheduler which pull requests the agents here wait on, so it can start this
 * server for an event about one after it has stopped. The whole list each time, when it changed.
 * Does nothing without a scheduler, or while repository events aren't pushed.
 */
export const RepoWaitsLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const embedding = yield* Embedding;
    const repoEvents = yield* RepoEvents;
    const { scheduler } = embedding.config;
    if (scheduler === undefined || embedding.config.repoEvents !== "pushed") return;
    let told: string | undefined;
    let failing = false;

    const tell = Effect.gen(function* () {
      if (!(yield* embedding.on)) return REPO_WAITS_EVERY;
      const all = yield* repoEvents.waits;
      const waits = all.slice(0, REPO_WAITS_MAX);
      const now = JSON.stringify(waits);
      if (now === told) return REPO_WAITS_EVERY;
      if (all.length > waits.length) {
        yield* Effect.logWarning("more pull requests waited on than the scheduler is told of").pipe(
          Effect.annotateLogs({ waiting: all.length, told: waits.length }),
        );
      }
      const response = yield* callOutside("scheduler", scheduler, {
        method: "PUT",
        path: "/repo-waits",
        json: { waits },
        accept: [TIMERS_ALONE],
      });
      yield* Effect.promise(
        () => response.body?.cancel().catch(() => undefined) ?? Promise.resolve(),
      );
      told = now;
      failing = false;
      return REPO_WAITS_EVERY;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          if (!failing) {
            failing = true;
            yield* Effect.logWarning(
              "scheduler not told of the pull requests waited on; trying again",
            ).pipe(Effect.annotateLogs({ cause: Cause.pretty(cause) }));
          }
          return RETRY_EVERY;
        }),
      ),
    );
    yield* tell.pipe(Effect.flatMap(Effect.sleep), Effect.forever, Effect.forkScoped);
  }),
);
