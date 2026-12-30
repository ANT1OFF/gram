import type { RoutineRunOutcome } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import { ENDPOINT_UNUSABLE, ServerConfig } from "../config.ts";
import { postJson } from "./endpoint.ts";
import { Embedding } from "./embedding.ts";
import { answer, EmbedInbound, refusal } from "./inbound.ts";
import { callOutside } from "./outside.ts";

/** The most routines one call names, and the most keys a call back may. */
export const ROUTINES_TOLD_MAX = 500;

const RETRY_EVERY = Duration.seconds(30);

const KEEPS_NO_ROUTINES = 404;
const ASK_WHETHER_ROUTINES_ARE_KEPT_AGAIN = Duration.minutes(15);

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
  /** Whose machine its workspace's orchestrator is on, where it is someone's: whom it runs for. */
  readonly person?: string | undefined;
  readonly name: string;
  /** "weekdays at 09:00", "when CI fails on main". */
  readonly when: string;
  readonly state: "on" | "off" | "paused";
  /** When it next runs, for one on a schedule. */
  readonly nextRunAt?: string | undefined;
  readonly lastRun?: { readonly at: string; readonly outcome: RoutineRunOutcome } | undefined;
  readonly watch?: RoutineWatch | undefined;
}

/** The routines where they are kept, for the registry to read and act on. */
export interface KeptRoutines {
  readonly routines: Effect.Effect<ReadonlyArray<ToldRoutine>>;
  readonly look: (key: string) => Effect.Effect<void>;
  readonly turnOff: (keys: ReadonlySet<string>) => Effect.Effect<void>;
}

export interface RoutineRegistryShape {
  readonly mayRun: (
    threadId: string,
    person: string | undefined,
  ) => Effect.Effect<boolean | undefined>;
  /** An outside scheduler starts this server for its waits, so a look here costs a start. */
  readonly outside: Effect.Effect<boolean>;
  /** Since when the scheduler has been watching for `watch` on the routine `key`, if it is. */
  readonly watchedSince: (key: string, watch: RoutineWatch) => number | undefined;
  /** Something about a routine changed: the scheduler is told, if what it was told differs. */
  readonly changed: Effect.Effect<void>;
  /**
   * Tells the scheduler `routines` now and at every change, and hands `look` each routine whose
   * event it saw, or whose event it stopped watching for. A look asked for has it told again, so it
   * can say what it watches for by now, and which are to be turned off, which `turnOff` does before
   * any look. Called once, when the routines are armed.
   */
  readonly serve: (kept: KeptRoutines) => Effect.Effect<void>;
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
      mayRun: () => Effect.succeed(true),
      watchedSince: () => undefined,
      changed: Effect.void,
      serve: () => Effect.void,
    }),
  },
);

const watchKey = (watch: RoutineWatch) => JSON.stringify([watch.event, watch.repo, watch.branch]);

const keysIn = (body: unknown, list: "watching" | "off"): ReadonlySet<string> => {
  const keys = Predicate.isObject(body) ? body[list] : undefined;
  return new Set(Array.isArray(keys) ? keys.filter((key) => typeof key === "string") : []);
};

export const RoutineRegistryLive = Layer.effect(
  RoutineRegistry,
  Effect.gen(function* () {
    const embedding = yield* Embedding;
    const { decisionHook } = yield* ServerConfig;
    const inbound = yield* EmbedInbound;
    const scope = yield* Effect.scope;
    const { scheduler } = embedding.config;
    const outside = scheduler === undefined ? Effect.succeed(false) : embedding.on;
    const stale = yield* Queue.sliding<void>(1);
    const seen = yield* Queue.unbounded<string>();
    const watched = new Map<string, { readonly watch: string; readonly since: number }>();
    let told: string | undefined;
    let looksAsked = 0;
    let askingAgain = false;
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
        looksAsked += 1;
        told = undefined;
        yield* changed;
        return answer({ accepted: keys.length });
      }),
    );

    const askAgain = Effect.suspend(() => {
      if (askingAgain) return Effect.void;
      askingAgain = true;
      return Effect.sleep(ASK_WHETHER_ROUTINES_ARE_KEPT_AGAIN).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            askingAgain = false;
            told = undefined;
            return changed;
          }),
        ),
        Effect.forkIn(scope),
        Effect.asVoid,
      );
    });

    const tell = ({ routines: current, turnOff }: KeptRoutines) =>
      Effect.gen(function* () {
        if (scheduler === undefined || !(yield* embedding.on)) return;
        const asked = looksAsked;
        const routines = yield* current;
        const now = JSON.stringify(routines);
        if (now === told) return;
        const response = yield* callOutside("scheduler", scheduler, {
          method: "PUT",
          path: "/routines",
          json: { routines: routines.slice(0, ROUTINES_TOLD_MAX) },
          accept: [KEEPS_NO_ROUTINES],
        });
        const body = yield* Effect.promise(() => response.json().catch(() => undefined));
        const watching = response.ok ? keysIn(body, "watching") : new Set<string>();
        const off = response.ok ? keysIn(body, "off") : new Set<string>();
        if (off.size > 0) yield* turnOff(off);
        const at = yield* Clock.currentTimeMillis;
        const last = new Map(watched);
        watched.clear();
        for (const { key, watch } of routines) {
          if (watch === undefined) continue;
          const named = watchKey(watch);
          const was = last.get(key);
          const kept = was?.watch === named ? was : undefined;
          if (watching.has(key)) watched.set(key, kept ?? { watch: named, since: at });
          else if (kept !== undefined) yield* Queue.offer(seen, key);
        }
        if (asked === looksAsked) told = now;
        if (!response.ok) yield* askAgain;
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
      mayRun: (threadId, person) =>
        Effect.gen(function* () {
          if (scheduler === undefined || decisionHook === undefined || person === undefined)
            return true;
          if (!(yield* embedding.on)) return true;
          const report = (reason: string) =>
            Effect.logWarning("routine permission check failed").pipe(
              Effect.annotateLogs({ threadId, reason }),
            );
          if (decisionHook === ENDPOINT_UNUSABLE || !person) {
            yield* report("unusable decision hook or owner");
            return undefined;
          }
          return yield* postJson(decisionHook, { routineStart: { threadId, person } }, 10_000).pipe(
            Effect.flatMap((body) => {
              if (
                !Predicate.isObject(body) ||
                Object.keys(body).length !== 1 ||
                typeof body["mayRun"] !== "boolean"
              )
                return report("invalid answer").pipe(Effect.as(undefined));
              return body["mayRun"]
                ? Effect.succeed(true)
                : report("access refused").pipe(Effect.as(false));
            }),
            Effect.catch((error) => report(error.message).pipe(Effect.as(undefined))),
          );
        }),
      watchedSince: (key, watch) => {
        const found = watched.get(key);
        return found?.watch === watchKey(watch) ? found.since : undefined;
      },
      changed,
      serve: (kept) =>
        Effect.gen(function* () {
          if (scheduler === undefined) return;
          yield* changed;
          const lookAt = (key: string) =>
            kept
              .look(key)
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("routine not looked at for its event; trying again").pipe(
                    Effect.annotateLogs({ key, cause: Cause.pretty(cause) }),
                    Effect.andThen(
                      Effect.sleep(RETRY_EVERY).pipe(
                        Effect.andThen(Queue.offer(seen, key)),
                        Effect.andThen(changed),
                        Effect.forkIn(scope),
                      ),
                    ),
                  ),
                ),
              );
          yield* Queue.take(stale).pipe(
            Effect.andThen(tell(kept)),
            Effect.andThen(Queue.clear(seen)),
            Effect.flatMap((keys) => Effect.forEach(new Set(keys), lookAt, { discard: true })),
            Effect.forever,
            Effect.forkIn(scope),
          );
        }),
    };
  }),
);
