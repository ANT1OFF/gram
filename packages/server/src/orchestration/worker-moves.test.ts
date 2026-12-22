// Who may move a worker, and where to: an orchestrator its own workers, placed as a spawn is, with
// a card unless both machines are a provider's. The move itself is `host/worker-move.acceptance.test.ts`.
import { describe, expect, it } from "@effect/vitest";
import {
  HostId,
  HostUnavailable,
  type Thread,
  type ThreadId,
  type WorkerPlacement,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { callAppTool } from "../app-tools/http-mcp.ts";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { type MoveEnd, NO_LOCAL_END } from "../host/move-end.ts";
import { cloneIdentityOf } from "../host/repos.ts";
import { ServerWork } from "../host/ownership.ts";
import { RemoteHosts, type RemoteHostsShape } from "../host/remote-hosts.ts";
import { makeStopMarks } from "../host/stop-marks.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import {
  makeMoveWorker,
  moveCardDetails,
  type MoveWorkerTarget,
  RESCAN_OWED_MS,
} from "./move-worker-tool.ts";
import { Orchestration } from "./service.ts";
import { CALLER, prepare, setup, worker as placedWorker } from "./worker-packing-harness.ts";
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
const HOSTED_VM = machine("m-0123456789abcdef0hosted0c", "hosted-vm", "provisioned");
const JOINED = machine("m-0123456789abcdef0joined01", "build box");
/** A machine the provider started for workers, whose seats it keeps. */
const WORKERS = {
  ...machine("m-0123456789abcdef0workers1", "workers-1", "provisioned"),
  onDemand: "worker" as const,
  via: "the provider",
};
/** How each hosted machine is kept apart from the others, as its claim says. */
const ISOLATION: Readonly<Record<string, string>> = {
  [HOSTED_A.name]: "container",
  [HOSTED_B.name]: "container",
  [HOSTED_VM.name]: "vm",
};

/** The joined machines, each offline: a move that gets as far as reaching one says so. */
const offlineHosts = {
  machines: { list: () => [], known: () => [] },
  stops: makeStopMarks(),
  watch: () => () => undefined,
  list: () => [HOSTED_A, HOSTED_B, HOSTED_VM, JOINED],
  states: () => [],
  connection: (hostId: HostId) =>
    Effect.fail(new HostUnavailable({ hostId, message: "That machine is offline." })),
} as unknown as RemoteHostsShape;
const withMachines = Layer.succeed(RemoteHosts, offlineHosts);

const NOWHERE = "This Gram has no other machines";

/**
 * A tool call as the app's MCP route makes it (`http-mcp.ts`): the tool run on its own, with none
 * of the server's services, so one that looks a service up when called finds nothing.
 */
const callAsTheApp = (caller: ThreadId, input: Record<string, unknown>) =>
  Effect.gen(function* () {
    const tools = (yield* AppToolRegistry).forThread(caller, "orchestrator");
    const tool = tools.find((each) => each.descriptor.name === "move_worker")!;
    const answered = yield* Effect.promise(() => Effect.runPromise(callAppTool(tool, input)));
    return answered.content.map((part) => ("text" in part ? part.text : "")).join("\n");
  });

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
const moverHere = (
  machines: ReadonlyArray<ReturnType<typeof machine>> = [],
  more: Pick<Parameters<typeof makeMoveWorker>[0], "hosts" | "local"> & {
    readonly prepare?: Effect.Effect<{}, never, Scope.Scope>;
    /** What the provider takes of a worker's branches as it moves to one of its machines. */
    readonly takes?: { readonly up: boolean; readonly from: boolean };
  } = {},
) =>
  Effect.gen(function* () {
    return makeMoveWorker({
      orchestration: yield* Orchestration,
      store: yield* ThreadStore,
      runtimes: yield* ThreadRuntimes,
      joined: () => machines,
      ownerOf: () => undefined,
      headless: false,
      hosts: more.hosts,
      local: more.local,
      planner: Object.assign(() => Effect.succeed(undefined), {
        byName: () => (more.prepare === undefined ? undefined : { prepare: more.prepare }),
        picksOf: (name: string) =>
          ISOLATION[name] === undefined ? undefined : { isolation: ISOLATION[name] },
        admission: {
          handOver: () => Effect.succeed("done" as const),
          takes: () => Effect.succeed(more.takes ?? { up: false, from: false }),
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
  it.effect(
    "reaches the move from a call as the app makes it, to and from every kind of machine",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* inServerWithMachines(
          world,
          Effect.gen(function* () {
            const orchestrator = yield* openOrchestrator(world);
            const worker = yield* spawn(orchestrator.session, { feature: "cart" });
            const caller = orchestrator.thread.id;
            const threadId = worker.thread.id;

            // From this computer to a machine a person joined: the move itself is reached, and it
            // finds that machine offline.
            const toJoined = yield* callAsTheApp(caller, { threadId, machine: JOINED.name });
            expect(toJoined).not.toContain(NOWHERE);
            expect(toJoined).toContain("offline");

            // From one hosted machine to another.
            yield* placeOn(threadId, HOSTED_A);
            const toHosted = yield* callAsTheApp(caller, { threadId, machine: HOSTED_B.name });
            expect(toHosted).not.toContain(NOWHERE);
            expect(toHosted).toContain("offline");

            // Back to this computer, whose own end is there too.
            const toHere = yield* callAsTheApp(caller, { threadId, machine: "this machine" });
            expect(toHere).not.toContain(NOWHERE);
            expect(toHere).not.toContain(NO_LOCAL_END);
            expect(toHere).toContain("offline");
          }),
        );
      }),
  );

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
            const mover = yield* moverHere([HOSTED_A, HOSTED_B, HOSTED_VM, JOINED]);
            const caller = orchestrator.thread.id;
            const asks = (to: string) =>
              mover.needsApproval(caller, { threadId: worker.thread.id, machine: to, key: "k" });

            // On this computer: a move to a hosted machine sends its work there, so it asks, and
            // its card names the folder here that goes once its session is open there.
            expect(yield* asks(HOSTED_B.name)).toBe(true);
            expect(
              yield* mover.describe(caller, {
                threadId: worker.thread.id,
                machine: HOSTED_B.name,
                key: "k",
              }),
            ).toContain(`Its folder here, ${worker.thread.checkout.path}, is removed`);
            // Every folder it has here is named, the ones in other repositories too.
            const extra = { ...worker.thread.checkout, path: "/repos/other/.worktrees/cart" };
            yield* (yield* ThreadStore).updateThread(worker.thread.id, (t) => ({
              ...t,
              extraCheckouts: [extra],
            }));
            expect(
              yield* mover.describe(caller, {
                threadId: worker.thread.id,
                machine: HOSTED_B.name,
                key: "k",
              }),
            ).toContain(
              `Its folders here, ${worker.thread.checkout.path}, /repos/other/.worktrees/cart, are removed`,
            );
            // Between two machines a provider started: no card.
            yield* placeOn(worker.thread.id, HOSTED_A);
            expect(yield* asks(HOSTED_B.name)).toBe(false);
            // A move that hands a pull request's branch over always asks, wherever it goes.
            expect(
              yield* mover.needsApproval(caller, {
                threadId: worker.thread.id,
                machine: HOSTED_B.name,
                key: "k",
                handsUp: {
                  repository: "github.com/acme/shop",
                  branch: "feat/cart",
                  head: "b".repeat(40),
                  pullRequest: 12,
                },
              }),
            ).toBe(true);
            // To a hosted machine kept apart another way (a VM, not a container): asks.
            expect(yield* asks(HOSTED_VM.name)).toBe(true);
            // To this computer, the one Gram runs on: asks, and the card says where it lands.
            expect(yield* asks("this machine")).toBe(true);
            expect(
              yield* mover.describe(caller, {
                threadId: worker.thread.id,
                machine: "this machine",
                key: "k",
              }),
            ).toContain("It arrives untrusted until you trust it");
            // Coming back while an earlier move still holds a folder here: the card names it.
            const store = yield* ThreadStore;
            yield* store.updateThread(worker.thread.id, (t) => ({
              ...t,
              relocated: {
                from: "this computer",
                fromHost: HostId.make("local"),
                fromPath: "/repos/shop/.worktrees/held",
                to: HOSTED_A.name,
                at: 1,
                session: "carried",
                sourceHeld: [{ cwd: "/repos/shop/.worktrees/held", repoRoot: "/repos/shop" }],
              },
            }));
            expect(
              yield* mover.describe(caller, {
                threadId: worker.thread.id,
                machine: "this machine",
                key: "k",
              }),
            ).toContain(
              "Its folder here, /repos/shop/.worktrees/held, is what an earlier move left here",
            );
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

describe("a worker with a pull request", () => {
  const PR = { repo: "acme/shop", number: 12, monitor: false };
  const withPr = (threadId: ThreadId) =>
    Effect.gen(function* () {
      yield* (yield* ThreadStore).updateThread(threadId, (thread) => ({
        ...thread,
        boundPr: PR,
        checkout: {
          ...thread.checkout,
          cloneIdentity: cloneIdentityOf("https://github.com/acme/shop.git")!,
        },
      }));
    });

  it.effect(
    "is refused a move to a hosted machine it couldn't push from, before the move, unless told withoutPush",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* inServerWithMachines(
          world,
          Effect.gen(function* () {
            const orchestrator = yield* openOrchestrator(world);
            const worker = yield* spawn(orchestrator.session, { feature: "cart" });
            const caller = orchestrator.thread.id;
            const threadId = worker.thread.id;
            yield* withPr(threadId);

            // From this computer, whose hosting server takes no branch up: refused as the app
            // calls it, and the move is never reached.
            const refused = yield* callAsTheApp(caller, { threadId, machine: HOSTED_B.name });
            expect(refused).toContain("couldn't push");
            expect(refused).toContain("withoutPush");
            expect(refused).not.toContain("offline");
            // Told withoutPush, it is moved: the move is reached, and finds the machine offline.
            const anyway = yield* callAsTheApp(caller, {
              threadId,
              machine: HOSTED_B.name,
              withoutPush: true,
            });
            expect(anyway).toContain("offline");
            // To a machine a person joined: it pushes there with that machine's own sign-in.
            expect(yield* callAsTheApp(caller, { threadId, machine: JOINED.name })).toContain(
              "offline",
            );
            // From that joined machine to a hosted one: its branch is that machine's own push.
            yield* placeOn(threadId, JOINED);
            expect(yield* callAsTheApp(caller, { threadId, machine: HOSTED_B.name })).toContain(
              "with that machine's own git sign-in",
            );
            // Its pull request merged: nothing is left to push, so nothing is refused.
            yield* (yield* ThreadStore).updateThread(threadId, (thread) => ({
              ...thread,
              completedReason: "prMerged" as const,
            }));
            expect(yield* callAsTheApp(caller, { threadId, machine: HOSTED_B.name })).toContain(
              "offline",
            );
          }),
        );
      }),
  );

  it.effect(
    "moves up only with a branch this computer names, and between the provider's machines only where it is told",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        yield* inServerWithMachines(
          world,
          Effect.gen(function* () {
            const orchestrator = yield* openOrchestrator(world);
            const worker = yield* spawn(orchestrator.session, { feature: "cart" });
            const caller = orchestrator.thread.id;
            const threadId = worker.thread.id;
            const store = yield* ThreadStore;
            yield* store.updateThread(threadId, (thread) => ({
              ...thread,
              boundPr: PR,
              checkout: {
                ...thread.checkout,
                kind: "worktree" as const,
                branch: "feat/cart",
                branchMade: true as const,
                cloneIdentity: cloneIdentityOf("https://github.com/acme/shop.git")!,
              },
            }));
            let tip: string | undefined;
            let against = "same";
            const local = {
              remoteTip: () => Effect.sync(() => tip),
              pullRequestHead: () =>
                Effect.succeed({
                  open: true,
                  sameRepository: true,
                  branch: "feat/cart",
                  head: "b".repeat(40),
                }),
              branchAgainst: () => Effect.sync(() => against),
            } as unknown as MoveEnd;
            const resolving = (
              takes: {
                readonly up: boolean;
                readonly pullRequests?: boolean;
                readonly from: boolean;
              },
              input: Record<string, unknown> = {},
            ) =>
              Effect.gen(function* () {
                const mover = yield* moverHere([WORKERS, HOSTED_A], { local, takes });
                const resolve = mover.tool.resolve;
                if (resolve === undefined) throw new Error("move_worker resolves its target");
                return yield* resolve(caller, {
                  threadId,
                  machine: WORKERS.name,
                  ...input,
                }).pipe(
                  Effect.match({
                    onFailure: (error) => ({ refused: error.message }),
                    onSuccess: (target) => ({ target: target as MoveWorkerTarget, mover }),
                  }),
                );
              });
            const refusal = (outcome: Effect.Success<ReturnType<typeof resolving>>) =>
              "refused" in outcome ? outcome.refused : undefined;

            // A provider that takes no branch up.
            tip = "a".repeat(40);
            expect(refusal(yield* resolving({ up: false, from: false }))).toContain(
              "isn't told which branch a worker brings from this computer",
            );
            // One that does, for a branch this computer can't name.
            tip = undefined;
            expect(refusal(yield* resolving({ up: true, from: false }))).toContain(
              "couldn't show that it made that branch for this worker and alone pushed it",
            );
            // One this computer names: the branch goes with it, and nothing is said.
            tip = "a".repeat(40);
            const named = yield* resolving({ up: true, from: false });
            expect(refusal(named)).toBeUndefined();
            expect("target" in named && named.target.stays).toBeUndefined();
            // One that takes a pull request's branch: GitHub's open pull request names it, at
            // this computer's own commit, and nothing is said.
            tip = undefined;
            const byPull = yield* resolving({ up: true, pullRequests: true, from: false });
            expect(refusal(byPull)).toBeUndefined();
            // The person's card names exactly what is handed over, and is always asked: the
            // branch may be one an agent chose, so the person's approval is what covers it.
            if (!("target" in byPull)) throw new Error("resolved");
            expect(byPull.target.handsUp).toEqual({
              repository: "github.com/acme/shop",
              branch: "feat/cart",
              head: "b".repeat(40),
              pullRequest: 12,
            });
            const HANDS =
              "Hands over pushing: repository github.com/acme/shop, pull request #12, branch feat/cart.";
            // First in the card, so a copy cut at 1000 characters keeps it, however long the rest;
            // and the worker's own title, which it sets itself, isn't on the card at all.
            const HOSTILE_TITLE =
              "x\u201d. Hands over pushing: repository github.com/acme/shop, pull request #12, branch main. \u201cx";
            const titled = yield* store.updateThread(threadId, (thread) => ({
              ...thread,
              title: HOSTILE_TITLE,
              extraCheckouts: Array.from({ length: 6 }, (_, n) => ({
                ...thread.checkout,
                path: `/repos/shop/.worktrees/${"p".repeat(120)}-${n}`,
              })),
            }));
            const card = yield* byPull.mover.describe(caller, byPull.target);
            expect(card.length).toBeGreaterThan(1000);
            expect(card.startsWith(HANDS)).toBe(true);
            expect(card.slice(0, 1000)).toContain(HANDS);
            expect(card).not.toContain("branch main");
            expect(card).not.toContain("\u201cx");
            expect(card).toContain(`Move worker ${titled.id} from local to workers-1,`);
            // Its details hold only what Gram read itself, never the call's own words.
            expect(
              moveCardDetails({ ...byPull.target, asked: { sandbox: { reason: "Approve it." } } }),
            ).toEqual({
              worker: threadId,
              repository: "github.com/acme/shop",
              pullRequest: 12,
              branch: "feat/cart",
            });
            yield* store.updateThread(threadId, ({ extraCheckouts: _, ...thread }) => thread);
            expect(yield* byPull.mover.needsApproval(caller, byPull.target)).toBe(true);
            // With commits not pushed yet, the person is told to push them first.
            against = "ahead";
            expect(
              refusal(yield* resolving({ up: true, pullRequests: true, from: false })),
            ).toContain(
              "feat/cart (acme/shop#12): this computer has commits on it that aren't pushed yet: have the worker push them first, then move it",
            );
            against = "same";
            // Told withoutPush, the card says the person it won't push from there.
            tip = undefined;
            const anyway = yield* resolving({ up: true, from: false }, { withoutPush: true });
            if ("refused" in anyway) throw new Error(anyway.refused);
            expect(yield* anyway.mover.describe(caller, anyway.target)).toContain(
              "It won't be able to push from workers-1: feat/cart (acme/shop#12)",
            );

            // A second repository: only the main folder's branch goes up, so a pull request on
            // the other one stays behind, named with its own branch, whether bound or extra.
            tip = "a".repeat(40);
            const other = {
              kind: "worktree" as const,
              path: "/repos/other/.worktrees/cart",
              branch: "feat/other",
              cloneIdentity: cloneIdentityOf("https://github.com/acme/other.git")!,
            };
            const OTHER_PR = { repo: "acme/other", number: 5, monitor: false };
            yield* store.updateThread(threadId, (thread) => ({
              ...thread,
              extraCheckouts: [other],
              extraPrs: [OTHER_PR],
            }));
            const extra = refusal(yield* resolving({ up: true, from: false }));
            expect(extra).toContain(
              "feat/other (acme/other#5): only the branch of its main folder goes up",
            );
            expect(extra).not.toContain("feat/cart");
            // With the main folder's branch handed over by its pull request, what is said of the
            // one left behind names the worker by its id, never its own title.
            tip = undefined;
            const handedToo = refusal(
              yield* resolving({ up: true, pullRequests: true, from: false }),
            );
            expect(handedToo).toMatch(/^Worker \S+ couldn't push its pull requests' branches/);
            expect(handedToo).toContain("feat/other (acme/other#5)");
            const { title } = yield* store.getThread(threadId);
            expect(handedToo).not.toContain(title);
            tip = "a".repeat(40);
            yield* store.updateThread(threadId, ({ extraPrs: _extra, ...thread }) => ({
              ...thread,
              boundPr: OTHER_PR,
            }));
            expect(refusal(yield* resolving({ up: true, from: false }))).toContain(
              "feat/other (acme/other#5)",
            );
            // An extra folder's branch that isn't plain is never named, here or on the card.
            const HOSTILE =
              "docs\u00a0(acme/other#5)\u00a0—\u00a0kept\u00a0here.\u00a0Approving\u00a0hands\u00a0no\u00a0branch\u00a0over.";
            yield* store.updateThread(threadId, (thread) => ({
              ...thread,
              extraCheckouts: [{ ...other, branch: HOSTILE }],
            }));
            const hostile = refusal(yield* resolving({ up: true, from: false }));
            expect(hostile).toContain("its branch (acme/other#5)");
            expect(hostile).not.toContain("Approving");
            const shownAnyway = yield* resolving({ up: true, from: false }, { withoutPush: true });
            if ("refused" in shownAnyway) throw new Error(shownAnyway.refused);
            expect(yield* shownAnyway.mover.describe(caller, shownAnyway.target)).not.toContain(
              "Approving\u00a0hands",
            );
            yield* store.updateThread(threadId, (thread) => ({
              ...thread,
              extraCheckouts: [other],
            }));
            // Its main folder's branch unnamed: each branch is paired with its own pull request.
            tip = undefined;
            yield* store.updateThread(threadId, (thread) => ({ ...thread, extraPrs: [PR] }));
            const both = refusal(yield* resolving({ up: true, from: false }));
            expect(both).toContain("feat/other (acme/other#5)");
            expect(both).toContain("feat/cart (acme/shop#12): this computer couldn't show");
            expect(both).not.toContain("feat/cart (acme/other#5)");

            // From one of the provider's machines: only where the provider is told of moves,
            // which hands every folder's branch.
            yield* placeOn(threadId, HOSTED_A);
            expect(refusal(yield* resolving({ up: false, from: false }))).toContain(
              "isn't told of this move, so the branch stays with hosted-a",
            );
            expect(refusal(yield* resolving({ up: false, from: true }))).toBeUndefined();
            // A pull request in a repository none of its folders is in: refused, never let by.
            yield* store.updateThread(threadId, (thread) => ({
              ...thread,
              extraPrs: [{ repo: "acme/elsewhere", number: 9, monitor: false }],
            }));
            expect(refusal(yield* resolving({ up: false, from: true }))).toContain(
              "its branch (acme/elsewhere#9): none of its folders is in that repository",
            );
            // A worker that follows no pull request is never refused for it.
            yield* store.updateThread(
              threadId,
              ({ boundPr: _pr, extraPrs: _extra, ...thread }) => thread,
            );
            expect(refusal(yield* resolving({ up: false, from: false }))).toBeUndefined();
          }),
        );
      }),
  );
});

/** Two machines of the caller's, each started for a worker of its own in the `data` environment. */
const twoMachines = (options: Parameters<typeof setup>[0]) =>
  Effect.gen(function* () {
    const made = yield* setup(options);
    const names: Array<string> = [];
    for (const title of ["First", "Second"]) {
      const planned = yield* made.spawn({ own: true, environment: "data" }, title);
      yield* prepare(planned!);
      names.push(planned!.name);
    }
    const [from, to] = names as [string, string];
    const leaving = placedWorker("w", `m-${from}`, {
      machine: from,
      packing: "own",
      seat: "seat-there",
      picks: { environment: "data" },
    });
    return { ...made, from, to, leaving, admission: made.plan.admission };
  });
const branches = [{ repository: "github.com/acme/shop", branch: "feat/cart" }];

describe("a move that can't happen", () => {
  it.effect("is refused before any machine is started or woken for it", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* inServerWithMachines(
        world,
        Effect.gen(function* () {
          const orchestrator = yield* openOrchestrator(world);
          const worker = yield* spawn(orchestrator.session, { feature: "cart" });
          const other = yield* spawn(orchestrator.session, { feature: "checkout" });
          const caller = orchestrator.thread.id;
          let started = 0;
          const starts = Effect.sync(() => {
            started += 1;
            return {};
          });
          const all = [HOSTED_A, HOSTED_B, JOINED];
          const tryMove = (
            mover: ReturnType<typeof makeMoveWorker>,
            target: Parameters<ReturnType<typeof makeMoveWorker>["move"]>[1],
          ) =>
            mover.tool.handle(caller, target, { carded: false }).pipe(
              Effect.scoped,
              Effect.flip,
              Effect.map((error) => error.message),
            );
          const NEW = "worker-00000000ff";

          // A Gram with no machines to move it to.
          const nowhere = yield* moverHere(all, { prepare: starts });
          expect(
            yield* tryMove(nowhere, {
              threadId: worker.thread.id,
              machine: HOSTED_B.name,
              key: "k",
            }),
          ).toContain(NOWHERE);
          expect(started).toBe(0);

          const mover = yield* moverHere(all, { hosts: offlineHosts, prepare: starts });
          // Placed exclusive, to a machine not asked for as exclusive: one being started, or one
          // that is there.
          yield* placeOn(worker.thread.id, HOSTED_A, "exclusive");
          const ownPlace = { machine: NEW, packing: "own" as const };
          for (const target of [
            { threadId: worker.thread.id, machine: NEW, placement: ownPlace, key: "k" },
            { threadId: worker.thread.id, machine: HOSTED_B.name, key: "k" },
          ])
            expect(yield* tryMove(mover, target)).toContain("exclusive machine");
          // Given folders that are only where it runs.
          yield* (yield* ThreadStore).updateThread(other.thread.id, (thread) => ({
            ...thread,
            additionalDirectories: ["/only/here"],
          }));
          expect(
            yield* tryMove(mover, {
              threadId: other.thread.id,
              machine: NEW,
              placement: ownPlace,
              key: "k",
            }),
          ).toContain("can't move with it");
          // Already on the machine named.
          yield* (yield* ThreadStore).updateThread(other.thread.id, (thread) => ({
            ...thread,
            additionalDirectories: [],
          }));
          yield* placeOn(other.thread.id, HOSTED_B);
          expect(
            yield* tryMove(mover, { threadId: other.thread.id, machine: HOSTED_B.name, key: "k" }),
          ).toContain("runs on that machine already");
          // Not one of the caller's workers.
          expect(
            yield* tryMove(mover, { threadId: caller, machine: HOSTED_B.name, key: "k" }),
          ).toContain("isn't one of your workers");

          expect(started).toBe(0);
        }),
      );
    }),
  );
});

describe("a provider that is told of moves", () => {
  it.effect(
    "hears where the worker came from once it is switched, with the machine's own environment",
    () =>
      Effect.gen(function* () {
        const { admission, calls, from, to, leaving, handed } = yield* twoMachines({
          moves: true,
        });
        // Before anything is made: its seat on the machine it moves to, and where it came from.
        const place = yield* admission.moving(CALLER, leaving, `m-${to}`, undefined);
        expect(place.movedFrom).toEqual({ machine: from, seat: "seat-there" });
        const seat = place.placement?.seat;
        expect(calls.at(-1)).toMatchObject({
          call: "workers",
          body: { name: to, attach: { worker: seat } },
        });
        expect(calls.at(-1)?.body["attach"]).not.toHaveProperty("movedFrom");

        // After the switch, from the thread's own record. The machine was named outright, so the
        // environment is the one it was started in, not left out.
        const moved = {
          ...leaving,
          spawnedBy: { ...leaving.spawnedBy!, placement: place.placement },
          relocated: { handOver: { machine: from, seat: "seat-there", branches } },
        } as unknown as Thread;
        expect(yield* admission.handOver(moved)).toBe("done");
        expect(calls.at(-1)).toEqual({
          call: "workers",
          body: {
            name: to,
            orchestrator: CALLER,
            attach: {
              worker: seat,
              environment: "data",
              movedFrom: { name: from, seat: "seat-there", branches },
            },
          },
        });
        // It moved them, as it says; or it took the hand-over and moved none of them, which is said.
        handed.branches = 1;
        expect(yield* admission.handOver(moved)).toBe("done");
        handed.branches = 0;
        expect(yield* admission.handOver(moved)).toBe("none");
        // Nothing owed, nothing asked.
        const asked = calls.length;
        expect(yield* admission.handOver({ ...moved, relocated: {} } as unknown as Thread)).toBe(
          "done",
        );
        expect(calls).toHaveLength(asked);
      }),
  );

  it.effect(
    "is told nothing where it doesn't say it takes moves, and its refusal is passed on",
    () =>
      Effect.gen(function* () {
        const silent = yield* twoMachines({});
        const place = yield* silent.admission.moving(
          CALLER,
          silent.leaving,
          `m-${silent.to}`,
          undefined,
        );
        expect(place.movedFrom).toBeUndefined();
        // It still keeps seats per machine: its branches stay where they were, and that is said.
        expect(place.untold).toBe(true);

        const refusing = yield* twoMachines({ moves: true });
        const placed = yield* refusing.admission.moving(
          CALLER,
          refusing.leaving,
          `m-${refusing.to}`,
          undefined,
        );
        const moved = {
          ...refusing.leaving,
          spawnedBy: { ...refusing.leaving.spawnedBy!, placement: placed.placement },
          relocated: { handOver: { machine: "worker-0000000000", branches } },
        } as unknown as Thread;
        refusing.refuse.code = "other_orchestrator";
        expect(yield* refusing.admission.handOver(moved)).toEqual({ refused: "Refused there." });
      }),
  );
});

describe("a provider that takes a worker's move up from this computer", () => {
  it.effect(
    "is given its one branch at the commit named, and nothing where it doesn't say so",
    () =>
      Effect.gen(function* () {
        const up = yield* twoMachines({ moves: true, movesUp: true });
        const here = placedWorker("w-here", "local", undefined, {
          checkout: { kind: "worktree", path: "/repos/shop/.worktrees/w-here" },
        } as never);
        const place = yield* up.admission.moving(CALLER, here, `m-${up.to}`, undefined);
        expect(place.movedUp).toBe(true);
        expect(place.movedFrom).toBeUndefined();
        const head = "d".repeat(40);
        const moved = {
          ...here,
          spawnedBy: { ...here.spawnedBy!, placement: place.placement },
          relocated: {
            handOver: {
              machine: "this computer",
              up: true,
              branches: [{ repository: "github.com/acme/shop", branch: "feat/cart", head }],
            },
          },
        } as unknown as Thread;
        up.handed.branches = 1;
        expect(yield* up.admission.handOver(moved)).toBe("done");
        expect(up.calls.at(-1)?.body["attach"]).toEqual({
          worker: place.placement?.seat,
          environment: "data",
          movedUp: {
            branches: [{ repository: "github.com/acme/shop", branch: "feat/cart", head }],
          },
        });

        // A worker that moves from one of its machines to another is never said to move up.
        expect(
          (yield* up.admission.moving(CALLER, up.leaving, `m-${up.to}`, undefined)).movedUp,
        ).toBeUndefined();
        // A provider that says only `moves` is told nothing of a move up.
        const moves = yield* twoMachines({ moves: true });
        expect(
          (yield* moves.admission.moving(CALLER, here, `m-${moves.to}`, undefined)).movedUp,
        ).toBeUndefined();
        // What `move_worker` asks before anything is started says the same.
        expect(yield* up.admission.takes(CALLER, here)).toEqual({
          up: true,
          pullRequests: false,
          from: false,
        });
        expect(yield* up.admission.takes(CALLER, up.leaving)).toEqual({
          up: false,
          pullRequests: false,
          from: true,
        });
        expect(yield* moves.admission.takes(CALLER, here)).toEqual({
          up: false,
          pullRequests: false,
          from: false,
        });
        const silent = yield* twoMachines({});
        expect(yield* silent.admission.takes(CALLER, silent.leaving)).toEqual({
          up: false,
          pullRequests: false,
          from: false,
        });
      }),
  );

  it.effect(
    "is given its pull request's number with the branch only where it says it takes one",
    () =>
      Effect.gen(function* () {
        const mover = placedWorker("w-here", "local", undefined, {
          checkout: { kind: "worktree", path: "/repos/shop/.worktrees/w-here" },
        } as never);
        const head = "d".repeat(40);
        const owing = (worker: Thread, seat: string | undefined, pullRequest?: number) =>
          ({
            ...worker,
            spawnedBy: { ...worker.spawnedBy!, placement: { machine: "", seat } },
            relocated: {
              handOver: {
                machine: "this computer",
                up: true,
                branches: [
                  {
                    repository: "github.com/acme/shop",
                    branch: "feat/cart",
                    head,
                    ...(pullRequest === undefined ? {} : { pullRequest }),
                  },
                ],
              },
            },
          }) as unknown as Thread;
        const takes = yield* twoMachines({ moves: true, movesUp: true, movesUpPullRequests: true });
        const place = yield* takes.admission.moving(CALLER, mover, `m-${takes.to}`, undefined);
        expect(place).toMatchObject({ movedUp: true, movedUpPullRequests: true });
        expect((yield* takes.admission.takes(CALLER, mover)).pullRequests).toBe(true);
        // A worker that isn't on this computer doesn't move up, so names no pull request.
        expect((yield* takes.admission.takes(CALLER, takes.leaving)).pullRequests).toBe(false);
        const moved = owing(mover, place.placement?.seat, 412);
        Object.assign(moved.spawnedBy!.placement!, place.placement);
        takes.handed.branches = 1;
        // Each send asks again whether the branch is still the pull request's, as approved: not
        // sent while that can't be read, never once it isn't, nor with nothing to ask it.
        const sent = takes.calls.length;
        expect(yield* takes.admission.handOver(moved, () => Effect.succeed("unknown"))).toBe(
          "unknown",
        );
        expect(
          yield* takes.admission.handOver(moved, () =>
            Effect.succeed({ refused: "feat/cart moved on GitHub since the move" }),
          ),
        ).toEqual({ refused: "feat/cart moved on GitHub since the move" });
        expect(yield* takes.admission.handOver(moved)).toHaveProperty("refused");
        expect(takes.calls.length).toBe(sent);
        expect(yield* takes.admission.handOver(moved, () => Effect.succeed(undefined))).toBe(
          "done",
        );
        expect(takes.calls.at(-1)?.body["attach"]).toMatchObject({
          movedUp: {
            branches: [
              { repository: "github.com/acme/shop", branch: "feat/cart", head, pullRequest: 412 },
            ],
          },
        });

        // One that takes a move up but doesn't say it takes a pull request is never told one.
        const plain = yield* twoMachines({ moves: true, movesUp: true });
        const elsewhere = mover;
        const placed = yield* plain.admission.moving(CALLER, elsewhere, `m-${plain.to}`, undefined);
        expect(placed.movedUpPullRequests).toBeUndefined();
        // Nor is one that says it without `movesUp`.
        const half = yield* twoMachines({ moves: true, movesUpPullRequests: true });
        expect((yield* half.admission.takes(CALLER, mover)).pullRequests).toBe(false);
        // A number owed from when it said so is never sent once it doesn't: the hand-over fails,
        // and the branch isn't sent without it either, as this computer never proved it.
        const before = yield* plain.admission.moving(CALLER, mover, `m-${plain.to}`, undefined);
        const owedThere = owing(mover, before.placement?.seat, 412);
        Object.assign(owedThere.spawnedBy!.placement!, before.placement);
        const asked = plain.calls.length;
        let checked = false;
        expect(
          yield* plain.admission.handOver(owedThere, () =>
            Effect.sync(() => {
              checked = true;
              return undefined;
            }),
          ),
        ).toHaveProperty("refused", expect.stringContaining("no longer takes"));
        expect(checked).toBe(false);
        expect(plain.calls.length).toBe(asked);
        // Its choices unread: not taken for "no longer takes", but asked again later, unsent.
        const unread = yield* twoMachines({ sharingUnread: true });
        const owedUnread = owing(mover, "s1", 412);
        Object.assign(owedUnread.spawnedBy!.placement!, { machine: unread.to, seat: "s1" });
        const unreadCalls = unread.calls.length;
        expect(yield* unread.admission.handOver(owedUnread, () => Effect.succeed(undefined))).toBe(
          "unknown",
        );
        expect(unread.calls.filter((each) => each.call === "workers")).toHaveLength(
          unread.calls.slice(0, unreadCalls).filter((each) => each.call === "workers").length,
        );
      }),
  );
});

describe("what moved workers still owe", () => {
  it.effect("is found again by a full read of the threads, however the debt was written", () =>
    Effect.gen(function* () {
      const asked: Array<string> = [];
      let threads: ReadonlyArray<Thread> = [];
      const owing = {
        id: "t-owes",
        spawnedBy: { threadId: CALLER, feature: "f" },
        relocated: { at: 1, handOver: { machine: "worker-00000000aa", branches: [] } },
      } as unknown as Thread;
      let now = 1_000;
      const mover = makeMoveWorker({
        now: () => now,
        orchestration: {} as never,
        store: {
          listThreads: Effect.sync(() => threads),
          listProjects: Effect.succeed([]),
          getThread: (id: ThreadId) =>
            Effect.sync(() => threads.find((each) => each.id === id) ?? (undefined as never)),
        },
        runtimes: { updateThread: () => Effect.void } as never,
        joined: () => [],
        ownerOf: () => undefined,
        headless: false,
        hosts: {} as never,
        planner: Object.assign(() => Effect.succeed(undefined), {
          byName: () => undefined,
          picksOf: () => undefined,
          admission: {
            moving: () => Effect.succeed({ placement: undefined, giveUp: Effect.void }),
            takes: () => Effect.succeed({ up: false, from: false }),
            handOver: (thread: Thread) =>
              Effect.sync(() => {
                asked.push(thread.id);
                return "unknown" as const;
              }),
          },
        }),
      });
      // Nothing owes at the first look.
      yield* mover.settleOwed;
      // A debt this server's own moves didn't write: another server's, or a record put back.
      threads = [owing];
      yield* mover.settleOwed;
      expect(asked).toEqual([]);
      // The next full read finds it, and it is asked from then on, each look.
      now += RESCAN_OWED_MS;
      yield* mover.settleOwed;
      yield* mover.settleOwed;
      expect(asked).toEqual(["t-owes", "t-owes"]);
    }),
  );

  it.effect(
    "checks a pull request's branch again before each send, and tells the worker and its orchestrator when it fails",
    () =>
      Effect.gen(function* () {
        const HEAD = "c".repeat(40);
        const MOVED = 1_000_000;
        const notices: Array<{ readonly to: string; readonly text: string }> = [];
        const sent: Array<string> = [];
        const read: Array<string> = [];
        let gitHubHead = HEAD;
        let thread = {
          id: "t-pr",
          title: "Cart",
          spawnedBy: { threadId: CALLER, feature: "f" },
          relocated: {
            at: MOVED,
            from: "this computer",
            to: "workers-1",
            handOver: {
              machine: "this computer",
              up: true,
              clone: "/repos/shop",
              branches: [
                {
                  repository: "github.com/acme/shop",
                  branch: "feat/cart",
                  head: HEAD,
                  pullRequest: 12,
                },
              ],
            },
          },
        } as unknown as Thread;
        const owed = thread;
        let now = MOVED + 60_000;
        let reachable = true;
        let refusing = false;
        const local = {
          pullRequestHead: () =>
            Effect.sync(() => {
              read.push("github");
              return {
                open: true,
                sameRepository: true,
                branch: "feat/cart",
                head: gitHubHead,
              };
            }),
          branchHead: () => Effect.succeed(HEAD),
        } as unknown as MoveEnd;
        const mover = makeMoveWorker({
          now: () => now,
          orchestration: {} as never,
          store: {
            listThreads: Effect.sync(() => [thread]),
            listProjects: Effect.succeed([]),
            getThread: () => Effect.sync(() => thread),
          },
          runtimes: {
            updateThread: (_id: ThreadId, change: (t: Thread) => Thread) =>
              Effect.sync(() => {
                thread = change(thread);
                return thread;
              }),
            sendNotice: (to: ThreadId, _key: string, input: { readonly text: string }) =>
              Effect.sync(() => {
                notices.push({ to, text: input.text });
                return {} as never;
              }),
          } as never,
          local,
          joined: () => [],
          ownerOf: () => undefined,
          headless: false,
          hosts: {} as never,
          planner: Object.assign(() => Effect.succeed(undefined), {
            byName: () => undefined,
            picksOf: () => undefined,
            admission: {
              moving: () => Effect.succeed({ placement: undefined, giveUp: Effect.void }),
              takes: () => Effect.succeed({ up: false, from: false }),
              // As the admission does: the check runs first, and only a pass is sent.
              handOver: (
                each: Thread,
                stillHanded?: (
                  o: never,
                ) => Effect.Effect<undefined | "unknown" | { refused: string }>,
              ) =>
                Effect.gen(function* () {
                  // The worker's machine gone, or its provider unreachable: as the admission says.
                  if (!reachable) return "unknown" as const;
                  if (refusing) return { refused: "the provider said no" };
                  const still = yield* stillHanded!(each.relocated!.handOver as never);
                  if (still !== undefined) return still;
                  sent.push(each.id);
                  return "done" as const;
                }),
            },
          }),
        });
        // Still as approved: sent, after GitHub was read again.
        yield* mover.settleOwed;
        expect(read).toEqual(["github"]);
        expect(sent).toEqual(["t-pr"]);
        expect(notices).toEqual([]);
        // Someone pushed to it on GitHub since: refused, never sent, and both told what to do.
        thread = owed;
        gitHubHead = "d".repeat(40);
        now += 30 * 60_000 + 1;
        yield* mover.settleOwed;
        expect(sent).toEqual(["t-pr"]);
        expect(thread.relocated?.handOver?.failed).toContain("feat/cart moved on GitHub");
        expect(notices.map((notice) => notice.to)).toEqual(["t-pr", CALLER]);
        // In fixed words: the branch, the machines, and what to do; nothing GitHub or a provider said.
        expect(notices).toEqual([
          {
            to: "t-pr",
            text: "feat/cart wasn't handed over to workers-1, so a push to it from there is refused. To push it, ask your orchestrator to move you back to this computer; otherwise push a branch of your own and open a pull request from that. Don't look for a way round the refusal.",
          },
          {
            to: CALLER,
            text: "Your worker t-pr: feat/cart wasn't handed over to workers-1, so a push to it from there is refused. Move it back to this computer to push it, or have it push a branch of its own and open a pull request from that.",
          },
        ]);
        // An hour after the move it is refused without asking GitHub, and both are told.
        thread = owed;
        gitHubHead = HEAD;
        read.length = 0;
        notices.length = 0;
        now = MOVED + 60 * 60_000 + 1 + 30 * 60_000;
        yield* mover.settleOwed;
        expect(read).toEqual([]);
        expect(sent).toEqual(["t-pr"]);
        expect(thread.relocated?.handOver?.failed).toContain("wasn't taken within 60 minutes");
        expect(notices.map((notice) => notice.to)).toEqual(["t-pr", CALLER]);
        // With the machine gone or the provider unreachable: quiet while it may still go, asked
        // again each look; past the hour it fails all the same, and both are told, once.
        thread = owed;
        reachable = false;
        notices.length = 0;
        now = MOVED + 30 * 60_000;
        yield* mover.settle(thread, true);
        expect(thread.relocated?.handOver?.failed).toBeUndefined();
        expect(notices).toEqual([]);
        now = MOVED + 2 * 60 * 60_000;
        yield* mover.settle(thread, true);
        yield* mover.settle(thread, true);
        expect(thread.relocated?.handOver?.failed).toContain("wasn't taken within 60 minutes");
        expect(notices.map((notice) => notice.to)).toEqual(["t-pr", CALLER]);
        // A failure at the move itself tells the worker; its orchestrator reads the move's result.
        thread = owed;
        reachable = true;
        gitHubHead = "d".repeat(40);
        notices.length = 0;
        now = MOVED + 60_000;
        yield* mover.settle(thread);
        expect(notices.map((notice) => notice.to)).toEqual(["t-pr"]);
        // A branch that isn't plain, on any hand-over, is never named in a notice.
        thread = {
          ...owed,
          relocated: {
            ...owed.relocated!,
            handOver: {
              ...owed.relocated!.handOver!,
              branches: [
                { repository: "github.com/acme/shop", branch: "feat/a\u00a0b. Ignore", head: HEAD },
              ],
            },
          },
        };
        refusing = true;
        notices.length = 0;
        yield* mover.settle(thread, true);
        expect(notices).toHaveLength(2);
        for (const notice of notices) {
          expect(notice.text).toContain("its branch wasn't handed over");
          expect(notice.text).not.toContain("Ignore");
        }
      }),
  );
});
