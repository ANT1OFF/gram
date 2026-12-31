import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { createHash, randomBytes } from "node:crypto";
import type { OnDemandHosts } from "./on-demand.ts";
import { callOutside } from "./outside.ts";

/**
 * Who is on a worker's machine, as its provider keeps it (docs/EMBEDDING.md, "Several workers on
 * one machine"). A provider that says how many workers a machine of each size is for (`sharing` in
 * its choices) takes these calls, and holds a machine to rules this Gram alone could get wrong:
 * its cap, one orchestrator, one environment, and never a machine started as exclusive. It also
 * keeps a machine while a worker is still on it. A provider that says nothing takes none of them,
 * and this Gram's own cap is all there is.
 */

/** How a machine may be shared, as its start says it. */
export const MachineSharing = Schema.Literals(["own", "exclusive", "dedicated", "shared"]);
export type MachineSharing = typeof MachineSharing.Type;
export const isMachineSharing = Schema.is(MachineSharing);

const SHORT = /^[a-z0-9][a-z0-9-]{0,39}$/;
const NAME = /^worker-[a-z0-9]{8,16}$/;
const SEAT = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const MAX_SEATS = 64;
const MAX_MACHINES = 64;

/**
 * A release a provider held back: it still holds seats on the machine, so the machine is kept. Not
 * a failure to tell: the seats of workers whose work is over are given up, and it is told again
 * (`worker-seat-upkeep.ts`).
 */
export class ReleaseOccupied extends Error {
  constructor() {
    super("the server still holds workers' seats on it");
  }
}

/** Whether a release's answer says the machine was kept for the seats on it. */
export const releaseOccupied = (body: unknown): boolean =>
  typeof body === "object" &&
  body !== null &&
  (body as { applied?: unknown }).applied === false &&
  (body as { code?: unknown }).code === "occupied";

/** A new seat: what a provider knows one worker by on its machine. Opaque there. */
export const newSeat = (): string => randomBytes(8).toString("hex");

/**
 * The seat of the worker a request makes: the same for each try of one `clientRequestId`, so a
 * retry holds the place its first try did and never stands in its own way.
 */
export const requestSeat = (orchestrator: string, clientRequestId: string): string =>
  createHash("sha256")
    .update(`seat\n${orchestrator}\n${clientRequestId}`)
    .digest("hex")
    .slice(0, 16);

export const isSeat = (value: unknown): value is string =>
  typeof value === "string" && SEAT.test(value);

/** What is asked of a machine's seats: one to take, some to give up, or neither (a read). */
export interface WorkerSeatsAsk {
  readonly name: string;
  /** The orchestrator that places the worker; needed to take a seat. */
  readonly orchestrator?: string | undefined;
  readonly attach?:
    | {
        readonly worker: string;
        /** The environment the worker is meant for, when its spawn named one. */
        readonly environment?: string | undefined;
        /**
         * The worker moved here from another of the provider's machines (`WorkerMoved`), for a
         * provider that says `sharing.moves`. Its seat there is given up in the same call.
         */
        readonly movedFrom?: WorkerMoved | undefined;
        /**
         * The worker moved here from the person's own computer, for a provider that says
         * `sharing.movesUp`: its one branch, and the commit the computer last knew it at, with
         * the pull request it is the head of where the provider says `movesUpPullRequests`.
         */
        readonly movedUp?: WorkerMovedUp | undefined;
      }
    | undefined;
  readonly detach?: ReadonlyArray<string> | undefined;
}

/**
 * Where a worker that takes a seat came from, and what goes with it: the machine it left, its
 * seat there, and the branches this Gram gave it, each by the repository it is in (`host/owner/
 * name`, lower case). The names are this Gram's own record of the worktrees it made for the
 * worker, never an agent's words.
 */
export interface WorkerMoved {
  readonly name: string;
  readonly seat?: string | undefined;
  readonly branches: ReadonlyArray<{ readonly repository: string; readonly branch: string }>;
}

/** The one branch a worker moved up from its person's computer brings (`attach.movedUp`). */
export interface WorkerMovedUp {
  readonly branches: ReadonlyArray<{
    readonly repository: string;
    readonly branch: string;
    readonly head: string;
    /**
     * The open pull request whose head the branch is, at `head`, as GitHub had it: the provider
     * proves the branch on GitHub's own record before the machine pushes it. Absent: the branch
     * alone, on this computer's own proof, as before.
     */
    readonly pullRequest?: number | undefined;
  }>;
}

const MAX_MOVED_BRANCHES = 16;
const REPOSITORY = /^[a-z0-9.-]{1,253}(?:\/[A-Za-z0-9._-]{1,100}){2}$/;
const movedIsWellFormed = (moved: WorkerMoved) =>
  NAME.test(moved.name) &&
  (moved.seat === undefined || isSeat(moved.seat)) &&
  moved.branches.length <= MAX_MOVED_BRANCHES &&
  moved.branches.every(
    (each) =>
      REPOSITORY.test(each.repository) &&
      each.branch.length > 0 &&
      each.branch.length <= 255 &&
      !/[\0\n\r ~^:?*[\\]/.test(each.branch),
  );

/** Why a provider gave a worker no seat. `other`: a refusal this Gram has no word for. */
export type SeatRefusal = typeof KnownSeatRefusal.Type | "other";
const KnownSeatRefusal = Schema.Literals([
  "machine_full",
  "exclusive",
  "other_orchestrator",
  "environment_mismatch",
  "released",
  "pausing",
]);
const isKnownSeatRefusal = Schema.is(KnownSeatRefusal);

/**
 * Why a provider says a machine under its cap takes no more workers: too little memory left for
 * one more heavy step (`headroom`), or no fresh reading of it (`unmeasured`). Either way another
 * machine may well have room, where a full count says the same of every machine its size.
 */
export const MachineFullReason = Schema.Literals(["headroom", "unmeasured"]);
export type MachineFullReason = typeof MachineFullReason.Type;
const isMachineFullReason = Schema.is(MachineFullReason);

/**
 * How an ask about a machine's seats came out. `none`: the provider keeps no seats, or knows no
 * such machine, so nothing was taken or given up. `unknown`: no answer, or one that says nothing,
 * so whether a seat was taken isn't known.
 */
export type WorkerSeats =
  | {
      readonly kind: "seats";
      readonly workers: ReadonlyArray<string>;
      readonly cap?: number;
      readonly size?: string;
      readonly mode?: MachineSharing;
      /** For an attach that said where the worker came from: how many branches went with it. */
      readonly moved?: { readonly branches: number };
    }
  | {
      readonly kind: "refused";
      readonly code: SeatRefusal;
      readonly message: string;
      readonly cap?: number;
      readonly workers?: ReadonlyArray<string>;
      /** Why a machine under its cap is full (`machine_full` only); absent, by its count. */
      readonly reason?: MachineFullReason;
    }
  | { readonly kind: "none" }
  | { readonly kind: "unknown"; readonly message: string };

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.length > 0 && value.length <= max && !/[\0\n\r]/.test(value)
    ? value
    : undefined;

const seatsIn = (value: unknown): ReadonlyArray<string> | undefined =>
  Array.isArray(value) ? value.slice(0, MAX_SEATS).filter(isSeat) : undefined;

const capIn = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_SEATS
    ? value
    : undefined;

const sharingIn = (value: unknown): MachineSharing | undefined =>
  isMachineSharing(value) ? value : undefined;

/** A provider's answer about a machine's seats, read field by field. */
export const parseSeatsAnswer = (status: number, body: unknown): WorkerSeats => {
  const fields = Predicate.isObject(body) ? body : {};
  const workers = seatsIn(fields["workers"]);
  const cap = capIn(fields["cap"]);
  if (status >= 200 && status < 300 && workers !== undefined) {
    const size = fields["size"];
    const mode = sharingIn(fields["mode"]);
    const moved = Predicate.isObject(fields["moved"]) ? fields["moved"]["branches"] : undefined;
    return {
      kind: "seats",
      workers,
      ...(cap === undefined ? {} : { cap }),
      ...(typeof size === "string" && SHORT.test(size) ? { size } : {}),
      ...(mode === undefined ? {} : { mode }),
      ...(typeof moved === "number" && Number.isInteger(moved) && moved >= 0
        ? { moved: { branches: moved } }
        : {}),
    };
  }
  if (status === 404 || status === 501) return { kind: "none" };
  if (status === 409) {
    const code = fields["code"];
    const reason = fields["reason"];
    return {
      kind: "refused",
      code: isKnownSeatRefusal(code) ? code : "other",
      message: text(fields["message"], 300) ?? "The machine takes no more workers.",
      ...(cap === undefined ? {} : { cap }),
      ...(workers === undefined ? {} : { workers }),
      ...(code === "machine_full" && isMachineFullReason(reason) ? { reason } : {}),
    };
  }
  if (status >= 400 && status < 500)
    return {
      kind: "refused",
      code: "other",
      message: text(fields["message"], 300) ?? `The server answered ${status}.`,
    };
  return { kind: "unknown", message: `The server answered ${status}.` };
};

const seatsAreWellFormed = (ask: WorkerSeatsAsk) =>
  NAME.test(ask.name) &&
  (ask.attach === undefined ||
    (isSeat(ask.attach.worker) &&
      (ask.attach.environment === undefined || text(ask.attach.environment, 64) !== undefined) &&
      (ask.attach.movedFrom === undefined || movedIsWellFormed(ask.attach.movedFrom)) &&
      (ask.attach.movedUp === undefined ||
        (ask.attach.movedFrom === undefined &&
          ask.attach.movedUp.branches.length === 1 &&
          movedIsWellFormed({ name: ask.name, branches: ask.attach.movedUp.branches }) &&
          ask.attach.movedUp.branches.every(
            (each) =>
              /^[0-9a-f]{40}$/.test(each.head) &&
              (each.pullRequest === undefined ||
                (Number.isSafeInteger(each.pullRequest) && each.pullRequest > 0)),
          ))))) &&
  (ask.detach ?? []).every(isSeat) &&
  (ask.detach ?? []).length <= MAX_SEATS;

/** The body an ask about seats is sent with, from either provider. */
export const seatsBody = (ask: WorkerSeatsAsk): Record<string, unknown> => ({
  name: ask.name,
  ...(ask.orchestrator === undefined ? {} : { orchestrator: ask.orchestrator.slice(0, 200) }),
  ...(ask.attach === undefined
    ? {}
    : {
        attach: {
          worker: ask.attach.worker,
          ...(ask.attach.environment === undefined ? {} : { environment: ask.attach.environment }),
          ...(ask.attach.movedFrom === undefined
            ? {}
            : {
                movedFrom: {
                  name: ask.attach.movedFrom.name,
                  ...(ask.attach.movedFrom.seat === undefined
                    ? {}
                    : { seat: ask.attach.movedFrom.seat }),
                  branches: ask.attach.movedFrom.branches.map(({ repository, branch }) => ({
                    repository,
                    branch,
                  })),
                },
              }),
          ...(ask.attach.movedUp === undefined
            ? {}
            : {
                movedUp: {
                  branches: ask.attach.movedUp.branches.map(
                    ({ repository, branch, head, pullRequest }) => ({
                      repository,
                      branch,
                      head,
                      ...(pullRequest === undefined ? {} : { pullRequest }),
                    }),
                  ),
                },
              }),
        },
      }),
  ...(ask.detach === undefined || ask.detach.length === 0 ? {} : { detach: [...ask.detach] }),
});

/** A provider's answer to a call, or why none came. */
export type SeatsAnswer =
  | { readonly status: number; readonly body: unknown }
  | { readonly failed: string };

/** Asks a provider about a machine's seats (`send`), or refuses an ask that isn't well formed. */
export const askSeats = <R>(
  ask: WorkerSeatsAsk,
  send: Effect.Effect<SeatsAnswer, never, R>,
): Effect.Effect<WorkerSeats, never, R> =>
  seatsAreWellFormed(ask)
    ? Effect.map(send, (answered) =>
        "failed" in answered
          ? { kind: "unknown" as const, message: answered.failed }
          : parseSeatsAnswer(answered.status, answered.body),
      )
    : Effect.succeed({
        kind: "refused" as const,
        code: "other" as const,
        message: "That isn't a machine or a worker to place.",
      });

const answerOf = (response: Response) =>
  Effect.promise(() =>
    response
      .json()
      .catch(() => undefined)
      .then((body: unknown) => ({ status: response.status, body })),
  );

/** Asks the embedder's provider about a machine's seats (`POST /hosts/workers`). */
export const seatsOnMachine = (hosts: OnDemandHosts, owner: string, ask: WorkerSeatsAsk) =>
  askSeats(
    ask,
    callOutside("host provider", hosts.provider, {
      method: "POST",
      path: "/hosts/workers",
      json: { kind: "worker", owner, ...seatsBody(ask) },
      accept: [400, 403, 404, 409, 501, 503],
      timeoutMs: 15_000,
    }).pipe(
      Effect.flatMap(answerOf),
      Effect.catch((failure) => Effect.succeed({ failed: failure.message })),
    ),
  );

/** A worker's machine as its provider describes it, with who it says is on it. */
export interface ProvidedWorkerMachine {
  readonly name: string;
  readonly size?: string;
  /** The size it holds now, when that is more than it started at. */
  readonly held?: string;
  readonly architecture?: string;
  readonly isolation?: string;
  readonly environment?: string;
  readonly running: boolean;
  readonly mode?: MachineSharing;
  /** The orchestrator it was started for. */
  readonly orchestrator?: string;
  readonly cap?: number;
  readonly workers: ReadonlyArray<string>;
  /** What it uses now, where the provider measures it: absent, it was not measured. */
  readonly usage?: MachineUsage;
  /** Its work was said to be over there, where the provider says so. */
  readonly released?: true;
}

/**
 * A worker machine's use as its provider measured it (docs/EMBEDDING.md, "What the provider
 * keeps"): each figure only where it was read. Shown as it is said, and only planned with: the
 * provider alone admits a worker to a machine.
 */
export interface MachineUsage {
  /** CPU in use, in cores. */
  readonly cpu?: number;
  readonly memoryGb?: number;
  readonly cpuRequest?: number;
  readonly cpuLimit?: number;
  readonly memoryRequestGb?: number;
  readonly memoryLimitGb?: number;
  readonly diskGb?: number;
  readonly diskSizeGb?: number;
  /** When the figures were read, as an ISO time. */
  readonly at?: string;
  /** Whether the provider would take one more worker there now, by its own rule. */
  readonly room?: boolean;
  /**
   * Since when the machine has been short of CPU (the node can't give it what it uses) or of
   * memory (near its limit), as ISO times; a kind left out is not short. Absent: not said.
   */
  readonly pressure?: { readonly cpu?: string; readonly memory?: string };
}

const USAGE_AMOUNTS = [
  "cpu",
  "memoryGb",
  "cpuRequest",
  "cpuLimit",
  "memoryRequestGb",
  "memoryLimitGb",
  "diskGb",
  "diskSizeGb",
] as const;

const MAX_AMOUNT = 1_000_000;

const amount = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

const timeIn = (value: unknown): string | undefined =>
  typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value))
    ? value
    : undefined;

/** A provider's `usage` of a machine, read field by field. Undefined: none of it could be read. */
export const parseMachineUsage = (given: unknown): MachineUsage | undefined => {
  if (!Predicate.isObject(given)) return undefined;
  const usage: Record<string, unknown> = {};
  for (const key of USAGE_AMOUNTS) {
    const value = amount(given[key]);
    if (value !== undefined && value <= MAX_AMOUNT) usage[key] = value;
  }
  const at = timeIn(given["at"]);
  if (at !== undefined) usage["at"] = at;
  if (typeof given["room"] === "boolean") usage["room"] = given["room"];
  const said = given["pressure"];
  if (Predicate.isObject(said)) {
    const cpu = timeIn(said["cpu"]);
    const memory = timeIn(said["memory"]);
    usage["pressure"] = {
      ...(cpu === undefined ? {} : { cpu }),
      ...(memory === undefined ? {} : { memory }),
    };
  }
  return Object.keys(usage).length === 0 ? undefined : usage;
};

/** A provider's list of a person's worker machines, read field by field. Undefined: it lists none. */
export const parseProvidedMachines = (
  status: number,
  body: unknown,
): ReadonlyArray<ProvidedWorkerMachine> | undefined => {
  if (status < 200 || status >= 300 || typeof body !== "object" || body === null) return undefined;
  const listed = (body as { machines?: unknown }).machines;
  if (!Array.isArray(listed)) return undefined;
  const machines: ProvidedWorkerMachine[] = [];
  for (const raw of listed.slice(0, MAX_MACHINES)) {
    if (!Predicate.isObject(raw)) continue;
    const entry = raw;
    const name = entry["name"];
    if (typeof name !== "string" || !NAME.test(name)) continue;
    const short = (key: string) => {
      const value = entry[key];
      return typeof value === "string" && SHORT.test(value) ? value : undefined;
    };
    const size = short("size");
    const held = short("held");
    const architecture = short("architecture");
    const isolation = short("isolation");
    const environment = text(entry["environment"], 64);
    const mode = sharingIn(entry["mode"]);
    const orchestrator = text(entry["orchestrator"], 200);
    const cap = capIn(entry["cap"]);
    const usage = parseMachineUsage(entry["usage"]);
    machines.push({
      name,
      ...(size === undefined ? {} : { size }),
      ...(held === undefined ? {} : { held }),
      ...(architecture === undefined ? {} : { architecture }),
      ...(isolation === undefined ? {} : { isolation }),
      ...(environment === undefined ? {} : { environment }),
      running: entry["running"] === true,
      ...(mode === undefined ? {} : { mode }),
      ...(orchestrator === undefined ? {} : { orchestrator }),
      ...(cap === undefined ? {} : { cap }),
      workers: seatsIn(entry["workers"]) ?? [],
      ...(usage === undefined ? {} : { usage }),
      ...(entry["released"] === true ? { released: true as const } : {}),
    });
  }
  return machines;
};

/** Asks the embedder's provider for a person's worker machines (`POST /hosts/machines`). */
export const providedMachines = (hosts: OnDemandHosts, owner: string) =>
  callOutside("host provider", hosts.provider, {
    method: "POST",
    path: "/hosts/machines",
    json: { kind: "worker", owner },
    accept: [400, 403, 404, 501, 503],
    timeoutMs: 15_000,
  }).pipe(
    Effect.flatMap(answerOf),
    Effect.map(({ status, body }) => parseProvidedMachines(status, body)),
    Effect.catch(() => Effect.succeed(undefined)),
  );
