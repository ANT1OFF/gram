import type { OrchestratorCharter, Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { signedInSource, type WorkerMachinePortShape } from "../embedding/signed-in-workers.ts";
import { memoryMachineClaims } from "../embedding/worker-machine-claims.ts";
import type { WorkerSandbox } from "./tool-inputs.ts";
import { makeWorkerSandbox } from "./worker-sandbox.ts";

export const SERVER = { origin: "https://hosted.example.test", server: "Example hosted" };
export const CALLER = "t-orchestrator" as ThreadId;
export const WORKSPACE = "w-shop" as WorkspaceId;

export const worker = (
  id: string,
  machineId: string,
  placement: NonNullable<Thread["spawnedBy"]>["placement"],
  more: Partial<Thread> = {},
) =>
  ({
    id: id as ThreadId,
    title: `Worker ${id}`,
    checkout: { kind: "worktree", path: `/repos/shop/.worktrees/${id}`, hostId: machineId },
    spawnedBy: { threadId: CALLER, feature: "f", ...(placement ? { placement } : {}) },
    ...more,
  }) as unknown as Thread;

export interface Call {
  readonly call: string;
  readonly body: Readonly<Record<string, unknown>>;
}

/**
 * A planner over a fake hosted server. A machine is online here as soon as it is started. The
 * server keeps seats, with `cap` a machine, unless `seats` is false, when it says nothing of
 * sharing and answers the seat calls 404. As a provider holds them, a detach and an attach in one
 * call are one change, and the seats it holds, whoever's, are what fills a machine.
 */
export const setup = (
  options: {
    readonly charter?: Partial<OrchestratorCharter>;
    readonly threads?: () => ReadonlyArray<Thread>;
    readonly seats?: boolean;
    readonly cap?: number;
    readonly refuseSeat?: string;
    /** The one machine being put to rest, which takes no new seat (`pausing`). */
    readonly pausing?: string;
    /** The source is an embedder's (`givesBack: false`), and this machine is stopped until started. */
    readonly stopped?: string;
    /**
     * Refuses a seat on a machine that has one already, as full though under its cap, with this
     * `reason` (none: as an older provider says it); `first` refuses a machine's first seat too.
     */
    readonly noHeadroom?: {
      readonly reason?: string;
      readonly first?: boolean;
      /** The one machine that refuses so; left out, every machine does. */
      readonly on?: string;
    };
    readonly offered?: boolean;
    /** The ledger's workers, by feature: who is finished, and with what still pending. */
    readonly ledger?: () => ReadonlyArray<{ readonly workers: ReadonlyArray<unknown> }>;
    /** What else the provider's list says of a machine, by its name (its `usage`). */
    readonly rows?: Readonly<Record<string, object>>;
    /** What the provider's policy says of packing (`choices.sharing.packing`). */
    readonly packing?: object;
    /** The provider says it takes a worker's move between its machines (`sharing.moves`). */
    readonly moves?: boolean;
    /** It takes a worker's move up from the person's computer (`sharing.movesUp`). */
    readonly movesUp?: boolean;
    /** Its choices answer without `sharing`, as when they couldn't be read. */
    readonly sharingUnread?: boolean;
    /** With it, a move up's branch may name its pull request (`sharing.movesUpPullRequests`). */
    readonly movesUpPullRequests?: boolean;
    /** Each read of the threads lets other fibers run first, as a store's read would. */
    readonly slowReads?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const calls: Call[] = [];
    const refuse: { code: string | undefined } = { code: undefined };
    const handed: { branches: number | undefined } = { branches: undefined };
    const online = new Map<string, { id: string; name: string }>();
    const seated = new Map<string, string[]>();
    const started = new Set<string>();
    const keeps = options.seats !== false;
    const cap = options.cap ?? 4;
    const port: WorkerMachinePortShape = {
      available: options.offered !== false,
      server: () => Effect.succeed({ ok: true as const, server: SERVER }),
      call: (_origin, call, body) =>
        Effect.sync(() => {
          calls.push({ call, body });
          const name = String(body["name"] ?? "");
          if (call === "choices")
            return {
              ok: true as const,
              status: 200,
              body: {
                choices: [
                  {
                    id: "size",
                    label: "Size",
                    default: "large",
                    options: [
                      { id: "large", label: "Large" },
                      { id: "xlarge", label: "Extra large" },
                    ],
                  },
                  {
                    id: "environment",
                    label: "Environment",
                    default: "workspace",
                    options: [
                      { id: "workspace", label: "Workspace" },
                      { id: "data", label: "Data" },
                    ],
                  },
                ],
                ...(keeps && options.sharingUnread !== true
                  ? {
                      sharing: {
                        workers: { large: cap, xlarge: cap * 2 },
                        size: "large",
                        ...(options.packing === undefined ? {} : { packing: options.packing }),
                        ...(options.moves === true ? { moves: true } : {}),
                        ...(options.movesUp === true ? { movesUp: true } : {}),
                        ...(options.movesUpPullRequests === true
                          ? { movesUpPullRequests: true }
                          : {}),
                      },
                    }
                  : {}),
              },
            };
          if (call === "start") {
            started.add(name);
            online.set(name, { id: `m-${name}`, name });
            return { ok: true as const, status: 202, body: { name } };
          }
          if (call === "machines")
            return keeps
              ? {
                  ok: true as const,
                  status: 200,
                  body: {
                    machines: [...seated].map(([each, workers]) => ({
                      name: each,
                      running: true,
                      workers,
                      ...options.rows?.[each],
                    })),
                  },
                }
              : { ok: true as const, status: 404, body: { code: "not_found" } };
          if (call === "workers") {
            if (!keeps) return { ok: true as const, status: 404, body: { code: "not_found" } };
            const here = seated.get(name) ?? [];
            const attach = body["attach"] as { worker: string; movedFrom?: unknown } | undefined;
            const detach = (body["detach"] as string[] | undefined) ?? [];
            const refused =
              options.refuseSeat ?? (options.pausing === name ? "pausing" : refuse.code);
            if (attach !== undefined && refused !== undefined)
              return {
                ok: true as const,
                status: 409,
                body: { code: refused, message: "Refused there.", cap, workers: here },
              };
            if (
              attach !== undefined &&
              options.noHeadroom !== undefined &&
              (options.noHeadroom.on === undefined || options.noHeadroom.on === name) &&
              (here.length > 0 || options.noHeadroom.first === true)
            )
              return {
                ok: true as const,
                status: 409,
                body: {
                  code: "machine_full",
                  message: `The machine ${name} has no room for another worker: start another machine.`,
                  ...(options.noHeadroom.reason === undefined
                    ? {}
                    : { reason: options.noHeadroom.reason }),
                  cap,
                  workers: here,
                },
              };
            const kept = here.filter((seat) => !detach.includes(seat));
            if (attach !== undefined && !kept.includes(attach.worker) && kept.length >= cap)
              return {
                ok: true as const,
                status: 409,
                body: {
                  code: "machine_full",
                  message: `The machine ${name} is for ${cap} workers at its size (large), and ${kept.length} are on it.`,
                  cap,
                  workers: here,
                },
              };
            const after = [
              ...kept,
              ...(attach === undefined || kept.includes(attach.worker) ? [] : [attach.worker]),
            ];
            seated.set(name, after);
            return {
              ok: true as const,
              status: 200,
              body: {
                workers: after,
                cap,
                size: "large",
                ...(attach?.movedFrom === undefined || handed.branches === undefined
                  ? {}
                  : { moved: { branches: handed.branches } }),
              },
            };
          }
          return { ok: true as const, status: 200, body: {} };
        }),
      relay: () => undefined,
      unrelay: () => undefined,
      relays: () => undefined,
      onDial: () => undefined,
      marks: () => Effect.succeed([]),
      onSignIns: () => undefined,
    };
    const hosts = {
      list: () =>
        [...online.values()].map((machine) => ({
          ...machine,
          onDemand: "worker",
          via: SERVER.origin,
          ...(machine.name === options.stopped && !started.has(machine.name)
            ? {}
            : { onlineSince: 1 }),
        })),
      remove: () => false,
      machines: {
        provision: () => {
          throw new Error("not registered here");
        },
      },
    };
    const signedIn = signedInSource(SERVER, { port, hosts });
    const source =
      options.stopped === undefined
        ? signedIn
        : {
            ...signedIn,
            givesBack: false,
            arrive: (name: string) => Effect.sync(() => online.get(name)?.id ?? "none"),
          };
    const threads = options.threads ?? (() => []);
    const claims = memoryMachineClaims();
    const deps = {
      orchestration: {
        ledger: () => Effect.sync(() => ({ features: options.ledger?.() ?? [] })),
      } as never,
      store: {
        getThread: () =>
          Effect.succeed({ checkout: { kind: "main", path: "/repo" }, workspaceId: WORKSPACE }),
        getWorkspace: () =>
          Effect.succeed({ charter: { maxConcurrentWorkers: 10, ...options.charter } }),
        listThreads: Effect.sync(threads),
      } as never,
      onDemand: undefined,
      signedIn:
        options.offered === false
          ? undefined
          : { port, source: Effect.succeed({ source, server: SERVER }) },
      workerHosts: undefined,
      joined: () => hosts.list() as never,
    };
    const plan = yield* makeWorkerSandbox({
      claims,
      busy: (archived) =>
        Effect.succeed(
          new Set(
            archived.filter((each) => each.title.includes("mid-turn")).map((each) => each.id),
          ),
        ),
      ...deps,
    });
    let asked = 0;
    const spawn = (sandbox: WorkerSandbox | undefined, title = `Spawn ${++asked}`) =>
      plan(CALLER, { title, feature: "f", project: "shop" }, sandbox);
    const startsOf = () => calls.filter((each) => each.call === "start");
    const attachesOf = () =>
      calls.filter((each) => each.call === "workers" && each.body["attach"] !== undefined);
    return {
      spawn,
      plan,
      calls,
      startsOf,
      attachesOf,
      online,
      seated,
      claims,
      deps,
      refuse,
      handed,
    };
  });

export const prepare = (planned: {
  readonly prepare: Effect.Effect<unknown, unknown, Scope.Scope>;
}) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const ready = yield* planned.prepare.pipe(Scope.provide(scope), Effect.exit);
    return { ready, close: Scope.close(scope, Exit.void) };
  });

export const failure = <A>(exit: Exit.Exit<A, unknown>) =>
  Exit.isFailure(exit) ? String(exit.cause) : "placed";

/** A ledger row of a worker done with nothing pending. */
export const DONE = {
  state: "delivered",
  status: "idle",
  pendingRequests: [],
  userIntervened: false,
};

export const joinedWorkerMachine = (name: string, more: object = {}) => ({
  id: `m-${name}`,
  name,
  onDemand: "worker",
  via: SERVER.origin,
  ...more,
});
export const sharedOn = (name: string, seat: string) => ({
  machine: name,
  packing: "shared" as const,
  seat,
});
