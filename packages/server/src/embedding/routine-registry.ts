import type { RoutineRunOutcome } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import { Embedding } from "./embedding.ts";
import { answer, EmbedInbound, refusal } from "./inbound.ts";
import { callOutside } from "./outside.ts";

/** The most routines one call names, and the most keys a call back may. */
export const ROUTINES_TOLD_MAX = 500;

const RETRY_EVERY = Duration.seconds(30);

const KEEPS_NO_ROUTINES = 404;

/** What an event routine waits for, once its first look has settled which repository it is about. */
export interface RoutineWatch {
  readonly event: "prReady" | "ciFailed";
  /** `owner/name`, in lower case. */
  readonly repo: string;
  /** The branch whose CI it watches; a `ciFailed` watch always has one. */
  readonly branch?: string | undefined;
}

/** A routine as the scheduler is told of it. Its brief stays here. */
export interface ToldRoutine {
  /** Names it in calls both ways; the key its timers have too. */
  readonly key: string;
  readonly workspace: string;
  readonly workspaceName: string;
  readonly name: string;
  /** "weekdays at 09:00", "when CI fails on main". */
  readonly when: string;
  readonly state: "on" | "off" | "paused";
  /** When it next runs, for one on a schedule. */
  readonly nextRunAt?: string | undefined;
  readonly lastRun?: { readonly at: string; readonly outcome: RoutineRunOutcome } | undefined;
  readonly watch?: RoutineWatch | undefined;
}

export interface RoutineRegistryShape {
  /** An outside scheduler starts this server for its waits, so a look here costs a start. */
  readonly outside: Effect.Effect<boolean>;
  /** Since when the scheduler has been watching for `watch` on the routine `key`, if it is. */
  readonly watchedSince: (key: string, watch: RoutineWatch) => number | undefined;
  /** Something about a routine changed: the scheduler is told, if what it was told differs. */
  readonly changed: Effect.Effect<void>;
  /**
   * Tells the scheduler `routines` now and at every change, and hands `look` each routine whose
   * event it saw. Called once, when the routines are armed.
   */
  readonly serve: (
    routines: Effect.Effect<ReadonlyArray<ToldRoutine>>,
    look: (key: string) => Effect.Effect<void>,
  ) => Effect.Effect<void>;
}

/**
 * The outside scheduler's copy of the routines, and its word that an event one waits for came.
 * Does nothing unless a layer says otherwise, so a routine keeps to its own looks.
 */
export const RoutineRegistry = Context.Reference<RoutineRegistryShape>(
  "@gram/server/RoutineRegistry",
  {
    defaultValue: () => ({
      outside: Effect.succeed(false),
      watchedSince: () => undefined,
      changed: Effect.void,
      serve: () => Effect.void,
    }),
  },
);

const watchKey = (watch: RoutineWatch) => JSON.stringify([watch.event, watch.repo, watch.branch]);

const watchingIn = (body: unknown): ReadonlySet<string> => {
  const keys = Predicate.isObject(body) ? body["watching"] : undefined;
  return new Set(Array.isArray(keys) ? keys.filter((key) => typeof key === "string") : []);
};

export const RoutineRegistryLive = Layer.effect(
  RoutineRegistry,
  Effect.gen(function* () {
    const embedding = yield* Embedding;
    const inbound = yield* EmbedInbound;
    const scope = yield* Effect.scope;
    const { scheduler } = embedding.config;
    const outside = scheduler === undefined ? Effect.succeed(false) : embedding.on;
    const stale = yield* Queue.sliding<void>(1);
    const seen = yield* Queue.unbounded<string>();
    const watched = new Map<string, { readonly watch: string; readonly since: number }>();
    let told: string | undefined;
    let failing = false;

    const changed = Queue.offer(stale, undefined).pipe(Effect.asVoid);

    yield* inbound.route("POST", "routines/look", (body) =>
      Effect.gen(function* () {
        const keys = body?.["keys"];
        if (
          !Array.isArray(keys) ||
          keys.length === 0 ||
          keys.length > ROUTINES_TOLD_MAX ||
          !keys.every((key) => typeof key === "string" && key !== "")
        ) {
          return refusal(400, `\`keys\` is a list of 1 to ${ROUTINES_TOLD_MAX} routines' keys`);
        }
        yield* Queue.offerAll(seen, new Set<string>(keys));
        return answer({ accepted: keys.length });
      }),
    );

    const tell = (routines: ReadonlyArray<ToldRoutine>) =>
      Effect.gen(function* () {
        if (scheduler === undefined || !(yield* embedding.on)) return;
        const now = JSON.stringify(routines);
        if (now === told) return;
        const response = yield* callOutside("scheduler", scheduler, {
          method: "PUT",
          path: "/routines",
          json: { routines: routines.slice(0, ROUTINES_TOLD_MAX) },
          accept: [KEEPS_NO_ROUTINES],
        });
        const body = yield* Effect.promise(() => response.json().catch(() => undefined));
        const watching = response.ok ? watchingIn(body) : new Set<string>();
        const at = yield* Clock.currentTimeMillis;
        const last = new Map(watched);
        watched.clear();
        for (const { key, watch } of routines) {
          if (watch === undefined || !watching.has(key)) continue;
          const kept = last.get(key);
          const named = watchKey(watch);
          watched.set(key, kept?.watch === named ? kept : { watch: named, since: at });
        }
        told = now;
        failing = false;
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            if (!failing) {
              failing = true;
              yield* Effect.logWarning("scheduler not told of the routines; trying again").pipe(
                Effect.annotateLogs({ cause: Cause.pretty(cause) }),
              );
            }
            yield* Effect.sleep(RETRY_EVERY).pipe(Effect.andThen(changed), Effect.forkIn(scope));
          }),
        ),
      );

    return {
      outside,
      watchedSince: (key, watch) => {
        const found = watched.get(key);
        return found?.watch === watchKey(watch) ? found.since : undefined;
      },
      changed,
      serve: (routines, look) =>
        Effect.gen(function* () {
          if (scheduler === undefined) return;
          yield* changed;
          yield* Queue.take(stale).pipe(
            Effect.andThen(routines),
            Effect.flatMap(tell),
            Effect.forever,
            Effect.forkIn(scope),
          );
          yield* Queue.take(seen).pipe(Effect.flatMap(look), Effect.forever, Effect.forkIn(scope));
        }),
    };
  }),
);
