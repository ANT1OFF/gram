import {
  AppToolError,
  effectiveCheckout,
  hostOf,
  ThreadId,
  type WorkerPacking,
  type WorkerPlacement,
  workerPackingOf,
  type ModelRef,
} from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import {
  isWorkerMachineName,
  modelRefusal,
  overTotalWords,
  pinRefusal,
  placementOf,
  resolveWorkerPicks,
  workerMachineIdentity,
  workerMachineName,
} from "../embedding/worker-machines.ts";
import { type MachineSharing, newSeat, requestSeat } from "../embedding/worker-seats.ts";
import { memoryMachineClaims } from "../embedding/worker-machine-claims.ts";
import { busyThreads } from "../embedding/hosted-machine-set-aside.ts";
import {
  charterOf,
  placedThreads,
  workerMachineSourceFor,
  type WorkerSandboxDeps,
} from "./worker-placed.ts";
export { workerMachineSourceFor, type WorkerSandboxDeps } from "./worker-placed.ts";
import { refusal } from "./rules.ts";
import {
  makeSeatHolds,
  picksKey,
  releaseFence,
  roomWords,
  seatRefusedWords,
} from "./worker-packing.ts";
import { makeWorkerPlacement } from "./worker-placement.ts";
import { makeWorkerAdmission } from "./worker-admission.ts";
import { machineNamedIn } from "./service/machine-named.ts";
import type { WorkerSandbox } from "./tool-inputs.ts";
import {
  type Flight,
  flightKey,
  workersNamedOn,
  reclaimedWords,
  type SandboxPrepared,
  madeAlready,
  movedAndFailedWords,
  PICKS_ARE_FOR_OWN,
  picksNamed,
  placesNamed,
  sandboxMisasked,
  type SeatedPlan,
  threadOfRequest,
} from "./worker-sandbox-plan.ts";
export type { SandboxPrepared } from "./worker-sandbox-plan.ts";

const NONE_WORKING = Effect.succeed<ReadonlyArray<ThreadId>>([]);

/**
 * The sandbox planner, in the scope it is made in: each machine's bring-up runs there, so it
 * outlives the spawn try that began it.
 */
export const makeWorkerSandbox = ({
  orchestration,
  store,
  onDemand,
  signedIn,
  workerHosts,
  joined,
  claims = memoryMachineClaims(),
  runtimes,
  busy = runtimes === undefined
    ? undefined
    : (archived) => busyThreads({ summaryOf: runtimes.summaryOf, working: NONE_WORKING }, archived),
}: WorkerSandboxDeps) =>
  Effect.gen(function* () {
    const machineFlights = new Map<string, Flight>();
    const otherFlight = (identity: string, name: string) =>
      [...machineFlights.values()].some(
        (flight) => flight.name === name && flight.identity !== identity,
      );
    const flightScope = yield* Effect.scope;
    const holdFlight = (
      name: string,
      identity: string,
      start?: Effect.Effect<{ readonly startedHere: boolean }, AppToolError>,
    ) =>
      Effect.gen(function* () {
        const key = flightKey(identity, name);
        let waited = false;
        for (;;) {
          const taken = yield* Effect.acquireRelease(
            Effect.gen(function* () {
              const joining = machineFlights.get(key);
              if (joining?.closing !== undefined) return { wait: joining.closing };
              if (joining !== undefined) {
                joining.holders += 1;
                return { held: joining };
              }
              if (start === undefined) return { none: true as const };
              const made: Flight = {
                name,
                identity,
                fiber: yield* Effect.forkIn(start, flightScope),
                holders: 1,
              };
              machineFlights.set(key, made);
              return { held: made };
            }),
            (got) =>
              Effect.gen(function* () {
                if (!("held" in got)) return;
                const held = got.held;
                held.holders -= 1;
                if (held.holders > 0) return;
                const closing = yield* Deferred.make<void>();
                held.closing = closing;
                yield* Fiber.interrupt(held.fiber).pipe(
                  Effect.ensuring(
                    Effect.suspend(() => {
                      if (machineFlights.get(key) === held) machineFlights.delete(key);
                      held.closing = undefined;
                      return Deferred.succeed(closing, undefined);
                    }),
                  ),
                );
              }),
          );
          if ("wait" in taken) {
            waited = true;
            yield* Deferred.await(taken.wait);
          } else return { waited, flight: "held" in taken ? taken.held : undefined };
        }
      });
    const fence = (
      name: string,
      identity: string,
    ): Effect.Effect<
      { readonly abandon?: Effect.Effect<void> | undefined },
      AppToolError,
      Scope.Scope
    > =>
      Effect.gen(function* () {
        yield* Effect.promise(() => releaseFence.settled(name));
        const { waited } = yield* holdFlight(name, identity);
        if (waited && !joined().some((each) => each.name === name))
          return yield* new AppToolError({
            tool: "spawn_worker",
            message: `${name} was given back as this worker was placed, so it isn't there to place it on. Spawn again on a machine of its own, or leave out sandbox to run the worker on your machine.`,
          });
        return {};
      });
    const seatHolds = makeSeatHolds();
    const placement = yield* makeWorkerPlacement({
      listThreads: store.listThreads,
      claims,
      seatHolds,
      busy,
    });
    const restingFor = (caller: ThreadId) =>
      placedThreads({ store, orchestration }, caller, "spawn_worker").pipe(
        Effect.flatMap(({ threads, finished }) => {
          const done = threads.filter(
            (thread) => thread.parked !== true && finished.has(thread.id),
          );
          if (done.length === 0) return Effect.succeed(new Set<ThreadId>());
          return Effect.map(
            busy === undefined ? Effect.succeed(new Set<ThreadId>()) : busy(done),
            (going) =>
              new Set(done.filter((thread) => !going.has(thread.id)).map((thread) => thread.id)),
          );
        }),
        Effect.orElseSucceed(() => new Set<ThreadId>()),
      );
    const coming = new Map<string, string>();
    const replacing = yield* Semaphore.make(1);
    const attached = new Set<string>();
    const tookSeat = (seat: string) => {
      attached.add(seat);
      if (attached.size > 1024) attached.delete(attached.keys().next().value!);
    };
    const workerSandbox = (
      caller: ThreadId,
      input: {
        readonly title: string;
        readonly feature: string;
        readonly project: string;
        readonly clientRequestId?: string | undefined;
        readonly model?: string | undefined;
        /** The model of a worker that exists already (a move): held to the provider's list as it is. */
        readonly chosen?: ModelRef | undefined;
        /** A joined machine named outright: one of workers' is placed on as `shareWith` is. */
        readonly machine?: string | undefined;
      },
      given: WorkerSandbox | undefined,
    ): Effect.Effect<
      | {
          readonly name: string;
          /** Whether its provider gives machines back (`WorkerMachineSource.givesBack`). */
          readonly givesBack: boolean;
          /**
           * Starts it where it isn't there, waits for it to come, and takes the worker's seat on
           * it: run once the spawn goes ahead, in the scope the spawn runs in.
           */
          readonly prepare: Effect.Effect<SandboxPrepared, AppToolError, Scope.Scope>;
          /** Whether it is still to come as `prepare` runs: one already there is admitted first. */
          readonly arrives: boolean;
          readonly placement: WorkerPlacement;
        }
      | undefined,
      AppToolError
    > =>
      Effect.gen(function* () {
        const tool = "spawn_worker";
        const fail = (message: string) => new AppToolError({ tool, message });
        const outright =
          input.machine === undefined ? undefined : machineNamedIn(joined(), input.machine);
        const workers =
          outright?.kind !== "machine"
            ? undefined
            : joined().find((each) => each.id === outright.id && each.onDemand === "worker");
        if (input.machine !== undefined && workers === undefined) return undefined;
        const asked: WorkerSandbox | undefined =
          workers === undefined ? given : { ...given, shareWith: workers.name };
        const named = placesNamed(asked);
        const misasked = sandboxMisasked(asked, named);
        if (misasked !== undefined) return yield* fail(misasked);
        const defaulted = named === 0 && asked?.own !== false;
        const byDefault = defaulted
          ? workerPackingOf(yield* charterOf(store, caller, tool))
          : "orchestrator";
        if (named === 0 && byDefault === "orchestrator") {
          if (picksNamed(asked)) return yield* fail(PICKS_ARE_FOR_OWN);
          return undefined;
        }
        const sandbox: WorkerSandbox =
          named > 0
            ? (asked ?? {})
            : { ...asked, ...(byDefault === "shared" ? { shared: true } : { own: true }) };
        const yours = defaulted
          ? ' Pass sandbox: {"own": false} to run this one on your machine.'
          : " Leave out sandbox, and the worker runs on your machine.";
        const found = yield* workerMachineSourceFor(
          { store, onDemand, signedIn, workerHosts, joined },
          caller,
          tool,
        );
        if (found === undefined && defaulted) return undefined;
        if (found === undefined || "refused" in found)
          return yield* fail(
            found === undefined
              ? "Workers can't have machines of their own here: leave out sandbox, and the worker runs on your machine."
              : defaulted
                ? `This workspace puts workers on hosted machines by default, and none can be asked for now: ${found.refused}.${yours}`
                : `Workers can't have machines of their own here: ${found.refused}. Leave out sandbox, and the worker runs on your machine.`,
          );
        const source = found;
        const theirs = source.theirs;
        const models = yield* source.models;
        if (models !== undefined) {
          const chosen = input.chosen ?? (yield* orchestration.spawnModel(caller, input.model));
          const refused =
            modelRefusal(source.label, models, chosen) ??
            pinRefusal(
              `${source.label}'s worker machines`,
              models.filter((model) => model.agent === chosen.agent),
              input.model,
              chosen,
            );
          if (refused !== undefined)
            return yield* fail(
              defaulted
                ? `This workspace puts workers on hosted machines by default. ${refused}`
                : refused,
            );
        }
        const offered = yield* source.choices;
        const resolved = resolveWorkerPicks(offered?.choices, sandbox);
        if ("refused" in resolved) return yield* fail(resolved.refused);
        const picks = resolved.picks;
        const offer = yield* source.sharing;
        const rows = offer === undefined ? undefined : yield* source.machines;
        const identity = source.identity ?? "";
        const mine = (name: string) => joined().find((each) => each.name === name && theirs(each));
        const charter = charterOf(store, caller, tool);
        const ownName = workerMachineName(
          caller,
          input.clientRequestId ?? `${input.project}\n${input.feature}\n${input.title}`,
        );
        const again =
          input.clientRequestId === undefined
            ? undefined
            : yield* store.listThreads.pipe(
                Effect.map((threads) =>
                  threadOfRequest(threads, {
                    caller,
                    seat: requestSeat(caller, input.clientRequestId!),
                    own: sandbox.own === true ? mine(ownName) : undefined,
                    shared: sandbox.shared === true,
                    theirs: (id) => joined().some((each) => each.id === id && theirs(each)),
                  }),
                ),
                Effect.orElseSucceed(() => undefined),
              );
        const seat =
          again?.spawnedBy?.placement?.seat ??
          (input.clientRequestId === undefined
            ? newSeat()
            : requestSeat(caller, input.clientRequestId));
        const attempt = newSeat();
        const askFor = (
          name: string,
          as: WorkerPacking,
          elsewhere?: string,
          restingNow: Effect.Effect<ReadonlySet<ThreadId>> = restingFor(caller),
        ) =>
          Effect.map(Effect.all([charter, restingNow]), ([rules, resting]) => ({
            caller,
            resting,
            ...(elsewhere === undefined ? {} : { elsewhere }),
            name,
            machine: mine(name),
            as,
            picks,
            seat,
            thread: again?.id,
            charter: rules,
            sharing: offer,
            row: rows?.find((each) => each.name === name),
            comingUp: machineFlights.has(flightKey(identity, name)),
            holder: attempt,
            tool,
          }));
        const roomElsewhere = (name: string) =>
          Effect.gen(function* () {
            const placed = yield* store.listThreads.pipe(Effect.orElseSucceed(() => []));
            const resting = Effect.succeed(yield* restingFor(caller));
            const rooms: Array<{ name: string; free: number }> = [];
            for (const each of joined()) {
              if (each.name === name || !theirs(each)) continue;
              const claim = placement.claimOf(each.name, each, placed);
              if (claim?.orchestrator !== caller || claim.mode === "exclusive") continue;
              const free = yield* placement.free(
                yield* askFor(each.name, "named", undefined, resting),
              );
              if (free > 0) rooms.push({ name: each.name, free });
            }
            return roomWords(rooms.toSorted((a, b) => b.free - a.free));
          });
        const shared = (machine: { readonly name: string }) =>
          !source.givesBack
            ? { name: machine.name, givesBack: false }
            : {
                name: machine.name,
                givesBack: true,
                prepare: Effect.gen(function* () {
                  yield* fence(machine.name, identity);
                  if (
                    joined().find((each) => each.name === machine.name)?.onlineSince !== undefined
                  )
                    return {};
                  if ((yield* source.unrelease(machine.name)) === "gone")
                    return yield* fail(reclaimedWords(machine.name));
                  const arrived = yield* source.arrive(machine.name);
                  if (typeof arrived !== "string")
                    return yield* fail(
                      `${machine.name} is offline and didn't come back, so the worker wasn't placed on it. It was left as it is: wait for it, or spawn on a machine of its own.`,
                    );
                  return {};
                }),
              };
        const bringUpPlan = (name: string, sharing: MachineSharing) =>
          Effect.gen(function* () {
            const seen = joined().find((each) => each.name === name && theirs(each));
            if (
              seen?.onlineSince !== undefined &&
              !(source.givesBack && machineFlights.has(flightKey(identity, name)))
            )
              return { name, givesBack: source.givesBack };
            const bringUp = Effect.gen(function* () {
              yield* Effect.promise(() => releaseFence.settled(name));
              const already = joined().find((each) => each.name === name && theirs(each));
              if (already !== undefined && (yield* source.unrelease(name)) === "gone")
                return yield* fail(reclaimedWords(name));
              const started =
                already !== undefined
                  ? ({ kind: "started", name } as const)
                  : yield* source
                      .start({
                        name,
                        orchestrator: caller,
                        title: input.title,
                        size: picks.size,
                        architecture: picks.architecture,
                        isolation: picks.isolation,
                        environment: picks.environment,
                        ...(offer === undefined ? {} : { sharing }),
                      })
                      .pipe(Effect.onInterrupt(() => source.abandon(name, { unsettled: true })));
              if (started.kind === "refused") {
                if (started.unknown === true) yield* source.abandon(name, { unsettled: true });
                return yield* fail(started.message);
              }
              if (started.kind === "over-total") {
                const threads = yield* store.listThreads;
                return yield* fail(
                  refusal(
                    "over_total",
                    overTotalWords(started, workersNamedOn(threads, joined(), caller)),
                  ),
                );
              }
              const arrived = yield* source
                .arrive(name)
                .pipe(
                  Effect.onInterrupt(() =>
                    already === undefined ? source.abandon(name) : Effect.void,
                  ),
                );
              if (typeof arrived !== "string") {
                if (already !== undefined && source.givesBack)
                  return yield* fail(
                    arrived.failed === "timeout"
                      ? `The machine ${name} is registered here from an earlier spawn of this request and didn't come online, so it was left as it is: it may hold that spawn's work. Wait for it to come back, spawn with another clientRequestId for a new machine, or leave out sandbox to run the worker on your machine.`
                      : `${arrived.failed} It is registered here from an earlier spawn of this request and was left as it is, since it may hold that spawn's work. Spawn with another clientRequestId for a new machine, or leave out sandbox to run the worker on your machine.`,
                  );
                if (arrived.failed === "timeout") return yield* fail(yield* source.timedOut(name));
                yield* source.abandon(name);
                return yield* fail(arrived.failed);
              }
              return { startedHere: already === undefined };
            });
            if (!source.givesBack) {
              yield* bringUp;
              return { name, givesBack: false };
            }
            const giveBack = (flight: Flight) =>
              Effect.gen(function* () {
                if (flight.holders > 1 || flight.closing !== undefined) return;
                if (seatHolds.on(name).length > 0) return;
                const closing = yield* Deferred.make<void>();
                flight.closing = closing;
                let stopped = false;
                const open = Effect.suspend(() => {
                  const key = flightKey(identity, name);
                  if (stopped && machineFlights.get(key) === flight) machineFlights.delete(key);
                  flight.closing = undefined;
                  return Deferred.succeed(closing, undefined);
                });
                yield* Effect.gen(function* () {
                  const id = source.idOf(name);
                  if (id !== undefined) {
                    const threads = yield* store.listThreads.pipe(Effect.option);
                    if (threads._tag === "None") return;
                    if (
                      threads.value.some(
                        (thread) =>
                          thread.parked !== true &&
                          [
                            effectiveCheckout(thread),
                            thread.checkout,
                            ...(thread.extraCheckouts ?? []),
                          ].some((checkout) => checkout !== undefined && hostOf(checkout) === id),
                      )
                    )
                      return;
                  }
                  stopped = true;
                  yield* source.abandon(name);
                  placement.forget(name);
                }).pipe(Effect.ensuring(open));
              });
            const prepare = Effect.gen(function* () {
              if (otherFlight(identity, name))
                return yield* fail(
                  `The machine ${name} for this request is being brought up under another sign-in to ${source.label}, so this one leaves it alone. Spawn again with another clientRequestId for a new machine, or leave out sandbox to run the worker on your machine.`,
                );
              const { flight } = yield* holdFlight(name, identity, bringUp);
              if (flight === undefined) return {};
              const brought = yield* Fiber.join(flight.fiber);
              return brought.startedHere ? { abandon: giveBack(flight) } : {};
            });
            return { name, givesBack: true, prepare };
          });
        const seated = (
          plan: Pick<SeatedPlan, "name" | "givesBack"> & Partial<Pick<SeatedPlan, "prepare">>,
          packing: WorkerPacking,
          elsewhere?: string,
          onNewMachineWithoutRoom?: (refused: string) => Effect.Effect<SeatedPlan, AppToolError>,
        ): Effect.Effect<SeatedPlan, AppToolError> =>
          Effect.gen(function* () {
            const name = plan.name;
            const admitted = yield* placement.place(yield* askFor(name, packing, elsewhere));
            const environment = picks.environment ?? admitted.claim.picks["environment"];
            let taken = false;
            const letGo = Effect.suspend(() => {
              const heldByAnother = seatHolds.release(name, seat, attempt);
              if (!taken || heldByAnother) return Effect.void;
              taken = false;
              attached.delete(seat);
              return Effect.asVoid(source.seats({ name, detach: [seat] }));
            });
            const attach = { worker: seat, environment };
            const prepare = Effect.gen(function* () {
              yield* Effect.addFinalizer(() =>
                Effect.gen(function* () {
                  if (seatHolds.release(name, seat, attempt) || !taken) return;
                  const threads = yield* store.listThreads.pipe(Effect.option);
                  if (
                    threads._tag === "Some" &&
                    !threads.value.some((thread) => thread.spawnedBy?.placement?.seat === seat)
                  )
                    yield* letGo;
                }),
              );
              const prepared = plan.prepare === undefined ? {} : yield* plan.prepare;
              const refused = (message: string) =>
                Effect.suspend(() => {
                  seatHolds.release(name, seat, attempt);
                  return Effect.andThen(prepared.abandon ?? Effect.void, fail(message));
                });
              const ask = yield* askFor(name, packing, elsewhere);
              yield* placement.place(ask).pipe(Effect.catch((error) => refused(error.message)));
              if (offer !== undefined) {
                const detach = yield* placement.freed(name, mine(name), ask.resting);
                const take = {
                  name,
                  orchestrator: caller,
                  attach,
                  ...(detach.length === 0 ? {} : { detach }),
                };
                let answered = yield* source.seats(take);
                if (answered.kind === "unknown") {
                  yield* Effect.sleep("1 second");
                  answered = yield* source.seats(take);
                }
                if (
                  answered.kind !== "unknown" &&
                  answered.kind !== "none" &&
                  answered.cap !== undefined
                )
                  placement.capSaid(name, answered.cap);
                if (answered.kind === "refused" && answered.reason !== undefined) {
                  placement.roomRefused(name);
                  if (onNewMachineWithoutRoom !== undefined) {
                    seatHolds.release(name, seat, attempt);
                    yield* prepared.abandon ?? Effect.void;
                    const moved = (error: AppToolError) =>
                      fail(movedAndFailedWords(name, answered.message, error.message));
                    const next = yield* onNewMachineWithoutRoom(name).pipe(Effect.mapError(moved));
                    const there = yield* next.prepare.pipe(Effect.mapError(moved));
                    return {
                      ...there,
                      instead: { refused: name, name: next.name, placement: next.placement },
                    };
                  }
                }
                if (answered.kind === "refused" || answered.kind === "unknown")
                  return yield* refused(
                    answered.kind === "refused"
                      ? seatRefusedWords(
                          name,
                          answered.code,
                          answered.message,
                          answered.code === "machine_full" ? yield* roomElsewhere(name) : "",
                        )
                      : `Whether ${name} has room for this worker couldn't be confirmed (${answered.message}), so it wasn't placed there. Spawn again in a moment.`,
                  );
                taken = answered.kind === "seats";
                if (taken) tookSeat(seat);
              }
              const abandon = prepared.abandon;
              return abandon === undefined ? {} : { abandon: Effect.andThen(letGo, abandon) };
            });
            return {
              name,
              givesBack: plan.givesBack,
              prepare,
              arrives: plan.prepare !== undefined,
              placement: placementOf(name, { ...sandbox, ...picks }, { packing, seat }),
            };
          });
        if (sandbox.shareWith !== undefined) {
          const wanted = sandbox.shareWith.trim();
          let machine: ReturnType<typeof joined>[number] | undefined;
          if (isWorkerMachineName(wanted)) {
            machine = mine(wanted);
            if (machine === undefined)
              return yield* fail(`No machine of your workers is named ${wanted}.`);
          } else {
            const worker = yield* Schema.decodeUnknownEffect(ThreadId)(wanted).pipe(
              Effect.flatMap((id) => store.getThread(id)),
              Effect.mapError(() => fail(`shareWith names no worker or machine: ${wanted}.`)),
            );
            if (worker.spawnedBy?.threadId !== caller)
              return yield* fail(`${worker.title} is not one of your workers.`);
            const host = hostOf(effectiveCheckout(worker));
            machine = joined().find((each) => each.id === host && theirs(each));
            if (machine === undefined)
              return yield* fail(
                `${worker.title} runs on your machine, not one of its own: leave out sandbox to put this worker there too.`,
              );
          }
          const chosen = machine;
          const full = (yield* placement.free(yield* askFor(chosen.name, "named"))) === 0;
          return yield* seated(
            shared(chosen),
            "named",
            full ? yield* roomElsewhere(chosen.name) : undefined,
          );
        }
        if (sandbox.shared === true) {
          const key = picksKey(picks);
          const roomOn = (name: string) =>
            Effect.flatMap(askFor(name, "shared"), (ask) => placement.room(ask));
          const placed = yield* store.listThreads.pipe(Effect.orElseSucceed(() => []));
          const pool = joined()
            .filter((each) => {
              const claim = theirs(each) ? placement.claimOf(each.name, each, placed) : undefined;
              return claim?.orchestrator === caller && claim.mode === "shared";
            })
            .toSorted(
              (a, b) =>
                Number(b.onlineSince !== undefined) - Number(a.onlineSince !== undefined) ||
                a.name.localeCompare(b.name),
            );
          const already =
            again && joined().find((each) => each.id === hostOf(effectiveCheckout(again)));
          const kept = again?.spawnedBy?.placement;
          if (already && kept) return madeAlready(already.name, source.givesBack, kept);
          const comingKey = JSON.stringify([caller, identity, key]);
          const stillComing = (begun: string) =>
            mine(begun) !== undefined ||
            seatHolds.on(begun).length > 0 ||
            machineFlights.has(flightKey(identity, begun));
          const onNewSharedMachine = (refused: string) =>
            Semaphore.withPermits(
              replacing,
              1,
            )(
              Effect.gen(function* () {
                const begun = coming.get(comingKey);
                const name =
                  begun !== undefined &&
                  begun !== refused &&
                  stillComing(begun) &&
                  (yield* roomOn(begun))
                    ? begun
                    : workerMachineName(
                        caller,
                        `shared\n${key}\n${input.clientRequestId ?? seat}\nafter ${refused}`,
                      );
                coming.set(comingKey, name);
                return yield* seated(yield* bringUpPlan(name, "shared"), "shared");
              }),
            );
          for (const each of pool)
            if (yield* roomOn(each.name))
              return yield* seated(shared(each), "shared", undefined, onNewSharedMachine);
          const begun = coming.get(comingKey);
          const still = begun !== undefined && stillComing(begun);
          if (begun !== undefined && !still) coming.delete(comingKey);
          const name =
            begun !== undefined && still && (yield* roomOn(begun))
              ? begun
              : workerMachineName(caller, `shared\n${key}\n${input.clientRequestId ?? seat}`);
          coming.set(comingKey, name);
          return yield* seated(
            yield* bringUpPlan(name, "shared"),
            "shared",
            undefined,
            name === begun ? onNewSharedMachine : undefined,
          );
        }
        const mode = sandbox.exclusive === true ? "exclusive" : "own";
        return yield* seated(yield* bringUpPlan(ownName, mode), mode);
      });
    const byName = (machine: string | undefined) => {
      const named = machine?.trim();
      const relayed =
        named === undefined
          ? undefined
          : joined().find(
              (each) =>
                each.via !== undefined &&
                each.onDemand === "worker" &&
                (each.name === named || each.id === named),
            );
      return relayed === undefined
        ? undefined
        : {
            givesBack: true,
            prepare: fence(relayed.name, workerMachineIdentity(relayed.via!, relayed.viaAccount)),
          };
    };
    const admission = makeWorkerAdmission({
      deps: { store, onDemand, signedIn, workerHosts, joined },
      placement,
      seatHolds,
      tookSeat,
      hasSeat: (seat) => attached.has(seat),
      resting: restingFor,
    });
    return Object.assign(workerSandbox, { fence, byName, admission });
  });
