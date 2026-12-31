import type { AppToolError } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import type { SeatedPlan } from "./worker-sandbox-plan.ts";

type Fallback = (refused: string) => Effect.Effect<SeatedPlan, AppToolError>;

/** What `placeShared` asks of the sandbox planner, for one shared spawn. */
export interface SharedPlacing<M extends { readonly name: string }> {
  /** The orchestrator, sign-in and picks the spawn shares a burst's new machine by. */
  readonly comingKey: string;
  /** The machine each burst is bringing up, by `comingKey`. */
  readonly coming: Map<string, string>;
  /** Held while a machine to replace one without room is chosen and its seat taken. */
  readonly replacing: Semaphore.Semaphore;
  readonly roomOn: (name: string) => Effect.Effect<boolean, AppToolError>;
  /** Whether a machine a burst began is still on its way or there. */
  readonly stillComing: (name: string) => boolean;
  /** The name of a new shared machine for this spawn: `after` the one it replaces, if any. */
  readonly nameFor: (after?: string) => string;
  readonly onPool: (machine: M, fallback: Fallback) => Effect.Effect<SeatedPlan, AppToolError>;
  readonly onNew: (
    name: string,
    fallback: Fallback | undefined,
  ) => Effect.Effect<SeatedPlan, AppToolError>;
}

/**
 * Where a `{shared: true}` spawn goes: the first machine of the orchestrator's shared `pool` with
 * room, else the one its burst is bringing up while that has room, else a new one. Where it
 * joins a machine it didn't start (one of the pool, or the burst's), a provider's refusal for
 * headroom, or because it is being put to rest, puts it on another shared machine instead (`SandboxPrepared.instead`): the one a spawn
 * beside it is bringing up, where that has room, else a new one, which it asks for once. Spawns
 * refused together choose one at a time, so they share it; one refused again on a machine it
 * joined gets a new one, so no spawn starts more than one machine.
 */
export const placeShared = <M extends { readonly name: string }>(
  at: SharedPlacing<M>,
  pool: ReadonlyArray<M>,
): Effect.Effect<SeatedPlan, AppToolError> =>
  Effect.gen(function* () {
    const { coming, comingKey } = at;
    const replace = (refused: string, joining: boolean): Effect.Effect<SeatedPlan, AppToolError> =>
      Semaphore.withPermits(
        at.replacing,
        1,
      )(
        Effect.gen(function* () {
          const begun = coming.get(comingKey);
          const joins =
            joining &&
            begun !== undefined &&
            begun !== refused &&
            at.stillComing(begun) &&
            (yield* at.roomOn(begun));
          const name = joins ? begun : at.nameFor(refused);
          coming.set(comingKey, name);
          const plan = yield* at.onNew(name, joins ? (again) => replace(again, false) : undefined);
          return joins ? { ...plan, joined: true } : plan;
        }),
      );
    const fallback: Fallback = (refused) => replace(refused, true);
    for (const each of pool)
      if (yield* at.roomOn(each.name)) return yield* at.onPool(each, fallback);
    const begun = coming.get(comingKey);
    const still = begun !== undefined && at.stillComing(begun);
    if (begun !== undefined && !still) coming.delete(comingKey);
    const name = begun !== undefined && still && (yield* at.roomOn(begun)) ? begun : at.nameFor();
    coming.set(comingKey, name);
    return yield* at.onNew(name, name === begun ? fallback : undefined);
  });
