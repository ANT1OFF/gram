import {
  type AppToolError,
  effectiveCheckout,
  hostOf,
  type Thread,
  type ThreadId,
  type WorkerPlacement,
} from "@gram/contracts";
import type * as Deferred from "effect/Deferred";
import type * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import type * as Scope from "effect/Scope";

/** What the sandbox planner is told when a machine it was to place a worker on was reclaimed. */
export const reclaimedWords = (name: string) =>
  `The server says it no longer holds the machine ${name}: most likely it was reclaimed once its work was over, so the worker wasn't placed on it. Spawn again with another clientRequestId for a new machine, or leave out sandbox to run the worker on your machine.`;

/** One machine's bring-up under way, and the spawns that wait on it. */
export interface Flight {
  readonly name: string;
  readonly identity: string;
  readonly fiber: Fiber.Fiber<{ readonly startedHere: boolean }, AppToolError>;
  holders: number;
  closing?: Deferred.Deferred<void> | undefined;
}

/** What a bring-up is known by: the sign-in it runs under and the machine's name. */
export const flightKey = (identity: string, name: string) => JSON.stringify([identity, name]);

/**
 * What a placement's `prepare` leaves: how to give its machine back should the spawn fail, and,
 * where its provider had no room for it there and a new machine was started for it instead
 * (`instead`), that machine and the placement on it.
 */
export interface SandboxPrepared {
  readonly abandon?: Effect.Effect<void> | undefined;
  readonly instead?: { readonly name: string; readonly placement: WorkerPlacement } | undefined;
}

/** Where a spawn goes, as the planner decided it: the machine, and how to make it ready. */
export interface SeatedPlan {
  readonly name: string;
  readonly givesBack: boolean;
  readonly prepare: Effect.Effect<SandboxPrepared, AppToolError, Scope.Scope>;
  readonly arrives: boolean;
  readonly placement: WorkerPlacement;
}

/**
 * A spawn's input on the machine its placement's `prepare` seated it on: a new one, where the
 * planned machine's provider had no room for it there (`SandboxPrepared.instead`).
 */
export const placedWhereSeated = <
  I extends { readonly machine?: string | undefined; readonly placement?: WorkerPlacement },
>(
  input: I,
  prepared: SandboxPrepared | undefined,
): I =>
  prepared?.instead === undefined
    ? input
    : { ...input, machine: prepared.instead.name, placement: prepared.instead.placement };

/**
 * The workers of `caller` on each machine, by its name, as a refusal over the person's total
 * lists them: `title [thread id]`.
 */
export const workersNamedOn =
  (
    threads: ReadonlyArray<
      Pick<Thread, "id" | "title" | "checkout" | "currentCheckout" | "spawnedBy" | "parked">
    >,
    joined: ReadonlyArray<{ readonly id: string; readonly name: string }>,
    caller: ThreadId,
  ) =>
  (machineName: string): ReadonlyArray<string> => {
    const machine = joined.find((each) => each.name === machineName);
    return machine === undefined
      ? []
      : threads
          .filter(
            (thread) =>
              thread.spawnedBy?.threadId === caller &&
              !thread.parked &&
              hostOf(effectiveCheckout(thread)) === machine.id,
          )
          .map((thread) => `${thread.title} [thread ${thread.id}]`);
  };
