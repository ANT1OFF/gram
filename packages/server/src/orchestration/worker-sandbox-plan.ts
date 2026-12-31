import {
  type AppToolError,
  effectiveCheckout,
  hostOf,
  type ModelRef,
  type Thread,
  type ThreadId,
  type WorkerPlacement,
} from "@gram/contracts";
import type * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import type * as Scope from "effect/Scope";
import type { OfferedModel } from "../embedding/worker-machines.ts";
import type { WorkerSandbox } from "./tool-inputs.ts";

/** What a spawn, or a move, asks the sandbox planner to place. */
export interface SandboxAsk {
  readonly title: string;
  readonly feature: string;
  readonly project: string;
  readonly clientRequestId?: string | undefined;
  readonly model?: string | undefined;
  /** The model of a worker that exists already (a move): held to the provider's list as it is. */
  readonly chosen?: ModelRef | undefined;
  /** A joined machine named outright: one of workers' is placed on as `shareWith` is. */
  readonly machine?: string | undefined;
  /**
   * The GitHub name of each repository the worker is briefed to work in (undefined for one not on
   * GitHub), read only as a machine of its own is started for it (`repositoriesOfStart`).
   */
  readonly repositories?: Effect.Effect<ReadonlyArray<string | undefined>> | undefined;
}

/** What the sandbox planner is told when a machine it was to place a worker on was reclaimed. */
export const reclaimedWords = (name: string) =>
  `The server says it no longer holds the machine ${name}: most likely it was reclaimed once its work was over, so the worker wasn't placed on it. Spawn again with another clientRequestId for a new machine, or pass sandbox: {"own": false} to run the worker on your machine.`;

/**
 * What is said of a machine whose start got no answer, once it was given back (`abandon`'s
 * answer, `left`): whether anything of it may still be running, and what asking again does.
 */
export const unansweredStartWords = (name: string, left: boolean | void) => {
  const again = `Asking again with the same clientRequestId asks for ${name} again, never for a second machine.`;
  if (left === true)
    return `Whether ${name} was started there isn't known, so it was asked to stop it: nothing of it is left running. ${again}`;
  if (left === false)
    return `Whether ${name} was started there isn't known, so it was asked to stop it, and hasn't confirmed yet: it is asked again until it does, and stays listed under Settings → Machines until then. ${again}`;
  return `Whether ${name} was started there isn't known. ${again}`;
};

/**
 * A spawn's refused start: one whose outcome isn't known is given back first, unsettled, and the
 * refusal says whether anything of it may still be running.
 */
export const refusedStart = (
  source: {
    readonly abandon: (
      name: string,
      options?: { readonly unsettled?: boolean },
    ) => Effect.Effect<boolean | void>;
  },
  name: string,
  started: { readonly message: string; readonly unknown?: boolean | undefined },
  fail: (message: string) => AppToolError,
) =>
  Effect.gen(function* () {
    if (started.unknown !== true) return yield* fail(started.message);
    const left = yield* source
      .abandon(name, { unsettled: true })
      .pipe(Effect.annotateLogs({ reason: "its start wasn't answered" }));
    return yield* fail(`${started.message} ${unansweredStartWords(name, left)}`);
  });

/** `prepared`'s give-back, with why, for the line its machine's give-back logs. */
export const givingBack = (prepared: SandboxPrepared | undefined, reason: string) =>
  (prepared?.abandon ?? Effect.void).pipe(Effect.annotateLogs({ reason }));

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
export interface SeatedInstead {
  /** The machine planned, whose provider had no room for the worker. */
  readonly refused: string;
  /** Whether it took no one because it was being put to rest, rather than for room. */
  readonly pausing?: true;
  readonly name: string;
  readonly placement: WorkerPlacement;
  /** Whether it joined a machine another spawn was bringing up, rather than starting one. */
  readonly joined?: true;
}

export interface SandboxPrepared {
  readonly abandon?: Effect.Effect<void> | undefined;
  readonly instead?: SeatedInstead | undefined;
}

/** Where a spawn goes, as the planner decided it: the machine, and how to make it ready. */
export interface SeatedPlan {
  /** Whether it joins a machine another spawn is bringing up, in place of one with no room. */
  readonly joined?: boolean;
  readonly name: string;
  readonly givesBack: boolean;
  readonly prepare: Effect.Effect<SandboxPrepared, AppToolError, Scope.Scope>;
  readonly arrives: boolean;
  readonly placement: WorkerPlacement;
  /** The models the provider's worker machines offer, when its choices listed them. */
  readonly models?: ReadonlyArray<OfferedModel> | undefined;
}

type Placed = Pick<
  Thread,
  "id" | "title" | "checkout" | "currentCheckout" | "spawnedBy" | "parked"
>;

/**
 * The workers of `caller` on each machine, by its name, as a refusal over the person's total
 * lists them: `title [thread id]`.
 */
export const workersNamedOn =
  (
    threads: ReadonlyArray<Placed>,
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

/**
 * The worker an earlier try of the same request made, where it is still on a machine of
 * `caller`'s: by the machine it was given as its own (`own`, that machine), or for a shared spawn
 * by its seat, the same for each try of one `clientRequestId` (`requestSeat`).
 */
export const threadOfRequest = <T extends Placed>(
  threads: ReadonlyArray<T>,
  request: {
    readonly caller: ThreadId;
    readonly seat: string;
    readonly own: { readonly id: string; readonly name: string } | undefined;
    readonly shared: boolean;
    readonly theirs: (machineId: string) => boolean;
  },
): T | undefined => {
  const { caller, own } = request;
  const mine = threads.filter((thread) => thread.spawnedBy?.threadId === caller);
  const owned =
    own === undefined
      ? undefined
      : mine.find(
          (thread) =>
            thread.spawnedBy?.placement?.machine === own.name &&
            thread.spawnedBy.placement.packing !== "named" &&
            hostOf(effectiveCheckout(thread)) === own.id,
        );
  if (owned !== undefined || !request.shared) return owned;
  return mine.find(
    (thread) =>
      thread.spawnedBy?.placement?.seat === request.seat &&
      request.theirs(hostOf(effectiveCheckout(thread))),
  );
};

/** How many places a spawn's `sandbox` names: more than one is refused (`sandboxMisasked`). */
export const placesNamed = (asked: WorkerSandbox | undefined): number =>
  (asked?.own === true ? 1 : 0) +
  (asked?.dedicated === true ? 1 : 0) +
  (asked?.shared === true ? 1 : 0) +
  (asked?.shareWith === undefined ? 0 : 1);

/** Why a spawn's `sandbox` can't be read as one place, or undefined where it can. */
export const sandboxMisasked = (
  asked: WorkerSandbox | undefined,
  named: number,
): string | undefined =>
  named > 1 || (asked?.own === false && named > 0)
    ? 'sandbox names one place: "own": true for a machine of its own, "dedicated": true for one that carries it alone, "shared": true for one of your shared machines, "shareWith" for a machine you name, or "own": false for yours.'
    : asked?.exclusive === true && asked.own !== true
      ? 'exclusive is for a machine of its own: give "own": true with it.'
      : undefined;

/** Whether a spawn's `sandbox` names a pick a machine of its own is started with. */
export const picksNamed = (asked: WorkerSandbox | undefined): boolean =>
  asked?.size !== undefined ||
  asked?.architecture !== undefined ||
  asked?.isolation !== undefined ||
  asked?.environment !== undefined;

/** What a spawn running on its orchestrator's machine is told of picks it named. */
export const PICKS_ARE_FOR_OWN =
  'size, architecture, isolation and environment are for a machine of its own: add "own": true.';

/**
 * What an orchestrator is told when the machine planned had no room for its worker (`refused`,
 * in its provider's words) and the new shared machine asked for it in its place failed too.
 */
export const movedAndFailedWords = (
  planned: string,
  refused: string,
  failed: string,
  pausing = false,
): string =>
  `${planned} ${pausing ? "was being put to rest" : "had no memory room for this worker"} (${refused}), so a new shared machine was asked for it, and that failed too: ${failed}`;

/**
 * The plan of a spawn whose request already made its worker, on `name`: nothing to bring up or
 * take, so its retry returns that worker with no machine asked for.
 */
export const madeAlready = (
  name: string,
  givesBack: boolean,
  placement: WorkerPlacement,
  models?: ReadonlyArray<OfferedModel> | undefined,
): SeatedPlan => ({
  name,
  givesBack,
  prepare: Effect.succeed({}),
  arrives: false,
  placement,
  ...(models === undefined ? {} : { models }),
});

/** Attaches a planned sandbox's machine, placement and offered models to a spawn input. */
export const withPlaced = <T extends Record<string, unknown>>(
  asked: T,
  placed: Pick<SeatedPlan, "name" | "placement" | "models"> | undefined,
) =>
  placed === undefined
    ? asked
    : {
        ...asked,
        machine: placed.name,
        placement: placed.placement,
        ...(placed.models === undefined ? {} : { offeredModels: placed.models }),
      };

/** How a spawn asking for a machine of its own has it started. */
export const ownModeOf = (sandbox: WorkerSandbox): "exclusive" | "dedicated" | "own" =>
  sandbox.exclusive === true ? "exclusive" : sandbox.dedicated === true ? "dedicated" : "own";

/** What a spawn naming no place asks for, as a workspace that packs workers `packing` puts it. */
export const sandboxOfDefault = (
  packing: "shared" | "own" | "dedicated" | "orchestrator",
): Pick<WorkerSandbox, "shared" | "own" | "dedicated"> =>
  packing === "shared"
    ? { shared: true }
    : packing === "dedicated"
      ? { dedicated: true }
      : { own: true };
