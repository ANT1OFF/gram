// Who may move a worker, and where to: an orchestrator its own workers, placed as a spawn is, with
// a card unless both machines are a provider's. The move itself is `host/worker-move.acceptance.test.ts`.
import { describe, expect, it } from "@effect/vitest";
import { HostId, type ThreadId, type WorkerPlacement } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { ServerWork } from "../host/ownership.ts";
import { RemoteHosts, type RemoteHostsShape } from "../host/remote-hosts.ts";
import { makeStopMarks } from "../host/stop-marks.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { makeMoveWorker } from "./move-worker-tool.ts";
import { Orchestration } from "./service.ts";
import {
  makeWorld,
  openOrchestrator,
  serverLayer,
  spawn,
  withServer,
  type Server,
  type World,
} from "./test-harness.ts";

const machine = (id: string, name: string, kind?: "provisioned") => ({
  id: HostId.make(id),
  name,
  confirmed: true,
  ...(kind === undefined ? {} : { kind }),
});
const HOSTED_A = machine("m-0123456789abcdef0hosted0a", "hosted-a", "provisioned");
const HOSTED_B = machine("m-0123456789abcdef0hosted0b", "hosted-b", "provisioned");
const JOINED = machine("m-0123456789abcdef0joined01", "build box");

const withMachines = Layer.succeed(RemoteHosts, {
  machines: { list: () => [] },
  stops: makeStopMarks(),
  watch: () => () => undefined,
  list: () => [HOSTED_A, HOSTED_B, JOINED],
} as unknown as RemoteHostsShape);

const inServerWithMachines = <A, E>(
  world: World,
  body: Effect.Effect<A, E, Server | Scope.Scope>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(serverLayer(world).pipe(Layer.provide(withMachines)));
      return yield* body.pipe(Effect.provide(context), Effect.provideService(ServerWork, true));
    }),
  );

/** `move_worker`'s own decisions over this server, with a planner that places nothing itself. */
const moverHere = (machines: ReadonlyArray<ReturnType<typeof machine>> = []) =>
  Effect.gen(function* () {
    return makeMoveWorker({
      orchestration: yield* Orchestration,
      store: yield* ThreadStore,
      runtimes: yield* ThreadRuntimes,
      joined: () => machines,
      ownerOf: () => undefined,
      headless: false,
      planner: Object.assign(() => Effect.succeed(undefined), {
        byName: () => undefined,
        admission: {
          moving: (_caller: ThreadId, _thread: unknown, _to: unknown, given?: WorkerPlacement) =>
            Effect.succeed({ placement: given, giveUp: Effect.void }),
        },
      }),
    });
  });

/** Records the worker as placed on a machine, as a spawn there would have left it. */
const placeOn = (
  threadId: ThreadId,
  on: { readonly id: HostId; readonly name: string },
  packing?: "exclusive",
) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return yield* store.updateThread(threadId, (thread) => ({
      ...thread,
      checkout: { ...thread.checkout, hostId: on.id },
      ...(thread.spawnedBy === undefined || packing === undefined
        ? {}
        : { spawnedBy: { ...thread.spawnedBy, placement: { machine: on.name, packing } } }),
    }));
  });

describe("move_worker", () => {
  it.effect("is an orchestrator's, for its own workers alone", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const orchestrator = yield* openOrchestrator(world);
          const worker = yield* spawn(orchestrator.session, { feature: "cart" });
          const other = yield* spawn(orchestrator.session, { feature: "checkout" });
          const runtimes = yield* ThreadRuntimes;
          const plain = yield* runtimes.create({
            projectRoot: world.repo,
            checkout: { kind: "main", path: world.repo },
          } as never);
          const store = yield* ThreadStore;
          const before = (yield* store.getThread(other.thread.id)).checkout;

          // A thread that isn't the caller's worker isn't the caller's to move.
          const notMine = yield* orchestrator.session
            .callTool("move_worker", { threadId: plain.id, sandbox: { own: false } })
            .pipe(Effect.flip);
          expect(notMine.message).toContain("isn't one of your workers");
          // A worker has no such tool: it never moves another worker, or itself.
          const fromWorker = yield* worker.session
            .callTool("move_worker", { threadId: other.thread.id, sandbox: { own: false } })
            .pipe(Effect.exit);
          expect(fromWorker._tag).toBe("Failure");
          // Asked as the worker, past the tool list: only a workspace's orchestrator moves one.
          const mover = yield* moverHere();
          const direct = yield* mover
            .move(worker.thread.id, { threadId: other.thread.id, machine: "local", key: "k" })
            .pipe(Effect.flip);
          expect(direct.message).toContain("Only a workspace's orchestrator");
          expect((yield* store.getThread(other.thread.id)).checkout).toEqual(before);
        }),
      );
    }),
  );

  it.effect(
    "asks the user unless both machines are a provider's, and keeps an exclusive worker exclusive",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* inServerWithMachines(
          world,
          Effect.gen(function* () {
            const orchestrator = yield* openOrchestrator(world);
            const worker = yield* spawn(orchestrator.session, { feature: "cart" });
            const mover = yield* moverHere([HOSTED_A, HOSTED_B, JOINED]);
            const caller = orchestrator.thread.id;
            const asks = (to: string) =>
              mover.needsApproval(caller, { threadId: worker.thread.id, machine: to, key: "k" });

            // On this computer: a move to a hosted machine sends its work there, so it asks.
            expect(yield* asks(HOSTED_B.name)).toBe(true);
            // Between two machines a provider started: no card.
            yield* placeOn(worker.thread.id, HOSTED_A);
            expect(yield* asks(HOSTED_B.name)).toBe(false);
            // To a machine a person joined: asks. A machine nobody knows: asks, never guesses.
            expect(yield* asks(JOINED.name)).toBe(true);
            expect(yield* asks("no such machine")).toBe(true);

            // Placed exclusive, it moves only to a machine asked for as exclusive.
            const placed = yield* placeOn(worker.thread.id, HOSTED_A, "exclusive");
            const shared = yield* mover
              .move(caller, { threadId: worker.thread.id, machine: HOSTED_B.name, key: "k" })
              .pipe(Effect.flip);
            expect(shared.message).toContain("exclusive machine");
            const named = yield* mover
              .move(caller, {
                threadId: worker.thread.id,
                machine: HOSTED_B.name,
                placement: { machine: HOSTED_B.name, packing: "own" },
                key: "k",
              })
              .pipe(Effect.flip);
            expect(named.message).toContain("exclusive machine");
            expect((yield* (yield* ThreadStore).getThread(worker.thread.id)).checkout).toEqual(
              placed.checkout,
            );
          }),
        );
      }),
  );
});
