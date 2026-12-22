import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { RepoEvents } from "../git/publisher.ts";
import { Embedding } from "./embedding.ts";
import { callOutside } from "./outside.ts";

/** How often a scheduler that kept only timers is told again: it may have learnt since. */
export const REPO_WAITS_REOFFERED_EVERY = Duration.minutes(10);

/** How often what the agents wait on is compared with what the scheduler was last told. */
export const REPO_WAITS_EVERY = Duration.seconds(5);

/** What a scheduler that keeps only timers answers. */
export const TIMERS_ALONE = 404;

/** A list told before the stored wakes are armed would leave them out, and drop what is owed them. */
export const WAKES_ARMED_AFTER = Duration.seconds(5);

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
      const waits = yield* repoEvents.waits;
      const now = JSON.stringify(waits);
      if (now === told) return REPO_WAITS_EVERY;
      const response = yield* callOutside("scheduler", scheduler, {
        method: "PUT",
        path: "/repo-waits",
        json: { waits },
        accept: [TIMERS_ALONE],
      });
      yield* Effect.promise(
        () => response.body?.cancel().catch(() => undefined) ?? Promise.resolve(),
      );
      failing = false;
      if (response.status === TIMERS_ALONE) return REPO_WAITS_REOFFERED_EVERY;
      told = now;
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
    yield* Effect.sleep(WAKES_ARMED_AFTER).pipe(
      Effect.andThen(tell.pipe(Effect.flatMap(Effect.sleep), Effect.forever)),
      Effect.forkScoped,
    );
  }),
);
