// How tightly an orchestrator's workers are packed onto its hosted machines: the cap, the pool a
// `shared` spawn joins, the seats a provider keeps, and the workspace's default. A fake app
// answers for a hosted server: no network, and no machine is ever started.

import { describe, expect, it } from "@effect/vitest";
import { HostId, type Thread, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import type { SandboxPrepared } from "./worker-sandbox.ts";
import { makeWorkerMachineTools } from "./worker-machines-tool.ts";
import {
  machineCap,
  makeSeatHolds,
  packingOn,
  releaseFence,
  picksMismatch,
  picksOn,
  reservedSeats,
  spawningOn,
  workersOnMachine,
} from "./worker-packing.ts";
import { withReserved } from "../embedding/worker-seat-upkeep.ts";
import { requestSeat } from "../embedding/worker-seats.ts";
import type { WorkerSandbox } from "./tool-inputs.ts";
import { machineNamedIn } from "./service/machine-named.ts";
import {
  CALLER,
  DONE,
  failure,
  joinedWorkerMachine,
  prepare,
  setup,
  sharedOn,
  worker,
} from "./worker-packing-harness.ts";

const NO_WAKES = {
  set: () => Effect.die("no wake is set here"),
  cancel: () => Effect.void,
};

describe("which workers count against a machine", () => {
  it("counts every open worker there, finished or at work, and never a parked one", () => {
    const threads = [
      worker("a", "m-1", { machine: "worker-1", packing: "shared" }),
      worker("done", "m-1", { machine: "worker-1", packing: "shared" }),
      worker("parked", "m-1", { machine: "worker-1" }, { parked: true }),
      worker("elsewhere", "m-2", { machine: "worker-2" }),
    ];
    // Whether the ledger reads `done` as finished is not asked: it is open, and can be messaged
    // back to work, so its place is its own until it is archived.
    expect(workersOnMachine(threads, "m-1").map((each) => each.id)).toEqual(["a", "done"]);
    // A worker detached from its workspace is no orchestrator's, and still runs there.
    const detached = { ...threads[0]!, id: "detached", spawnedBy: undefined } as never as Thread;
    expect(workersOnMachine([detached], "m-1")).toHaveLength(1);
  });

  it("caps a machine at what its provider says, lowered and never raised by the workspace", () => {
    const sharing = { workers: { large: 4, xlarge: 8 } };
    expect(machineCap(undefined, sharing, { size: "xlarge" })).toBe(8);
    expect(machineCap({ workersPerMachine: 2 }, sharing, { size: "xlarge" })).toBe(2);
    expect(machineCap({ workersPerMachine: 8 }, sharing, { size: "large" })).toBe(4);
    // The provider's own count for that machine wins over its table.
    expect(
      machineCap(undefined, sharing, {
        size: "xlarge",
        row: { name: "worker-1", running: true, workers: [], cap: 1, size: "xlarge" },
      }),
    ).toBe(1);
    // A provider that says nothing: four, and a size it has no word for likewise.
    expect(machineCap(undefined, undefined, { size: "xlarge" })).toBe(4);
    expect(machineCap(undefined, sharing, {})).toBe(4);
    expect(machineCap({ workersPerMachine: 1 }, undefined, {})).toBe(1);
  });

  it("reads how a machine is packed, and what it was started with, from the workers on it", () => {
    const threads = [
      worker("a", "m-1", {
        machine: "worker-1",
        packing: "shared",
        picks: { environment: "data", size: "large" },
      }),
      worker("b", "m-1", { machine: "worker-1", packing: "named", picks: { size: "small" } }),
      worker("c", "m-2", { machine: "worker-2", packing: "exclusive" }),
      worker("d", "m-3", { machine: "worker-3" }),
    ];
    expect(packingOn(threads, "m-1")).toBe("shared");
    expect(packingOn(threads, "m-2")).toBe("exclusive");
    expect(packingOn(threads, "m-3")).toBeUndefined();
    expect(picksOn(threads, "m-1")).toEqual({ environment: "data", size: "large" });
    expect(picksMismatch({ environment: "data" }, picksOn(threads, "m-1"))).toBeUndefined();
    expect(picksMismatch({ environment: "web" }, picksOn(threads, "m-1"))).toMatch(
      /environment web/,
    );
    expect(picksMismatch({ architecture: "amd64" }, picksOn(threads, "m-1"))).toMatch(
      /no architecture named/,
    );
    // Nothing says what the machine was started with: nothing is refused on its account.
    expect(picksMismatch({ environment: "web" }, picksOn(threads, "m-3"))).toBeUndefined();
  });

  it("holds a spawn's seat until it is let go or its time is up", () => {
    let now = 1_000;
    const holds = makeSeatHolds(() => now);
    holds.hold("worker-1", "s1");
    holds.hold("worker-1", "s2", 5_000);
    expect(holds.on("worker-1")).toEqual(["s1", "s2"]);
    holds.release("worker-1", "s1");
    expect(holds.on("worker-1")).toEqual(["s2"]);
    now += 5_000;
    expect(holds.on("worker-1")).toEqual([]);
    expect(holds.machines()).toEqual([]);
  });
});

describe("a worker packed onto a hosted machine", () => {
  it.effect("fills one shared machine from a burst of spawns, instead of starting several", () =>
    Effect.gen(function* () {
      const { spawn, startsOf, attachesOf } = yield* setup();
      // Three resolve before any of them goes ahead, as tool calls sent together do.
      const planned = [
        yield* spawn({ shared: true }),
        yield* spawn({ shared: true }),
        yield* spawn({ shared: true }),
      ];
      expect(new Set(planned.map((each) => each?.name)).size).toBe(1);
      for (const each of planned) expect(Exit.isSuccess((yield* prepare(each!)).ready)).toBe(true);
      expect(startsOf()).toHaveLength(1);
      expect(startsOf()[0]?.body["sharing"]).toEqual({ mode: "shared" });
      expect(attachesOf()).toHaveLength(3);
      expect(planned[0]?.placement).toMatchObject({ packing: "shared", shared: true });
      expect(new Set(planned.map((each) => each?.placement.seat)).size).toBe(3);
    }).pipe(Effect.scoped),
  );

  it.effect("starts another shared machine once the first is at its cap", () =>
    Effect.gen(function* () {
      const { spawn } = yield* setup({ cap: 2 });
      const names = [];
      for (let each = 0; each < 5; each += 1) names.push((yield* spawn({ shared: true }))?.name);
      // Two a machine: the fifth spawn opens the third.
      expect(names[0]).toBe(names[1]);
      expect(names[2]).toBe(names[3]);
      expect(new Set(names).size).toBe(3);
    }).pipe(Effect.scoped),
  );

  it.effect("joins a shared machine its workers are on, and counts them against the cap", () =>
    Effect.gen(function* () {
      const placement = { machine: "worker-00000000aa", packing: "shared" as const };
      let threads = [worker("a", "m-worker-00000000aa", placement)];
      const { spawn, online, startsOf } = yield* setup({ cap: 2, threads: () => threads });
      online.set("worker-00000000aa", { id: "m-worker-00000000aa", name: "worker-00000000aa" });
      const joined = yield* spawn({ shared: true });
      expect(joined?.name).toBe("worker-00000000aa");
      const { close } = yield* prepare(joined!);
      // Its worker is made, with the seat its spawn was admitted with. With two workers on it,
      // the machine is full: the next goes to a new one.
      threads = [...threads, worker("b", "m-worker-00000000aa", joined!.placement)];
      yield* close;
      const next = yield* spawn({ shared: true });
      expect(next?.name).not.toBe("worker-00000000aa");
      expect(Exit.isSuccess((yield* prepare(next!)).ready)).toBe(true);
      expect(startsOf()).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a spawn off a shared machine started with other picks", () =>
    Effect.gen(function* () {
      const threads = [
        worker("a", "m-worker-00000000aa", {
          machine: "worker-00000000aa",
          packing: "shared",
          picks: { environment: "data" },
        }),
      ];
      const { spawn, online } = yield* setup({ threads: () => threads });
      online.set("worker-00000000aa", { id: "m-worker-00000000aa", name: "worker-00000000aa" });
      expect((yield* spawn({ shared: true }))?.name).not.toBe("worker-00000000aa");
      expect((yield* spawn({ shared: true, environment: "Data" }))?.name).toBe("worker-00000000aa");
    }).pipe(Effect.scoped),
  );

  it.effect("lets the workspace lower the cap, never raise it", () =>
    Effect.gen(function* () {
      const lowered = yield* setup({ cap: 4, charter: { workersPerMachine: 1 } });
      expect((yield* lowered.spawn({ shared: true }))?.name).not.toBe(
        (yield* lowered.spawn({ shared: true }))?.name,
      );
      const raised = yield* setup({ cap: 1, charter: { workersPerMachine: 8 } });
      expect((yield* raised.spawn({ shared: true }))?.name).not.toBe(
        (yield* raised.spawn({ shared: true }))?.name,
      );
    }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a named machine that is full, exclusive, another's, or not what is asked",
    () =>
      Effect.gen(function* () {
        const name = "worker-00000000aa";
        const on = (placement: NonNullable<Thread["spawnedBy"]>["placement"], more = {}) =>
          worker("a", `m-${name}`, placement, more);
        const refusal = (threads: Thread[], sandbox: WorkerSandbox, cap = 1) =>
          Effect.gen(function* () {
            const { spawn, online } = yield* setup({ cap, threads: () => threads });
            online.set(name, { id: `m-${name}`, name });
            const exit = yield* Effect.exit(spawn(sandbox));
            return Exit.isFailure(exit) ? String(exit.cause) : "placed";
          });
        expect(
          yield* refusal([on({ machine: name, packing: "own" })], { shareWith: name }),
        ).toMatch(/is for 1 worker and has 1/);
        expect(
          yield* refusal([on({ machine: name, packing: "exclusive" })], { shareWith: name }, 4),
        ).toMatch(/never shared/);
        expect(
          yield* refusal(
            [on({ machine: name }, { spawnedBy: { threadId: "t-other", feature: "f" } })],
            { shareWith: name },
            4,
          ),
        ).toMatch(/isn't yours to place a worker on/);
        expect(
          yield* refusal(
            [on({ machine: name, packing: "own", picks: { environment: "data" } })],
            { shareWith: name, environment: "workspace" },
            4,
          ),
        ).toMatch(/isn't what this worker asks for/);
        // Named with nothing picked, it is taken as it is.
        expect(
          yield* refusal([on({ machine: name, packing: "own" })], { shareWith: name }, 4),
        ).toBe("placed");
      }).pipe(Effect.scoped),
  );

  it.effect("says which environment a worker placed by name is meant for: the machine's own", () =>
    Effect.gen(function* () {
      const name = "worker-00000000aa";
      const threads = [
        worker("a", `m-${name}`, { machine: name, packing: "own", picks: { environment: "data" } }),
      ];
      const { spawn, online, attachesOf } = yield* setup({ threads: () => threads });
      online.set(name, { id: `m-${name}`, name });
      // Named with no environment, the worker takes the machine as it is, and says so: a
      // provider never has to guess which environment it was meant for.
      yield* prepare((yield* spawn({ shareWith: name }))!);
      expect(attachesOf().at(-1)?.body["attach"]).toMatchObject({ environment: "data" });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "takes the provider's refusal of a seat as the last word, and gives the machine back",
    () =>
      Effect.gen(function* () {
        const { spawn, calls } = yield* setup({ refuseSeat: "other_orchestrator" });
        const planned = yield* spawn({ own: true });
        const { ready, close } = yield* prepare(planned!);
        expect(Exit.isFailure(ready) && String(ready.cause)).toMatch(
          /another orchestrator's workers/,
        );
        // The machine this try started holds nobody: it is stopped, not left running.
        expect(calls.some((each) => each.call === "stop")).toBe(true);
        yield* close;
      }).pipe(Effect.scoped),
  );

  it.effect("gives up a seat whose worker never came to be, and keeps one whose worker did", () =>
    Effect.gen(function* () {
      let threads: Thread[] = [];
      const { spawn, seated } = yield* setup({ threads: () => threads });
      const lost = yield* spawn({ own: true }, "Lost");
      const first = yield* prepare(lost!);
      expect(seated.get(lost!.name)).toEqual([lost!.placement.seat]);
      // The spawn failed after its seat was taken: no worker carries it.
      yield* first.close;
      expect(seated.get(lost!.name)).toEqual([]);

      const kept = yield* spawn({ own: true }, "Kept");
      const second = yield* prepare(kept!);
      threads = [worker("k", `m-${kept!.name}`, kept!.placement)];
      yield* second.close;
      expect(seated.get(kept!.name)).toEqual([kept!.placement.seat]);
    }).pipe(Effect.scoped),
  );

  it.effect("says a machine of its own is exclusive only when asked", () =>
    Effect.gen(function* () {
      const { spawn, startsOf } = yield* setup();
      const open = yield* spawn({ own: true }, "Open");
      const closed = yield* spawn({ own: true, exclusive: true }, "Closed");
      yield* prepare(open!);
      yield* prepare(closed!);
      expect(startsOf().map((each) => each.body["sharing"])).toEqual([
        { mode: "own" },
        { mode: "exclusive" },
      ]);
      expect(open?.placement.packing).toBe("own");
      expect(closed?.placement.packing).toBe("exclusive");
      const exit = yield* Effect.exit(spawn({ shared: true, exclusive: true }));
      expect(Exit.isFailure(exit) && String(exit.cause)).toMatch(/machine of its own/);
    }).pipe(Effect.scoped),
  );

  it.effect("asks a provider that keeps no seats for none, and sends it no new field", () =>
    Effect.gen(function* () {
      const { spawn, calls, startsOf } = yield* setup({ seats: false });
      const planned = yield* spawn({ shared: true });
      expect(Exit.isSuccess((yield* prepare(planned!)).ready)).toBe(true);
      expect(startsOf()[0]?.body).not.toHaveProperty("sharing");
      expect(calls.some((each) => each.call === "workers" || each.call === "machines")).toBe(false);
      expect(planned?.placement).toMatchObject({ packing: "shared" });
      // Its seat is this Gram's own name for its place, told to no provider that keeps none.
      expect(planned?.placement.seat).toBeDefined();
      // Its own cap still holds: four to a machine, then another.
      const names = new Set([planned?.name]);
      for (let each = 0; each < 4; each += 1) names.add((yield* spawn({ shared: true }))?.name);
      expect(names.size).toBe(2);
    }).pipe(Effect.scoped),
  );
});

describe("a machine named for a worker, with no way round its checks", () => {
  const name = "worker-00000000aa";
  const input = { title: "Named", feature: "f", project: "shop", machine: name };

  it.effect("holds `machine` naming a workers' machine to what `shareWith` is held to", () =>
    Effect.gen(function* () {
      const refusal = (threads: Thread[]) =>
        Effect.gen(function* () {
          const { plan, online } = yield* setup({ threads: () => threads });
          online.set(name, { id: `m-${name}`, name });
          const exit = yield* Effect.exit(plan(CALLER, input, undefined));
          return Exit.isFailure(exit) ? String(exit.cause) : exit.value;
        });
      // Another orchestrator's machine, with no worker of the caller's on it.
      expect(
        yield* refusal([
          worker("b", `m-${name}`, { machine: name, packing: "exclusive" }, {
            spawnedBy: { threadId: "t-other", feature: "f" },
          } as never),
        ]),
      ).toMatch(/isn't yours to place a worker on/);
      // The caller's own exclusive machine: never shared, by this door either.
      expect(
        yield* refusal([worker("a", `m-${name}`, { machine: name, packing: "exclusive" })]),
      ).toMatch(/never shared/);
      // Its own machine with room: placed as a named share, with a seat.
      expect(
        yield* refusal([worker("a", `m-${name}`, { machine: name, packing: "own" })]),
      ).toMatchObject({ name, placement: { packing: "named" } });
      // A machine that isn't a workers' machine is not the planner's: placed as before.
      const { plan } = yield* setup();
      expect(yield* plan(CALLER, { ...input, machine: "build-box" }, undefined)).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("decides again as the spawn goes ahead, after any approval", () =>
    Effect.gen(function* () {
      const placement = { machine: name, packing: "shared" as const };
      const charter = { workersPerMachine: 2 };
      const { spawn, online } = yield* setup({
        charter,
        threads: () => [worker("a", `m-${name}`, placement)],
      });
      online.set(name, { id: `m-${name}`, name });
      const planned = yield* spawn({ shareWith: name });
      // While its approval card is open, the workspace lowers how many a machine carries.
      charter.workersPerMachine = 1;
      const { ready, close } = yield* prepare(planned!);
      expect(Exit.isFailure(ready) && String(ready.cause)).toMatch(/is for 1 worker and has 1/);
      yield* close;
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a spawn's seat known to the release pass until its try is over", () =>
    Effect.gen(function* () {
      const { spawn } = yield* setup();
      const planned = yield* spawn({ own: true });
      const seat = planned!.placement.seat!;
      // No thread is on the machine yet: only this says a worker is on its way there.
      expect(reservedSeats(planned!.name)).toContain(seat);
      const spawning = spawningOn({
        machines: { get: (id: string) => (id === "m" ? { name: planned!.name } : undefined) },
      });
      expect([spawning("m"), spawning("gone")]).toEqual([true, false]);
      expect([...withReserved({ live: new Set(), any: false }, [seat]).live]).toEqual([seat]);
      const { close } = yield* prepare(planned!);
      expect(reservedSeats(planned!.name)).toContain(seat);
      yield* close;
      expect(reservedSeats(planned!.name)).not.toContain(seat);
    }).pipe(Effect.scoped),
  );
});

/** A planner whose first spawn, under one project, feature and title, has its worker placed. */
const titled = (sandbox: WorkerSandbox, options: Parameters<typeof setup>[0] = {}) =>
  Effect.gen(function* () {
    let threads: Thread[] = [];
    const made = yield* setup({ ...options, threads: () => threads });
    const first = yield* made.spawn(sandbox, "Same title");
    expect(Exit.isSuccess((yield* prepare(first!)).ready)).toBe(true);
    threads = [worker("a", `m-${first!.name}`, first!.placement)];
    return { ...made, first: first! };
  });

describe("one decision for every way onto a workers' machine", () => {
  const name = "worker-00000000aa";
  const id = `m-${name}`;
  const OTHER = "t-other" as ThreadId;

  it.effect("takes no other spelling of a workers' machine's name for the machine", () =>
    Effect.gen(function* () {
      // Another orchestrator's exclusive machine, with its worker on it.
      const threads = [
        worker(
          "b",
          id,
          { machine: name, packing: "exclusive" },
          {
            spawnedBy: { threadId: OTHER, feature: "f", placement: { machine: name } },
          },
        ),
      ];
      const { plan, online, claims, calls } = yield* setup({ threads: () => threads });
      online.set(name, { id, name });
      claims.claim(name, { orchestrator: OTHER, mode: "exclusive", picks: {}, at: 1 });
      const input = { title: "Named", feature: "f", project: "shop" };
      // Its exact name and its id both come to the one decision, which refuses.
      for (const machine of [name, id])
        expect(failure(yield* Effect.exit(plan(CALLER, { ...input, machine }, undefined)))).toMatch(
          /isn't yours to place a worker on/,
        );
      // Any other spelling names no machine at all: the planner has none to place on, and the
      // spawn's own lookup (the same resolver) refuses it as unknown.
      for (const machine of [name.toUpperCase(), id.toUpperCase(), ` ${name}x`]) {
        expect(yield* plan(CALLER, { ...input, machine }, undefined)).toBeUndefined();
        expect(
          machineNamedIn([{ id: HostId.make(id), name, onDemand: "worker" }], machine),
        ).toMatchObject({
          kind: "refused",
          code: "unknown_machine",
        });
      }
      // Whatever led a spawn to the machine, making the worker's folder there is decided again:
      // a spawn that comes with no plan of its own is a worker named there, held to the same.
      expect(failure(yield* Effect.exit(plan.admission.confirm(CALLER, id, undefined)))).toMatch(
        /isn't yours to place a worker on/,
      );
      expect(calls.some((each) => each.call === "workers")).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("gives a machine of its own to one worker: never one that carries another", () =>
    Effect.gen(function* () {
      // An exclusive spawn that works out the same name is not put on the first's ordinary one.
      const own = yield* titled({ own: true });
      expect(
        failure(yield* Effect.exit(own.spawn({ own: true, exclusive: true }, "Same title"))),
      ).toMatch(/can't become one worker's alone/);
      // The other way round, on a provider that keeps no seats: the exclusive worker gets no
      // sibling.
      const exclusive = yield* titled({ own: true, exclusive: true }, { seats: false });
      expect(failure(yield* Effect.exit(exclusive.spawn({ own: true }, "Same title")))).toMatch(
        /never shared/,
      );
      // Two ordinary ones: the second isn't given the first's machine as its own, cap or no cap.
      for (const cap of [1, 4]) {
        const twice = yield* titled({ own: true }, { cap });
        expect(failure(yield* Effect.exit(twice.spawn({ own: true }, "Same title")))).toMatch(
          /isn't given it as its own/,
        );
        expect(twice.startsOf()).toHaveLength(1);
        // Named outright, it is a worker placed there by choice, counted against the cap.
        expect(failure(yield* Effect.exit(twice.spawn({ shareWith: twice.first.name })))).toMatch(
          cap === 1 ? /is for 1 worker and has 1/ : /placed/,
        );
      }
      // The folder's making decides it too, for a spawn that reaches it by another road.
      expect(
        failure(
          yield* Effect.exit(
            own.plan.admission.confirm(CALLER, `m-${own.first.name}`, {
              machine: own.first.name,
              packing: "own",
            }),
          ),
        ),
      ).toMatch(/isn't given it as its own/);
    }).pipe(Effect.scoped),
  );

  it.effect("lets a retry of one request back to its own machine, and its worker's seat", () =>
    Effect.gen(function* () {
      let threads: Thread[] = [];
      const { plan, attachesOf } = yield* setup({ threads: () => threads });
      const input = { title: "Once", feature: "f", project: "shop", clientRequestId: "once-1" };
      const first = yield* plan(CALLER, input, { own: true, exclusive: true });
      // A retry that comes while the first try still places holds the same place, not another.
      const meanwhile = yield* plan(CALLER, input, { own: true, exclusive: true });
      expect(meanwhile?.placement.seat).toBe(first?.placement.seat);
      expect(Exit.isSuccess((yield* prepare(first!)).ready)).toBe(true);
      threads = [worker("a", `m-${first!.name}`, first!.placement)];
      // And one that comes once the worker exists: the worker is not in its own way.
      const retry = yield* plan(CALLER, input, { own: true, exclusive: true });
      expect(retry?.name).toBe(first?.name);
      expect(Exit.isSuccess((yield* prepare(retry!)).ready)).toBe(true);
      const seats = attachesOf().map((each) => (each.body["attach"] as { worker: string }).worker);
      expect(new Set(seats)).toEqual(new Set([first!.placement.seat]));
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a machine its orchestrator's when one of its workers is taken on", () =>
    Effect.gen(function* () {
      const placement = { machine: name, packing: "own" as const, seat: "s-a" };
      let threads = [worker("a", id, placement)];
      const { plan, online, claims } = yield* setup({ threads: () => threads });
      online.set(name, { id, name });
      const input = { title: "Next", feature: "f", project: "shop" };
      // With another of the first orchestrator's workers there, it isn't taken on by another:
      // the adoption itself would put two orchestrators' workers on one machine.
      threads = [...threads, worker("a2", id, { machine: name, packing: "named" })];
      expect(
        failure(
          yield* Effect.exit(plan.admission.adopting(threads[0]!, OTHER, threads[0]!.checkout)),
        ),
      ).toMatch(/shared within one orchestrator only/);
      // Alone there, it may be. The machine's claim was written down as it changed hands.
      threads = [threads[0]!];
      expect(
        yield* plan.admission.adopting(threads[0]!, OTHER, threads[0]!.checkout),
      ).toBeUndefined();
      expect(claims.get(name)?.orchestrator).toBe(CALLER);
      // As the adoption leaves it: the other orchestrator's worker, with no placement of its own.
      threads = [worker("a", id, undefined, { spawnedBy: { threadId: OTHER, feature: "f" } })];
      // Its new orchestrator places nothing beside it: the machine isn't that orchestrator's.
      for (const sandbox of [{ shareWith: name }, { shareWith: "a" }])
        expect(failure(yield* Effect.exit(plan(OTHER, input, sandbox)))).toMatch(
          /isn't yours to place a worker on|is not one of your workers/,
        );
      expect(
        failure(yield* Effect.exit(plan(OTHER, { ...input, machine: name }, undefined))),
      ).toMatch(/isn't yours to place a worker on/);
      // Nor does the one it was started for, while another's worker is on it.
      expect(failure(yield* Effect.exit(plan(CALLER, input, { shareWith: name })))).toMatch(
        /carries another orchestrator's worker/,
      );
      // Taken back by the machine's own orchestrator, it is placed as any worker named there.
      expect(
        failure(
          yield* Effect.exit(plan.admission.adopting(threads[0]!, CALLER, threads[0]!.checkout)),
        ),
      ).toBe("placed");
      // A thread is never moved onto a workers' machine by being taken on.
      const elsewhere = worker("e", "m-elsewhere", undefined);
      expect(
        failure(
          yield* Effect.exit(
            plan.admission.adopting(elsewhere, CALLER, {
              ...elsewhere.checkout,
              hostId: id,
            } as never),
          ),
        ),
      ).toMatch(/isn't moved onto one/);
    }).pipe(Effect.scoped),
  );

  it.effect("packs into a resting worker's place, and never one with something still pending", () =>
    Effect.gen(function* () {
      const placement = { machine: name, packing: "shared" as const };
      // With a cap of two: A's work is over, B keeps the machine at work.
      const threads = [worker("a", id, placement), worker("b", id, placement)];
      let a: Record<string, unknown> = { ...DONE, threadId: "a", wakes: [{ kind: "time" }] };
      const { plan: made, online } = yield* setup({
        cap: 2,
        threads: () => threads,
        ledger: () => [{ workers: [a] }],
      });
      online.set(name, { id, name });
      const input = { title: "C", feature: "f", project: "shop" };
      // A wake is pending for A: it is still at work, so C is not packed into its place.
      expect(failure(yield* Effect.exit(made(CALLER, input, { shareWith: name })))).toMatch(
        /is for 2 workers and has 2/,
      );
      expect((yield* made(CALLER, input, { shared: true }))?.name).not.toBe(name);
      // Done with nothing pending, A rests: its place is free, in the pool as by name.
      a = { ...DONE, threadId: "a" };
      expect((yield* made(CALLER, input, { shared: true }))?.name).toBe(name);
    }).pipe(Effect.scoped),
  );
});

describe("packing machines tightly", () => {
  const name = "worker-00000000ab";
  const id = `m-${name}`;
  const placement = (seat: string) => ({ machine: name, packing: "shared" as const, seat });

  it.effect("gives up archived workers' seats as the next worker takes one, in one call", () =>
    Effect.gen(function* () {
      // Four seats at the provider, two of them archived workers' it has not let go of yet.
      const threads = [
        worker("a", id, placement("sa")),
        worker("b", id, placement("sb")),
        worker("c", id, placement("sc"), { parked: true }),
        worker("d", id, placement("sd"), { parked: true, title: "Worker d mid-turn" }),
        worker("e", id, placement("se"), { parked: true }),
      ];
      const { spawn, online, seated, attachesOf } = yield* setup({ threads: () => threads });
      online.set(name, { id, name });
      seated.set(name, ["sa", "sb", "sc", "sd", "se"].slice(0, 4));
      const planned = yield* spawn({ shareWith: name });
      expect(Exit.isSuccess((yield* prepare(planned!)).ready)).toBe(true);
      // C's seat goes in the same call; D, archived mid-turn, keeps its place until that ends.
      expect(attachesOf().at(-1)?.body["detach"]).toEqual(["sc", "se"]);
      expect(seated.get(name)).toEqual(["sa", "sb", "sd", planned!.placement.seat]);
    }).pipe(Effect.scoped),
  );

  it.effect("gives up a resting worker's seat, and keeps one with something pending", () =>
    Effect.gen(function* () {
      const threads = [worker("a", id, placement("sa")), worker("r", id, placement("sr"))];
      const { spawn, online, seated } = yield* setup({
        cap: 2,
        threads: () => threads,
        ledger: () => [{ workers: [{ ...DONE, threadId: "r" }] }],
      });
      online.set(name, { id, name });
      seated.set(name, ["sa", "sr"]);
      const planned = yield* spawn({ shared: true });
      expect(planned?.name).toBe(name);
      expect(Exit.isSuccess((yield* prepare(planned!)).ready)).toBe(true);
      expect(seated.get(name)).toEqual(["sa", planned!.placement.seat]);
    }).pipe(Effect.scoped),
  );

  it.effect("passes over a shared machine its provider says is full, and starts a new one", () =>
    Effect.gen(function* () {
      // The provider holds a seat here that is no worker's this Gram knows of.
      const threads = [worker("a", id, placement("sa"))];
      const { spawn, online, seated, startsOf } = yield* setup({ cap: 2, threads: () => threads });
      online.set(name, { id, name });
      seated.set(name, ["sa", "s-unknown"]);
      const planned = yield* spawn({ shared: true });
      expect(planned?.name).not.toBe(name);
      expect(Exit.isSuccess((yield* prepare(planned!)).ready)).toBe(true);
      expect(startsOf()).toHaveLength(1);
      expect(planned?.placement).toMatchObject({ packing: "shared" });
    }).pipe(Effect.scoped),
  );

  it.effect("says which machines have room when the one named has none", () =>
    Effect.gen(function* () {
      const other = "worker-00000000ac";
      const otherId = `m-${other}`;
      const threads = [
        worker("a", id, placement("sa")),
        worker("b", id, placement("sb")),
        worker("c", otherId, { machine: other, packing: "shared", seat: "sc" }),
      ];
      const { spawn, online, seated } = yield* setup({ cap: 2, threads: () => threads });
      online.set(name, { id, name });
      online.set(other, { id: otherId, name: other });
      expect(failure(yield* Effect.exit(spawn({ shareWith: name })))).toMatch(
        /is for 2 workers and has 2 .*Machines with room: worker-00000000ac \(1 free\)/,
      );
      // Full at its provider only: the refusal as its seat is asked says the same.
      threads.splice(1, 1);
      seated.set(name, ["sa", "s-unknown"]);
      const planned = yield* spawn({ shareWith: name });
      const { ready } = yield* prepare(planned!);
      expect(failure(ready)).toMatch(
        /it takes no more workers.*Machines with room: worker-00000000ac \(1 free\)/,
      );
      // With no room anywhere, it says a shared spawn starts a new machine.
      seated.set(other, ["sc", "s-unknown"]);
      const last = yield* prepare((yield* spawn({ shareWith: other }))!);
      expect(failure(last.ready)).toMatch(
        /None of your other machines has room: sandbox: \{"shared": true\} starts a new shared one/,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("shows each machine's free slots as a spawn finds them", () =>
    Effect.gen(function* () {
      const shown = "worker-00000000ad";
      const at = (seat: string) => ({ machine: shown, packing: "shared" as const, seat });
      const threads = [
        worker("a", `m-${shown}`, at("sa")),
        worker("r", `m-${shown}`, at("sr")),
        worker("q", `m-${shown}`, at("sq")),
        worker("p", `m-${shown}`, at("sp"), { parked: true }),
      ];
      const { online, seated, deps, claims } = yield* setup({
        cap: 4,
        threads: () => threads,
        ledger: () => [
          {
            workers: [
              { ...DONE, threadId: "r" },
              { ...DONE, threadId: "q" },
            ],
          },
        ],
      });
      online.set(shown, { id: `m-${shown}`, name: shown });
      claims.claim(shown, { orchestrator: CALLER, mode: "shared", picks: {}, seats: true, at: 1 });
      // The provider still holds the archived worker's seat, and one that is nobody's here.
      seated.set(shown, ["sa", "sq", "sp", "s-unknown"]);
      const tools = yield* makeWorkerMachineTools({
        sandbox: { ...deps, claims },
        runtimes: {
          status: () => Effect.succeed("idle" as const),
          sendNotice: () => Effect.die("no notice is sent here"),
        },
        fallbackWake: NO_WAKES,
      });
      const view = tools.find((each) => each.descriptor.name === "worker_machines")!;
      const seen = (yield* view.handle(CALLER, {}, { carded: false })) as {
        machines: ReadonlyArray<{ name: string; cap?: number; room?: number }>;
      };
      // A counts, R and Q rest, P is archived; the unknown seat takes room all the same.
      expect(seen.machines.find((each) => each.name === shown)).toMatchObject({ cap: 4, room: 2 });
    }).pipe(Effect.scoped),
  );
});

describe("what worker_machines lists, and what it says of each", () => {
  const offline = { offlineFor: 60_000 };

  it.effect("drops a stopped, empty machine at once, and keeps one with work on it", () =>
    Effect.gen(function* () {
      const [done, live, seated, aside, empty] = [
        "worker-00000000b1",
        "worker-00000000b2",
        "worker-00000000b3",
        "worker-00000000b4",
        "worker-00000000b5",
      ];
      const threads = [
        worker("f", `m-${done}`, sharedOn(done, "sf")),
        worker("l", `m-${live}`, sharedOn(live, "sl")),
        worker("g", `m-${aside}`, sharedOn(aside, "sg")),
      ];
      const { deps, seated: seats } = yield* setup({
        threads: () => threads,
        ledger: () => [
          {
            workers: [
              { ...DONE, threadId: "f" },
              { ...DONE, threadId: "g" },
            ],
          },
        ],
      });
      // The provider still holds a seat on one stopped machine nobody here is on.
      seats.set(seated, ["s-other"]);
      const tools = yield* makeWorkerMachineTools({
        sandbox: {
          ...deps,
          joined: () =>
            [
              joinedWorkerMachine(done, offline),
              joinedWorkerMachine(live, offline),
              joinedWorkerMachine(seated, offline),
              joinedWorkerMachine(aside, { onlineSince: 1 }),
              joinedWorkerMachine(empty, offline),
            ] as never,
        },
        runtimes: {
          status: () => Effect.succeed("idle" as const),
          sendNotice: () => Effect.die("no notice is sent here"),
        },
        fallbackWake: NO_WAKES,
        setAside: (id) => id === `m-${aside}`,
      });
      const view = tools.find((each) => each.descriptor.name === "worker_machines")!;
      const seen = (yield* view.handle(CALLER, {}, { carded: false })) as {
        machines: ReadonlyArray<{ name: string }>;
      };
      // Offline for a minute with only a finished worker on it, or none: not listed. A live
      // worker, or a seat its provider holds, keeps a stopped machine listed; one set aside goes.
      expect(seen.machines.map((each) => each.name).toSorted()).toEqual([live, seated]);
    }).pipe(Effect.scoped),
  );

  it.effect("shows a machine's use and pressure as its provider says them", () =>
    Effect.gen(function* () {
      const busy = "worker-00000000b6";
      const quiet = "worker-00000000b7";
      const unmeasured = "worker-00000000b8";
      const threads = [
        worker("a", `m-${busy}`, sharedOn(busy, "sa")),
        worker("b", `m-${quiet}`, sharedOn(quiet, "sb")),
        worker("c", `m-${unmeasured}`, sharedOn(unmeasured, "sc")),
      ];
      const usage = {
        cpu: 3.1,
        memoryGb: 6.5,
        memoryLimitGb: 8,
        at: "2026-11-29T09:00:00Z",
        room: false,
        pressure: { cpu: "2026-11-29T08:58:00Z", memory: "2026-11-29T08:50:00Z" },
      };
      const { deps, online, seated } = yield* setup({
        threads: () => threads,
        rows: {
          [busy]: { usage },
          [quiet]: { usage: { cpu: 0.1, memoryGb: 1.2, pressure: { cpu: null, memory: null } } },
        },
      });
      for (const [name, seat] of [
        [busy, "sa"],
        [quiet, "sb"],
        [unmeasured, "sc"],
      ] as const) {
        online.set(name, { id: `m-${name}`, name });
        seated.set(name, [seat]);
      }
      const tools = yield* makeWorkerMachineTools({
        sandbox: deps,
        runtimes: {
          status: () => Effect.succeed("idle" as const),
          sendNotice: () => Effect.die("no notice is sent here"),
        },
        fallbackWake: NO_WAKES,
      });
      const view = tools.find((each) => each.descriptor.name === "worker_machines")!;
      const seen = (yield* view.handle(CALLER, {}, { carded: false })) as {
        machines: ReadonlyArray<Record<string, unknown>>;
      };
      const of = (name: string) => seen.machines.find((each) => each["name"] === name);
      expect(of(busy)).toMatchObject({
        usage,
        pressure: "both",
        pressureSince: "2026-11-29T08:50:00Z",
      });
      expect(of(quiet)).toMatchObject({ pressure: "none" });
      expect(of(quiet)).not.toHaveProperty("pressureSince");
      // Not measured is said so, never shown as nothing in use.
      expect(of(unmeasured)).toMatchObject({ usage: "not measured" });
      expect(of(unmeasured)).not.toHaveProperty("pressure");
    }).pipe(Effect.scoped),
  );
});

describe("a shared machine its provider has no room on, though under its cap", () => {
  const name = "worker-00000000c1";
  const id = `m-${name}`;
  const there = [worker("a", id, sharedOn(name, "sa"))];

  it.effect("puts the worker on a new shared machine, asked for once", () =>
    Effect.gen(function* () {
      for (const reason of ["headroom", "unmeasured"]) {
        const { spawn, online, seated, startsOf, attachesOf } = yield* setup({
          threads: () => there,
          noHeadroom: { reason },
        });
        online.set(name, { id, name });
        seated.set(name, ["sa"]);
        const planned = yield* spawn({ shared: true });
        expect(planned?.name).toBe(name);
        const { ready } = yield* prepare(planned!);
        expect(Exit.isSuccess(ready)).toBe(true);
        const instead = Exit.isSuccess(ready)
          ? (ready.value as SandboxPrepared).instead
          : undefined;
        expect(instead?.name).toMatch(/^worker-/);
        expect(instead?.name).not.toBe(name);
        expect(instead?.placement).toMatchObject({
          machine: instead?.name,
          packing: "shared",
          seat: planned!.placement.seat,
        });
        expect(startsOf()).toHaveLength(1);
        expect(startsOf()[0]?.body["sharing"]).toEqual({ mode: "shared" });
        expect(attachesOf().map((each) => each.body["name"])).toEqual([name, instead?.name]);
        // Its seat is on the new machine only.
        expect(seated.get(name)).toEqual(["sa"]);
        expect(seated.get(instead!.name)).toEqual([planned!.placement.seat]);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("puts the worker on a new shared machine while the one planned is put to rest", () =>
    Effect.gen(function* () {
      const { spawn, online, seated, startsOf } = yield* setup({
        threads: () => there,
        pausing: name,
      });
      online.set(name, { id, name });
      seated.set(name, ["sa"]);
      const { ready } = yield* prepare((yield* spawn({ shared: true }))!);
      const instead = Exit.isSuccess(ready) ? (ready.value as SandboxPrepared).instead : undefined;
      expect(instead).toMatchObject({ refused: name, pausing: true });
      expect(startsOf().map((each) => each.body["name"])).toEqual([instead?.name]);
      expect(seated.get(name)).toEqual(["sa"]);
      // One that names the machine is refused, in words that say why.
      const named = yield* prepare((yield* spawn({ shareWith: name }))!);
      expect(failure(named.ready)).toContain("being put to rest");
    }).pipe(Effect.scoped),
  );

  it.effect("takes its seat on a stopped one first, then starts that one again", () =>
    Effect.gen(function* () {
      const { spawn, online, seated, calls, startsOf } = yield* setup({
        threads: () => there,
        stopped: name,
      });
      online.set(name, { id, name });
      seated.set(name, ["sa"]);
      const planned = yield* spawn({ shared: true });
      expect(planned?.name).toBe(name);
      expect(startsOf()).toEqual([]);
      const { ready } = yield* prepare(planned!);
      expect(Exit.isSuccess(ready) && (ready.value as SandboxPrepared).instead).toBeUndefined();
      expect(seated.get(name)).toEqual(["sa", planned!.placement.seat]);
      expect(startsOf().map((each) => each.body["name"])).toEqual([name]);
      const order = calls.map((each) => each.call).filter((each) => each !== "choices");
      expect(order.lastIndexOf("start")).toBeGreaterThan(order.indexOf("workers"));
    }).pipe(Effect.scoped),
  );

  it.effect("never asks for a second machine, should the new one refuse it too", () =>
    Effect.gen(function* () {
      const { spawn, online, seated, startsOf, attachesOf, calls } = yield* setup({
        threads: () => there,
        noHeadroom: { reason: "headroom", first: true },
      });
      online.set(name, { id, name });
      seated.set(name, ["sa"]);
      const { ready } = yield* prepare((yield* spawn({ shared: true }))!);
      // It says the planned machine had no room, and gives the new one back.
      expect(failure(ready)).toMatch(
        new RegExp(`${name} had no memory room .*No worker was placed on worker-`),
      );
      expect(startsOf()).toHaveLength(1);
      expect(attachesOf()).toHaveLength(2);
      const started = startsOf()[0]?.body["name"];
      expect(calls.filter((each) => each.call === "stop").map((each) => each.body["name"])).toEqual(
        [started],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("refuses as before when the provider gives no reason, or the machine was named", () =>
    Effect.gen(function* () {
      const old = yield* setup({ threads: () => there, noHeadroom: {} });
      old.online.set(name, { id, name });
      old.seated.set(name, ["sa"]);
      const { ready } = yield* prepare((yield* old.spawn({ shared: true }))!);
      expect(failure(ready)).toMatch(/it takes no more workers at its size/);
      expect(old.startsOf()).toHaveLength(0);
      // A machine named outright is the orchestrator's choice: no machine is started for it.
      const named = yield* setup({ threads: () => there, noHeadroom: { reason: "headroom" } });
      named.online.set(name, { id, name });
      named.seated.set(name, ["sa"]);
      const refused = yield* prepare((yield* named.spawn({ shareWith: name }))!);
      expect(failure(refused.ready)).toMatch(/takes no more workers/);
      expect(named.startsOf()).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.effect("puts two spawns refused together on one new machine", () =>
    Effect.gen(function* () {
      const { spawn, online, seated, startsOf } = yield* setup({
        threads: () => there,
        noHeadroom: { reason: "headroom", on: name },
      });
      online.set(name, { id, name });
      seated.set(name, ["sa"]);
      const planned = [yield* spawn({ shared: true }), yield* spawn({ shared: true })];
      expect(planned.map((each) => each?.name)).toEqual([name, name]);
      const ready = yield* Effect.all(
        planned.map((each) => prepare(each!)),
        { concurrency: "unbounded" },
      );
      const instead = ready.map(({ ready: each }) =>
        Exit.isSuccess(each) ? (each.value as SandboxPrepared).instead?.name : undefined,
      );
      expect(instead[0]).toMatch(/^worker-/);
      expect(instead[1]).toBe(instead[0]);
      expect(startsOf()).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("sends a retry of a request back to its worker, with no machine asked for", () =>
    Effect.gen(function* () {
      const other = "worker-00000000c2";
      const seat = requestSeat(CALLER, "req-1");
      const threads = [...there, worker("r", `m-${other}`, sharedOn(other, seat))];
      const { plan, online, seated, startsOf, attachesOf } = yield* setup({
        threads: () => threads,
        noHeadroom: { reason: "headroom" },
      });
      online.set(name, { id, name });
      online.set(other, { id: `m-${other}`, name: other });
      seated.set(name, ["sa"]);
      seated.set(other, [seat, "s2", "s3", "s4"]);
      const again = yield* plan(
        CALLER,
        { title: "Retried", feature: "f", project: "shop", clientRequestId: "req-1" },
        { shared: true },
      );
      expect(again?.name).toBe(other);
      expect(Exit.isSuccess((yield* prepare(again!)).ready)).toBe(true);
      expect(startsOf()).toHaveLength(0);
      expect(attachesOf()).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.effect("passes over a machine said to have no room, as a spawn plans", () =>
    Effect.gen(function* () {
      // Its provider's list says so.
      const listed = yield* setup({
        threads: () => there,
        rows: { [name]: { usage: { memoryGb: 6, room: false } } },
      });
      listed.online.set(name, { id, name });
      listed.seated.set(name, ["sa"]);
      expect((yield* listed.spawn({ shared: true }))?.name).not.toBe(name);
      // Unless that word is older than a reading stands.
      const stale = yield* setup({
        threads: () => there,
        rows: { [name]: { usage: { room: false, at: "2020-01-01T00:00:00Z" } } },
      });
      stale.online.set(name, { id, name });
      stale.seated.set(name, ["sa"]);
      expect((yield* stale.spawn({ shared: true }))?.name).toBe(name);
      // Or it refused a seat there for headroom a moment ago.
      const refused = yield* setup({ threads: () => there, noHeadroom: { reason: "headroom" } });
      refused.online.set(name, { id, name });
      refused.seated.set(name, ["sa"]);
      const first = yield* refused.spawn({ shared: true });
      expect(Exit.isSuccess((yield* prepare(first!)).ready)).toBe(true);
      const next = yield* refused.spawn({ shared: true });
      expect(next?.name).not.toBe(name);
    }).pipe(Effect.scoped),
  );
});

describe("round 4: the same decision on every road, and nothing counted twice", () => {
  const name = "worker-00000000fe";
  const id = `m-${name}`;
  const input = { title: "Next", feature: "f", project: "shop" };

  it.effect("admits the first spawn onto its own machine where the provider keeps no seats", () =>
    Effect.gen(function* () {
      for (const sandbox of [{ own: true }, { own: true, exclusive: true }]) {
        let threads: Thread[] = [];
        const { spawn, plan, calls } = yield* setup({ seats: false, threads: () => threads });
        const planned = yield* spawn(sandbox);
        expect(Exit.isSuccess((yield* prepare(planned!)).ready)).toBe(true);
        // As the worker's folder is made, the spawn is decided again with its own seat, which
        // its placement carries: its own reservation is not another worker.
        const made = yield* Effect.exit(
          plan.admission.confirm(CALLER, `m-${planned!.name}`, planned!.placement),
        );
        expect(failure(made)).toBe("placed");
        expect(Exit.isSuccess(made) && made.value?.seat).toBe(planned!.placement.seat);
        // With its worker made, the reservation and the worker are one place, not two.
        threads = [worker("a", `m-${planned!.name}`, planned!.placement)];
        expect(failure(yield* Effect.exit(spawn({ shareWith: planned!.name })))).toMatch(
          sandbox.exclusive === true ? /never shared/ : /placed/,
        );
        expect(calls.some((each) => each.call === "workers" || each.call === "machines")).toBe(
          false,
        );
      }
    }).pipe(Effect.scoped),
  );

  it.effect("keeps an exclusive machine its first worker's once it stands empty", () =>
    Effect.gen(function* () {
      let threads: Thread[] = [];
      const made = yield* setup({ threads: () => threads });
      const first = yield* made.spawn({ own: true, exclusive: true }, "Same title");
      expect(Exit.isSuccess((yield* prepare(first!)).ready)).toBe(true);
      expect(made.claims.get(first!.name)).toMatchObject({ seat: first!.placement.seat });
      // Its worker is archived: nobody is on the machine now.
      threads = [worker("a", `m-${first!.name}`, first!.placement, { parked: true })];
      // Another exclusive spawn that works out the same name does not come to its disk.
      expect(
        failure(yield* Effect.exit(made.spawn({ own: true, exclusive: true }, "Same title"))),
      ).toMatch(/never shared/);
      const another = { machine: first!.name, packing: "exclusive" as const, seat: "another" };
      expect(
        failure(
          yield* Effect.exit(made.plan.admission.confirm(CALLER, `m-${first!.name}`, another)),
        ),
      ).toMatch(/never shared/);
      // The worker it was asked for comes back to it.
      expect(yield* made.plan.admission.reviving(threads[0]!)).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("decides an archived worker's return like any placement", () =>
    Effect.gen(function* () {
      const placement = (seat: string) => ({ machine: name, packing: "shared" as const, seat });
      // Cap two. A was archived, and C was packed beside B in the place A gave up.
      const a = worker("a", id, placement("sa"), { parked: true });
      let threads = [a, worker("b", id, placement("sb")), worker("c", id, placement("sc"))];
      const { plan, online, claims } = yield* setup({ cap: 2, threads: () => threads });
      online.set(name, { id, name });
      expect(yield* plan.admission.reviving(a)).toMatch(/is for 2 workers and has 2/);
      // With C archived in turn there is room, and A's place is held from the decision on:
      // a spawn that comes before A's thread is stored as unarchived finds the machine full.
      threads = [a, threads[1]!, { ...threads[2]!, parked: true }];
      expect(yield* plan.admission.reviving(a)).toBeUndefined();
      expect(failure(yield* Effect.exit(plan(CALLER, input, { shareWith: name })))).toMatch(
        /is for 2 workers and has 2/,
      );
      // A thread that is no orchestrator's any more comes back only to a machine nobody is on.
      const detached = { ...a, spawnedBy: undefined } as never as Thread;
      expect(yield* plan.admission.reviving(detached)).toMatch(
        /shared within one orchestrator only/,
      );
      expect(claims.get(name)?.orchestrator).toBe(CALLER);
      // Archived while its turn still runs, a worker keeps its place until that ends.
      const busy = "worker-00000000fb";
      const there = (title: string) => [
        worker("b", `m-${busy}`, { ...placement("sb"), machine: busy }, { parked: true, title }),
        worker("c", `m-${busy}`, { ...placement("sc"), machine: busy }),
      ];
      for (const [title, outcome] of [
        ["Worker b, mid-turn", /is for 2 workers and has 2/],
        ["Worker b", /placed/],
      ] as const) {
        const made = yield* setup({ cap: 2, threads: () => there(title) });
        made.online.set(busy, { id: `m-${busy}`, name: busy });
        expect(failure(yield* Effect.exit(made.spawn({ shareWith: busy })))).toMatch(outcome);
      }
      // A thread on no workers' machine is none of this.
      expect(yield* plan.admission.reviving(worker("e", "m-elsewhere", undefined))).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("waits out a release on its way on every road to the machine", () =>
    Effect.gen(function* () {
      type Planner = Effect.Success<ReturnType<typeof setup>>["plan"];
      const roads: Record<
        string,
        (plan: Planner, machine: string, archived: Thread) => Effect.Effect<unknown, unknown>
      > = {
        "the folder's making, with no plan": (plan, machine) =>
          plan.admission.confirm(CALLER, `m-${machine}`, undefined),
        "a spawn that names the machine": (plan, machine) =>
          plan(CALLER, input, { shareWith: machine }),
        "a spawn by `machine`": (plan, machine) => plan(CALLER, { ...input, machine }, undefined),
        "an archived worker's return": (plan, _machine, archived) =>
          plan.admission.reviving(archived),
      };
      for (const [index, [road, placing]] of Object.entries(roads).entries()) {
        // A machine of its own a road: seats held are seen across the process.
        const machine = `worker-0000000${index}fd`;
        const placement = { machine, packing: "own" as const, seat: "sa" };
        const threads = [
          worker("a", `m-${machine}`, placement),
          worker("z", `m-${machine}`, { ...placement, seat: "sz" }, { parked: true }),
        ];
        const { plan, online } = yield* setup({ threads: () => threads });
        online.set(machine, { id: `m-${machine}`, name: machine });
        // A release of the machine is on its way (nobody held a seat when it began).
        const release = releaseFence.begin(machine);
        expect(release, road).toBeDefined();
        const fiber = yield* Effect.forkScoped(Effect.exit(placing(plan, machine, threads[1]!)));
        for (let each = 0; each < 20; each += 1) yield* Effect.yieldNow;
        // Its seat is held, so the pass takes the release back; until it has, nothing is placed.
        expect(fiber.pollUnsafe(), road).toBeUndefined();
        expect(release!.reservedNow(), road).toBe(true);
        release!.done();
        expect(Exit.isSuccess(yield* Fiber.join(fiber)), road).toBe(true);
      }
    }).pipe(Effect.scoped),
  );
});

const seated = (id: string, machine: string, seat: string, more: Partial<Thread> = {}) =>
  worker(id, `m-${machine}`, { machine, packing: "shared", seat }, more);

describe("round 5: no session opens on a workers' machine without a place there", () => {
  const input = { title: "Next", feature: "f", project: "shop" };

  it.effect("decides a session's opening for any thread that holds no place there", () =>
    Effect.gen(function* () {
      const name = "worker-00000000ea";
      const b = seated("b", name, "sb");
      const c = seated("c", name, "sc");
      let threads = [b, c];
      const { plan, online, claims } = yield* setup({ cap: 2, threads: () => threads });
      online.set(name, { id: `m-${name}`, name });
      // B and C hold the machine's two places, and open their sessions as they always did.
      expect(yield* plan.admission.opening(b)).toBeUndefined();
      expect(claims.get(name)?.occupants?.toSorted()).toEqual(["sb", "sc"]);
      // A message to archived A opens its session before anything unarchives it: refused.
      const a = seated("a", name, "sa", { parked: true });
      threads = [a, b, c];
      expect(yield* plan.admission.opening(a)).toMatch(/is for 2 workers and has 2/);
      // A close undone brings A back unparked, with its old placement: it holds no place now.
      const undone = seated("a", name, "sa");
      threads = [undone, b, c];
      expect(yield* plan.admission.opening(undone)).toMatch(/is for 2 workers and has 2/);
      // A thread started on the machine by hand, no orchestrator's worker: not beside workers.
      const byHand = { ...seated("h", name, "sh"), spawnedBy: undefined } as never as Thread;
      threads = [byHand, b, c];
      expect(yield* plan.admission.opening(byHand)).toMatch(/shared within one orchestrator only/);
      // None of them is counted against the workers that do hold places: B still opens, and
      // the machine is full with two, not four.
      threads = [undone, byHand, b, c];
      expect(yield* plan.admission.opening(b)).toBeUndefined();
      expect(yield* plan.admission.opening(c)).toBeUndefined();
      expect(claims.get(name)?.occupants?.toSorted()).toEqual(["sb", "sc"]);
      // With C archived there is a place, and the archived worker that is messaged gets it.
      threads = [a, b, { ...c, parked: true }];
      expect(yield* plan.admission.opening(a)).toBeUndefined();
      expect(claims.get(name)?.occupants?.toSorted()).toEqual(["sa", "sb"]);
      expect(failure(yield* Effect.exit(plan(CALLER, input, { shareWith: name })))).toMatch(
        /is for 2 workers and has 2/,
      );
      // A thread whose folder is on no workers' machine is none of this.
      expect(yield* plan.admission.opening(worker("e", "m-elsewhere", undefined))).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("opens no other thread's session on an exclusive machine, empty or not", () =>
    Effect.gen(function* () {
      let threads: Thread[] = [];
      const made = yield* setup({ threads: () => threads });
      const first = yield* made.spawn({ own: true, exclusive: true }, "Alone");
      expect(Exit.isSuccess((yield* prepare(first!)).ready)).toBe(true);
      const own = worker("a", `m-${first!.name}`, first!.placement);
      const byHand = worker("h", `m-${first!.name}`, undefined, { spawnedBy: undefined } as never);
      threads = [own, byHand];
      expect(yield* made.plan.admission.opening(own)).toBeUndefined();
      expect(yield* made.plan.admission.opening(byHand)).toMatch(/started for one worker only/);
      // Its worker archived, the machine stands empty: still not a place for a thread by hand.
      threads = [{ ...own, parked: true }, byHand];
      expect(yield* made.plan.admission.opening(byHand)).toMatch(/started for one worker only/);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a seat two tries of one request hold until the last of them lets go", () =>
    Effect.gen(function* () {
      const name = "worker-00000000eb";
      const threads = [seated("a", name, "sa")];
      const { plan, online, seated: atProvider } = yield* setup({ threads: () => threads });
      online.set(name, { id: `m-${name}`, name });
      const twice = { ...input, clientRequestId: "same-request" };
      const one = yield* plan(CALLER, twice, { shareWith: name });
      const two = yield* plan(CALLER, twice, { shareWith: name });
      const seat = one!.placement.seat!;
      expect(two!.placement.seat).toBe(seat);
      const first = yield* prepare(one!);
      const second = yield* prepare(two!);
      expect(atProvider.get(name)).toEqual([seat]);
      // One try is cancelled while its twin still makes the worker: the place stays held, here
      // and with the provider.
      yield* second.close;
      expect(reservedSeats(name)).toContain(seat);
      expect(atProvider.get(name)).toEqual([seat]);
      // The last try ends with no worker made: now the seat is given up.
      yield* first.close;
      expect(reservedSeats(name)).not.toContain(seat);
      expect(atProvider.get(name)).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

describe("where a worker goes when its spawn names no place", () => {
  it.effect("fills one shared machine before starting another by default", () =>
    Effect.gen(function* () {
      const { spawn } = yield* setup();
      const first = yield* spawn(undefined);
      expect(first?.placement.packing).toBe("shared");
      for (let i = 1; i < 4; i++) expect((yield* spawn(undefined))?.name).toBe(first?.name);
      const next = yield* spawn(undefined);
      expect(next?.placement.packing).toBe("shared");
      expect(next?.name).not.toBe(first?.name);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a saved choice to use the orchestrator's machine", () =>
    Effect.gen(function* () {
      const { spawn, startsOf, attachesOf } = yield* setup({
        charter: { workerPacking: "orchestrator" },
      });
      expect(yield* spawn(undefined)).toBeUndefined();
      expect(yield* spawn({ reason: "Just a note." })).toBeUndefined();
      expect(startsOf()).toEqual([]);
      expect(attachesOf()).toEqual([]);
      const explicit = yield* setup();
      expect(yield* explicit.spawn({ own: false })).toBeUndefined();
      expect(explicit.calls).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("follows the workspace's default, which a spawn still overrides", () =>
    Effect.gen(function* () {
      const shared = yield* setup({ charter: { workerPacking: "shared" } });
      expect((yield* shared.spawn(undefined))?.placement.packing).toBe("shared");
      expect((yield* shared.spawn({ own: true }))?.placement.packing).toBe("own");
      expect(yield* shared.spawn({ own: false })).toBeUndefined();
      const own = yield* setup({ charter: { workerPacking: "own" } });
      expect((yield* own.spawn(undefined))?.placement.packing).toBe("own");
      expect((yield* own.spawn({ shared: true }))?.placement.packing).toBe("shared");
    }).pipe(Effect.scoped),
  );

  it.effect("stays on the orchestrator's machine where no provider offers any", () =>
    Effect.gen(function* () {
      const { spawn } = yield* setup({ charter: { workerPacking: "shared" }, offered: false });
      expect(yield* spawn(undefined)).toBeUndefined();
      // Asked for outright, it is refused as it always was.
      const exit = yield* Effect.exit(spawn({ shared: true }));
      expect(Exit.isFailure(exit) && String(exit.cause)).toMatch(/can't have machines/);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses to name two places at once", () =>
    Effect.gen(function* () {
      const { spawn } = yield* setup();
      for (const sandbox of [
        { own: true, shared: true },
        { shared: true, shareWith: "worker-00000000aa" },
        { own: false, shared: true },
      ]) {
        const exit = yield* Effect.exit(spawn(sandbox));
        expect(Exit.isFailure(exit) && String(exit.cause)).toMatch(/names one place/);
      }
    }).pipe(Effect.scoped),
  );
});
