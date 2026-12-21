import {
  errnoCode,
  fieldsOf,
  hostListing,
  resolveSessionModel,
  type ModelRef,
  type WorkerPacking,
  type WorkerPlacement,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { createHash, randomBytes } from "node:crypto";
import {
  choicesFor,
  type OnDemandChoice,
  type OnDemandChoices,
  type OnDemandHosts,
} from "./on-demand.ts";
import { callOutside } from "./outside.ts";
import {
  type MachineSharing,
  type ProvidedWorkerMachine,
  providedMachines,
  seatsOnMachine,
  type WorkerSeats,
  type WorkerSeatsAsk,
} from "./worker-seats.ts";
import * as Predicate from "effect/Predicate";

/** What an orchestrator asks of a worker's own machine. Short ids, as the provider offers them. */
export interface WorkerMachineAsk {
  /** The person whose orchestrator asks: the machine is theirs. */
  readonly owner: string;
  /** The name it registers under, which the worker is then placed on. */
  readonly name: string;
  /** The orchestrator thread, for the provider's record. */
  readonly orchestrator: string;
  /** The worker's title, for the provider's record and its machine's label. */
  readonly title: string;
  readonly size?: string | undefined;
  readonly architecture?: string | undefined;
  /** How strongly it is kept from other machines, by the provider's id for it (a VM, say). */
  readonly isolation?: string | undefined;
  /** What the machine installs, sets and may reach as it starts, by the provider's id for it. */
  readonly environment?: string | undefined;
  /**
   * How it may be shared, told only to a provider that keeps who is on each machine
   * (`WorkerMachineSource.sharing`); another's start would refuse the field.
   */
  readonly sharing?: MachineSharing | undefined;
  /**
   * The repositories the machine is started for, as GitHub's `owner/name`: those its one worker is
   * briefed to work in, so the provider may start it from a disk prepared for them. Told only to
   * the embedder's provider (`options.repositories`), which ignores it if it doesn't know it.
   */
  readonly repositories?: ReadonlyArray<string> | undefined;
}

/** A machine an orchestrator already has for its workers, as the provider reports it. */
export interface WorkerMachineHeld {
  readonly name: string;
  readonly size?: string;
  readonly architecture?: string;
  readonly running: boolean;
  /** It takes room of the total now, as the provider says; one that doesn't say: `running`. */
  readonly holds?: boolean;
  /** Its work was said to be over: its disk is kept only until the provider reclaims it. */
  readonly released?: boolean;
  /** How many workers are seated on it, where the provider keeps seats. */
  readonly workers?: number;
}

/** CPU and memory, as the provider counts them. */
export interface Resources {
  readonly cpu: number;
  readonly memoryGb: number;
}

export type WorkerMachineStart =
  | { readonly kind: "started"; readonly name: string }
  | {
      readonly kind: "over-total";
      readonly message: string;
      readonly asked?: Resources;
      readonly inUse?: Resources;
      readonly total?: Resources;
      readonly machines: ReadonlyArray<WorkerMachineHeld>;
    }
  | {
      readonly kind: "refused";
      readonly message: string;
      /** No answer came: the provider may have started it all the same. */
      readonly unknown?: true;
    };

const SHORT = /^[a-z0-9][a-z0-9-]{0,39}$/;
const NAME = /^worker-[a-z0-9]{8,16}$/;

/**
 * The name a worker's machine registers under. With a request id, the same for a retry of the same
 * spawn, so a retry finds the machine its first try asked for instead of asking for another.
 */
export const workerMachineName = (orchestrator: string, clientRequestId?: string): string =>
  `worker-${
    clientRequestId === undefined
      ? randomBytes(5).toString("hex")
      : createHash("sha256")
          .update(`${orchestrator}\n${clientRequestId}`)
          .digest("hex")
          .slice(0, 10)
  }`;

export const isWorkerMachineName = (name: string) => NAME.test(name);

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.length > 0 && value.length <= max && !/[\0\n\r]/.test(value)
    ? value
    : undefined;

const resources = (value: unknown): Resources | undefined => {
  if (!Predicate.isObject(value)) return undefined;
  const { cpu, memoryGb } = value;
  return typeof cpu === "number" &&
    Number.isFinite(cpu) &&
    cpu >= 0 &&
    typeof memoryGb === "number" &&
    Number.isFinite(memoryGb) &&
    memoryGb >= 0
    ? { cpu, memoryGb }
    : undefined;
};

/** The provider's answer when the ask would go over the person's total, read field by field. */
export const parseOverTotal = (
  value: unknown,
): Extract<WorkerMachineStart, { kind: "over-total" }> => {
  const body = Predicate.isObject(value) ? value : {};
  const asked = resources(body["asked"]);
  const inUse = resources(body["inUse"]);
  const total = resources(body["total"]);
  const listed = Array.isArray(body["machines"]) ? body["machines"].slice(0, 64) : [];
  const machines: WorkerMachineHeld[] = [];
  for (const raw of listed) {
    if (!Predicate.isObject(raw)) continue;
    const entry = raw;
    const name = entry["name"];
    if (typeof name !== "string" || !NAME.test(name)) continue;
    const size = entry["size"];
    const architecture = entry["architecture"];
    const holds = entry["holds"];
    const workers = entry["workers"];
    machines.push({
      name,
      ...(typeof size === "string" && SHORT.test(size) ? { size } : {}),
      ...(typeof architecture === "string" && SHORT.test(architecture) ? { architecture } : {}),
      running: entry["running"] === true,
      ...(typeof holds === "boolean" ? { holds } : {}),
      ...(entry["released"] === true ? { released: true } : {}),
      ...(typeof workers === "number" && Number.isSafeInteger(workers) && workers >= 0
        ? { workers }
        : {}),
    });
  }
  return {
    kind: "over-total",
    message:
      text(body["message"], 300) ??
      "That would take your workers' machines past the total you allow them.",
    ...(asked === undefined ? {} : { asked }),
    ...(inUse === undefined ? {} : { inUse }),
    ...(total === undefined ? {} : { total }),
    machines,
  };
};

/** The fields of a worker's own machine an orchestrator picks, by the provider's choice id. */
export const WORKER_MACHINE_PICKS = ["size", "architecture", "isolation", "environment"] as const;
export type WorkerMachinePick = (typeof WORKER_MACHINE_PICKS)[number];

const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * Each pick as the provider's option id, from what an orchestrator wrote: the id itself, or an
 * option's label or short label ("No Internet", "x86", "VM"), case and punctuation aside. A pick
 * the provider offers no option for is refused with the options it offers, so the orchestrator can
 * name one; with no choices offered, each pick goes to the provider as written, which decides.
 */
export const resolveWorkerPicks = (
  offered: ReadonlyArray<OnDemandChoice> | undefined,
  picks: Partial<Record<WorkerMachinePick, string | undefined>>,
):
  | { readonly picks: Partial<Record<WorkerMachinePick, string>> }
  | { readonly refused: string } => {
  const resolved: Partial<Record<WorkerMachinePick, string>> = {};
  for (const key of WORKER_MACHINE_PICKS) {
    const asked = picks[key]?.trim();
    if (asked === undefined || asked === "") continue;
    const choice = offered?.find((each) => each.id === key);
    if (choice === undefined) {
      resolved[key] = asked;
      continue;
    }
    const usable = choice.options;
    const wanted = plain(asked);
    const found =
      usable.find((option) => option.id === asked) ??
      usable.find(
        (option) =>
          plain(option.id) === wanted ||
          plain(option.label) === wanted ||
          (option.short !== undefined && plain(option.short) === wanted),
      );
    if (found === undefined)
      return {
        refused: `${choice.label}: ${asked} isn't offered here. Name one of: ${usable
          .map((option) =>
            option.label === option.id ? option.id : `${option.label} (${option.id})`,
          )
          .join(", ")}.`,
      };
    resolved[key] = found.id;
  }
  return { picks: resolved };
};

const refusedRequest = (status: number) => status >= 400 && status < 500;

/** The provider's answer to a start, or why none came. */
export type StartAnswer =
  | { readonly status: number; readonly body: unknown }
  | { readonly failed: string };

const askIsWellFormed = (ask: Omit<WorkerMachineAsk, "owner">) =>
  NAME.test(ask.name) &&
  (ask.size === undefined || SHORT.test(ask.size)) &&
  (ask.architecture === undefined || SHORT.test(ask.architecture)) &&
  (ask.isolation === undefined || SHORT.test(ask.isolation)) &&
  (ask.environment === undefined || SHORT.test(ask.environment));

/** An ask's picks as the provider takes them: by choice id, only those named. */
export const choicesOfAsk = (ask: Omit<WorkerMachineAsk, "owner">): Record<string, string> => ({
  ...(ask.size === undefined ? {} : { size: ask.size }),
  ...(ask.architecture === undefined ? {} : { architecture: ask.architecture }),
  ...(ask.isolation === undefined ? {} : { isolation: ask.isolation }),
  ...(ask.environment === undefined ? {} : { environment: ask.environment }),
});

/** An ask's sharing as a start carries it: only when one was named. */
export const sharingOfAsk = (ask: Pick<WorkerMachineAsk, "sharing">) =>
  ask.sharing === undefined ? {} : { sharing: { mode: ask.sharing } };

/**
 * A start, from whichever provider is asked (`send`). 409 is over the person's total; 403 or 404
 * is not allowed (the person or their organisation turned it off, or the provider starts none).
 * `codes`: a 409's `code` is read (a hosted server's `name_in_use`, `released` and others); an
 * embedder's provider's every 409 is over the total, as it always was.
 */
export const askWorkerMachine = <R>(
  ask: Omit<WorkerMachineAsk, "owner">,
  send: Effect.Effect<StartAnswer, never, R>,
  codes = true,
): Effect.Effect<WorkerMachineStart, never, R> =>
  Effect.gen(function* () {
    if (!askIsWellFormed(ask))
      return {
        kind: "refused",
        message: "That size, processor, kind or environment isn't one there is.",
      } as const;
    const answered = yield* send;
    if ("failed" in answered)
      return {
        kind: "refused",
        message: `The machine couldn't be asked for: ${answered.failed}`,
        unknown: true,
      } as const;
    const { status, body } = answered;
    if (status === 409 && !codes) return parseOverTotal(body);
    if (status === 409 && Predicate.isObject(body) && errnoCode(body) === "name_in_use")
      return {
        kind: "refused",
        message: `The machine name ${ask.name} was a machine's that the server has since reclaimed, so it isn't used again. Spawn again with another clientRequestId for a new machine, or leave out sandbox to run the worker on your machine.`,
      } as const;
    if (status === 409 && Predicate.isObject(body) && errnoCode(body) === "released")
      return {
        kind: "refused",
        message: `${ask.name} is still held as released there, after it was told it is working again. Try again in a minute, or spawn with another clientRequestId.`,
      } as const;
    const code = Predicate.isObject(body) ? errnoCode(body) : undefined;
    if (status === 409 && (code === undefined || code === "over_total"))
      return parseOverTotal(body);
    if (status === 409)
      return {
        kind: "refused",
        message: text(fieldsOf(body).get("message"), 300) ?? "The server refused that machine.",
      } as const;
    if (status === 403 || status === 404)
      return {
        kind: "refused",
        message:
          text(fieldsOf(body).get("message"), 300) ??
          "Workers' own machines are off here: put the worker on your own machine.",
      } as const;
    if (status < 200 || status >= 300)
      return {
        kind: "refused",
        message:
          (refusedRequest(status) ? text(fieldsOf(body).get("message"), 300) : undefined) ??
          `The machine couldn't be asked for: the server answered ${status}.`,
      } as const;
    return { kind: "started", name: ask.name } as const;
  });

/** Asks the embedder's provider for a worker's own machine (`POST /hosts/start`, `kind: "worker"`). */
export const startWorkerMachine = (hosts: OnDemandHosts, ask: WorkerMachineAsk) =>
  askWorkerMachine(
    ask,
    callOutside("host provider", hosts.provider, {
      method: "POST",
      path: "/hosts/start",
      json: {
        kind: "worker",
        owner: ask.owner,
        name: ask.name,
        options: {
          orchestrator: ask.orchestrator,
          title: ask.title.slice(0, 120),
          choices: choicesOfAsk(ask),
          ...sharingOfAsk(ask),
          ...(ask.repositories === undefined ? {} : { repositories: ask.repositories }),
        },
      },
      accept: [403, 404, 409],
      timeoutMs: 15_000,
    }).pipe(
      Effect.flatMap((response) =>
        Effect.promise(() =>
          response
            .json()
            .catch(() => undefined)
            .then((body: unknown) => ({ status: response.status, body })),
        ),
      ),
      Effect.catch((failure) => Effect.succeed({ failed: failure.message })),
    ),
    false,
  );

/**
 * What a worker's own machine is asked to hold for a while (`request_resources`): a size, by the
 * provider's id for it, or `null` to go back to the size it started at.
 */
export interface WorkerMachineResizeAsk {
  readonly name: string;
  readonly size: string | null;
  readonly holdMinutes?: number | undefined;
  readonly reason?: string | undefined;
  /**
   * The asking worker's seat on a machine it shares: the hold is then that worker's own, and the
   * machine holds the largest of its workers' holds. Told only to a provider that keeps seats.
   */
  readonly worker?: string | undefined;
}

/** How a resize came out, as the provider said. */
export type WorkerMachineResize =
  | {
      readonly kind: "resized";
      /**
       * - `grown`: in force now; `waiting`: asked, and its node applies it once it has room;
       * - `releasing`, `released`: going back, or back, to the size it started at;
       * - `infeasible`: its node can never hold it, and it kept the size it had.
       */
      readonly state: "grown" | "waiting" | "releasing" | "released" | "infeasible";
      readonly size?: string;
      /** The size it started at, which it goes back to. */
      readonly start?: string;
      /** Epoch ms the hold ends at. */
      readonly until?: number;
      readonly message?: string;
    }
  | { readonly kind: "refused"; readonly message: string };

type ResizedState = Extract<WorkerMachineResize, { kind: "resized" }>["state"];
const RESIZE_STATES: ReadonlyArray<ResizedState> = [
  "grown",
  "waiting",
  "releasing",
  "released",
  "infeasible",
];
const isResizedState = (state: unknown): state is ResizedState =>
  RESIZE_STATES.some((each) => each === state);

/** A provider's answer to a resize, read field by field. */
export const parseResizeAnswer = (status: number, body: unknown): WorkerMachineResize => {
  const fields = Predicate.isObject(body) ? body : {};
  const message = text(fields["message"], 300);
  const state = fields["state"];
  if (status >= 200 && status < 300 && isResizedState(state)) {
    const size = fields["size"];
    const start = fields["start"];
    const until = typeof fields["until"] === "string" ? Date.parse(fields["until"]) : Number.NaN;
    return {
      kind: "resized",
      state,
      ...(typeof size === "string" && SHORT.test(size) ? { size } : {}),
      ...(typeof start === "string" && SHORT.test(start) ? { start } : {}),
      ...(Number.isFinite(until) ? { until } : {}),
      ...(message === undefined ? {} : { message }),
    };
  }
  if (status === 404 && fields["code"] === undefined)
    return { kind: "refused", message: "Machines aren't resized there." };
  return {
    kind: "refused",
    message:
      message ??
      (status === 501
        ? "Machines aren't resized there."
        : `The machine couldn't be resized: the server answered ${status}.`),
  };
};

const resizeIsWellFormed = (ask: WorkerMachineResizeAsk) =>
  NAME.test(ask.name) && (ask.size === null || SHORT.test(ask.size));

/** The body a resize is asked with, from either provider. */
export const resizeBody = (ask: WorkerMachineResizeAsk): Record<string, unknown> => ({
  name: ask.name,
  size: ask.size,
  ...(ask.holdMinutes === undefined ? {} : { holdMinutes: ask.holdMinutes }),
  ...(ask.reason === undefined ? {} : { reason: ask.reason.slice(0, 200) }),
  ...(ask.worker === undefined ? {} : { worker: ask.worker }),
});

/** Asks a provider for a resize (`send`), or refuses one that isn't well formed. */
export const askResize = <R>(
  ask: WorkerMachineResizeAsk,
  send: Effect.Effect<StartAnswer, never, R>,
): Effect.Effect<WorkerMachineResize, never, R> =>
  resizeIsWellFormed(ask)
    ? Effect.map(send, (answered) =>
        "failed" in answered
          ? {
              kind: "refused" as const,
              message: `The machine couldn't be resized: ${answered.failed}`,
            }
          : parseResizeAnswer(answered.status, answered.body),
      )
    : Effect.succeed({ kind: "refused" as const, message: "That size isn't one there is." });

/** Asks the embedder's provider to resize a worker's own machine (`POST /hosts/resize`). */
export const resizeWorkerMachine = (
  hosts: OnDemandHosts,
  owner: string,
  ask: WorkerMachineResizeAsk,
) =>
  askResize(
    ask,
    callOutside("host provider", hosts.provider, {
      method: "POST",
      path: "/hosts/resize",
      json: { kind: "worker", owner, ...resizeBody(ask) },
      accept: [400, 403, 404, 409, 429, 501, 503],
      timeoutMs: 30_000,
    }).pipe(
      Effect.flatMap((response) =>
        Effect.promise(() =>
          response
            .json()
            .catch(() => undefined)
            .then((body: unknown) => ({ status: response.status, body })),
        ),
      ),
      Effect.catch((failure) => Effect.succeed({ failed: failure.message })),
    ),
  );

/** A joined machine as waiting for a worker's own reads it. */
export interface JoiningMachine {
  readonly id: string;
  readonly name: string;
  readonly owner?: string | undefined;
  readonly onDemand?: string | undefined;
  readonly onlineSince?: number | undefined;
}

/**
 * Waits for the machine asked for to join and come online, as its owner's worker machine. The id,
 * or undefined once `timeoutMs` has passed.
 */
export const awaitWorkerMachine = (
  machines: () => ReadonlyArray<JoiningMachine>,
  wanted: { readonly name: string; readonly owner: string },
  options: { readonly timeoutMs?: number; readonly everyMs?: number } = {},
) =>
  Effect.gen(function* () {
    const deadline = Date.now() + (options.timeoutMs ?? 5 * 60_000);
    for (;;) {
      const found = machines().find(
        (machine) =>
          machine.name === wanted.name &&
          machine.owner === wanted.owner &&
          machine.onDemand === "worker" &&
          machine.onlineSince !== undefined,
      );
      if (found !== undefined) return found.id;
      if (Date.now() >= deadline) return undefined;
      yield* Effect.sleep(options.everyMs ?? 2_000);
    }
  });

const amount = (r: Resources | undefined) =>
  r === undefined ? undefined : `${r.cpu} CPU · ${r.memoryGb} GB`;

const plural = (count: number) => (count === 1 ? "" : "s");
const NAMED_IDLE = 6;
const LISTED_HOLDING = 12;
const DECIDE =
  'Decide: wait for room (schedule_wake with condition threadFinished on a worker, then spawn again); put it on one of these machines (sandbox: {"shareWith": "<machine or threadId>"}); run it on your own machine (sandbox: {"own": false}); or ask for a smaller size.';

/**
 * What an orchestrator is told when a worker's machine would go over the total. It leads with
 * what frees room: the machines that hold room with no worker on them (seated, where the provider
 * says, else of this orchestrator's), to put the worker on or release. Then the provider's words,
 * the machines that hold room, and those that hold none in a line. A provider that says nothing of
 * `holds` is read by `running`, as it always was.
 */
export const overTotalWords = (
  over: Extract<WorkerMachineStart, { kind: "over-total" }>,
  workersOn: (machine: string) => ReadonlyArray<string>,
): string => {
  const holding = over.machines.filter((machine) => machine.holds ?? machine.running);
  const idle = holding.filter((machine) =>
    machine.workers === undefined ? workersOn(machine.name).length === 0 : machine.workers === 0,
  );
  const named = idle.slice(0, NAMED_IDLE).map((machine) => machine.name);
  const more = idle.length > NAMED_IDLE ? ` and ${idle.length - NAMED_IDLE} more` : "";
  const lines = [
    idle.length === 0
      ? holding.length === 0
        ? DECIDE
        : `Every machine that holds room has a worker on it. ${DECIDE}`
      : `${idle.length === 1 ? "One machine holds" : `${idle.length} machines hold`} room with no worker on ${idle.length === 1 ? "it" : "them"}: ${named.join(", ")}${more}. Put this worker on one (sandbox: {"shareWith": "${named[0]}"}), or release ${idle.length === 1 ? "it" : "them"} on the server, then spawn again.`,
    over.message,
    ...(over.inUse && over.total
      ? [`In use: ${amount(over.inUse)} of ${amount(over.total)}.`]
      : []),
    ...(over.asked ? [`This one asks ${amount(over.asked)}.`] : []),
  ];
  if (holding.length > 0) {
    lines.push("Your workers' machines that hold room:");
    for (const machine of holding.slice(0, LISTED_HOLDING)) {
      const on = workersOn(machine.name);
      const seated =
        on.length > 0
          ? on.join("; ")
          : machine.workers === undefined || machine.workers === 0
            ? "no live worker"
            : `${machine.workers} worker${machine.workers === 1 ? "" : "s"} seated`;
      lines.push(
        `- ${machine.name}: ${[machine.size, machine.architecture].filter(Boolean).join(", ") || "?"}, ${machine.running ? "running" : "stopped"}, ${seated}`,
      );
    }
    if (holding.length > LISTED_HOLDING)
      lines.push(`- and ${holding.length - LISTED_HOLDING} more`);
  }
  const none = over.machines.filter((machine) => machine.holds === false);
  if (none.length > 0) {
    const released = none.filter((machine) => machine.released === true).length;
    lines.push(
      `${none.length} stopped machine${plural(none.length)} hold${none.length === 1 ? "s" : ""} no room${released > 0 ? ` (${released} released: kept only until the server reclaims ${released === 1 ? "it" : "them"})` : ""}.`,
    );
  }
  const unsaid = over.machines.filter((machine) => machine.holds === undefined && !machine.running);
  if (unsaid.length > 0) lines.push(`${unsaid.length} stopped machine${plural(unsaid.length)}.`);
  if (idle.length > 0) lines.push(DECIDE);
  return lines.join("\n");
};

/**
 * What a worker's row shows of where `spawn_worker`'s `sandbox` put it: the machine, whether it
 * shares one, the choices named for it, and the orchestrator's reason.
 */
export const placementOf = (
  machine: string,
  sandbox: {
    readonly shareWith?: string | undefined;
    readonly isolation?: string | undefined;
    readonly architecture?: string | undefined;
    readonly size?: string | undefined;
    readonly environment?: string | undefined;
    readonly reason?: string | undefined;
  },
  packed: { readonly packing?: WorkerPacking | undefined; readonly seat?: string | undefined } = {},
): WorkerPlacement => {
  const picks = Object.fromEntries(
    (["isolation", "architecture", "size", "environment"] as const).flatMap((id) => {
      const value = sandbox[id];
      return value === undefined ? [] : [[id, value]];
    }),
  );
  const why = sandbox.reason?.trim();
  return {
    machine,
    ...(sandbox.shareWith === undefined && packed.packing !== "shared" ? {} : { shared: true }),
    ...(packed.packing === undefined ? {} : { packing: packed.packing }),
    ...(packed.seat === undefined ? {} : { seat: packed.seat }),
    ...(Object.keys(picks).length === 0 ? {} : { picks }),
    ...(why === undefined || why === "" ? {} : { why }),
  };
};

/** A joined machine as a provider reads it. */
export interface ProvidedMachine {
  readonly id: string;
  readonly name: string;
  readonly owner?: string | undefined;
  readonly onDemand?: string | undefined;
  readonly via?: string | undefined;
  /** The sign-in there it was asked for under (`PairedMachine.viaAccount`). */
  readonly viaAccount?: string | undefined;
  readonly onlineSince?: number | undefined;
}

/** Why waiting for a machine ended without it. */
export type ArrivalFailed = { readonly failed: string };

/**
 * What `sandbox` asks a worker machine of: the embedder's provider (`worker-machines.ts`), or a
 * hosted server the desktop app is signed in to (here).
 */
export interface WorkerMachineSource {
  /** Where the machines come from, as the orchestrator is told: a server's name. */
  readonly label: string;
  /** The provider's choices for this person, if it offers any. */
  readonly choices: Effect.Effect<OnDemandChoices | undefined>;
  /**
   * The models its machines run, where the provider says: a worker on any other is refused before
   * a machine is asked for. Undefined: it doesn't say, and the machine's host does once it joins.
   */
  readonly models: Effect.Effect<ReadonlyArray<OfferedModel> | undefined>;
  readonly start: (ask: Omit<WorkerMachineAsk, "owner">) => Effect.Effect<WorkerMachineStart>;
  /** Whether a joined machine is one this provider started for this orchestrator's person. */
  readonly theirs: (machine: ProvidedMachine) => boolean;
  /** Waits for the machine asked for to come online here: its id, or why not (`timeout`). */
  readonly arrive: (name: string) => Effect.Effect<string | ArrivalFailed>;
  /**
   * After a machine didn't come in time: what the orchestrator is told, having stopped it there and
   * forgotten it here where this provider does so.
   */
  readonly timedOut: (name: string) => Effect.Effect<string>;
  /**
   * Whether this provider gives a machine back when asked (`abandon`): the signed-in server does;
   * an embedder's provider keeps it, and its own retries and reclaim look after it, so a spawn it
   * held keeps its brief.
   */
  readonly givesBack: boolean;
  /**
   * Whose machines these are, as a bring-up of one is shared by name (`worker-sandbox.ts`): a
   * hosted server's, the server and the sign-in they are asked for under
   * (`workerMachineIdentity`). A try under another sign-in never joins a bring-up of this one's.
   */
  readonly identity?: string;
  /**
   * Tells the provider a machine this spawn reuses is working again, before it is waited on: one
   * released once its work was over sleeps until it is told so. Never fails. `gone`: the server
   * says it holds no such machine, so this spawn isn't placed there; nothing is forgotten of it.
   */
  readonly unrelease: (name: string) => Effect.Effect<"gone" | undefined>;
  /** The id of the machine registered here under `name`, when there is one. */
  readonly idOf: (name: string) => string | undefined;
  /**
   * Asks the provider to have a machine of its own hold a larger size for a while, or go back
   * (`request_resources`). Absent: this provider resizes nothing.
   */
  readonly resize?: (ask: WorkerMachineResizeAsk) => Effect.Effect<WorkerMachineResize>;
  /**
   * How many workers a machine of each size is for, by the provider's size id, where it keeps who
   * is on each machine. Undefined: it keeps none, so `seats` is never asked, no start carries
   * `sharing`, no resize a `worker`, and this Gram's own cap is all that bounds a machine.
   */
  readonly sharing: Effect.Effect<OnDemandChoices["sharing"]>;
  /** Takes or gives up seats on a machine, or reads them (`worker-seats.ts`). */
  readonly seats: (ask: WorkerSeatsAsk) => Effect.Effect<WorkerSeats>;
  /** The person's worker machines as the provider describes them. Undefined: it lists none. */
  readonly machines: Effect.Effect<ReadonlyArray<ProvidedWorkerMachine> | undefined>;
  /**
   * Gives back a machine started for a spawn that was then refused: stopped there and forgotten
   * here, where this provider does so. `unsettled`: its start's outcome isn't known, so the server
   * not knowing it yet ends nothing. `true`: nothing of it is left running; `false`: the server
   * hasn't confirmed stopping it, and is asked again until it does; nothing: this provider gives
   * nothing back.
   */
  readonly abandon: (
    name: string,
    options?: { readonly unsettled?: boolean },
  ) => Effect.Effect<boolean | void>;
}

/** A hosted server's machines' `WorkerMachineSource.identity`: its origin and the sign-in's mark. */
export const workerMachineIdentity = (origin: string, account: string | undefined) =>
  JSON.stringify([origin, account ?? null]);

/** A model a provider's machines run, as its choices list it: `opus` running `claude-opus-…`. */
export interface OfferedModel {
  readonly agent: string;
  readonly id: string;
  readonly resolvedId?: string;
  readonly label?: string;
}

const AGENT = /^[a-z][a-z0-9-]{0,23}$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:[\]/-]{0,119}$/;
const MAX_MODELS = 32;

/** The `models` of a provider's choices, read field by field. Undefined: it lists none. */
export const parseOfferedModels = (value: unknown): ReadonlyArray<OfferedModel> | undefined => {
  const listed = Predicate.isObject(value) ? fieldsOf(value).get("models") : undefined;
  if (!Array.isArray(listed)) return undefined;
  const models: OfferedModel[] = [];
  for (const raw of listed.slice(0, MAX_MODELS)) {
    if (!Predicate.isObject(raw)) continue;
    const entry = raw;
    const agent = entry["agent"];
    const id = entry["id"];
    if (
      typeof agent !== "string" ||
      !AGENT.test(agent) ||
      typeof id !== "string" ||
      !MODEL_ID.test(id)
    )
      continue;
    const resolvedId = entry["resolvedId"];
    const label = text(entry["label"], 60);
    models.push({
      agent,
      id,
      ...(typeof resolvedId === "string" && MODEL_ID.test(resolvedId) ? { resolvedId } : {}),
      ...(label === undefined ? {} : { label }),
    });
  }
  return models.length === 0 ? undefined : models;
};

const CONCRETE_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9.]+)*-[0-9][a-z0-9.[\]-]*$/i;

/**
 * Why a worker pinned to one model's own id (`named`) can't run on a machine whose listing runs it
 * as `chosen.model` through another id: a desktop alias matched the pin, and the machine's own
 * alias runs another model. Undefined when it runs what was named, or nothing concrete was named.
 */
export const pinRefusal = (
  label: string,
  rows: ReadonlyArray<{ readonly id: string; readonly resolvedId?: string }>,
  named: string | undefined,
  chosen: { readonly agent: string; readonly model: string },
): string | undefined => {
  if (named === undefined) return undefined;
  const colon = named.indexOf(":");
  const wanted = (colon === -1 ? named : named.slice(colon + 1)).trim().toLowerCase();
  if (!CONCRETE_ID.test(wanted)) return undefined;
  const launched = chosen.model.toLowerCase();
  const row =
    rows.find((each) => each.id.toLowerCase() === launched) ?? hostListing(rows, chosen.model);
  if (row === undefined) return undefined;
  const runs = row.resolvedId ?? row.id;
  if (hostListing([{ id: runs.toLowerCase() }], wanted) !== undefined) return undefined;
  return `${label} runs ${chosen.agent}:${chosen.model} as ${runs}, not ${wanted}, so no worker is spawned and no machine is asked for. Name a model it runs as itself, or leave out sandbox to run it here.`;
};

/**
 * Why a worker on `chosen` can't have a machine from a provider whose machines run `models`, or
 * undefined when it can: the agent and model, by id or the id an alias runs, and never through a
 * gateway profile, which a machine of its own has no key for.
 */
export const modelRefusal = (
  label: string,
  models: ReadonlyArray<OfferedModel>,
  chosen: {
    readonly agent: string;
    readonly model: string;
    readonly profileId?: string | undefined;
  },
): string | undefined => {
  if (
    chosen.profileId === undefined &&
    hostListing(
      models.filter((model) => model.agent === chosen.agent),
      chosen.model,
    ) !== undefined
  )
    return undefined;
  const offered = models
    .map(
      (model) =>
        `${model.agent}:${model.id}${model.label === undefined ? "" : ` (${model.label})`}`,
    )
    .join(", ");
  return `${label}'s worker machines don't run ${chosen.agent}:${chosen.model}${chosen.profileId === undefined ? "" : " through a gateway profile"}, so no machine was asked for. They run ${offered}: name one of them as model, or leave out sandbox and the worker runs on your machine.`;
};

/**
 * Resolves a Claude family alias (`opus`, `sonnet`, `haiku`, `fable`) against a provider's offered
 * models to the newest offered exact pinned id of that family (never the alias). Non-Claude,
 * gateway, and already-pinned refs pass through unchanged.
 */
export const resolveOfferedModel = (
  models: ReadonlyArray<OfferedModel>,
  chosen: ModelRef,
): ModelRef => {
  const resolved = resolveSessionModel(
    chosen,
    models.filter((model) => model.agent === chosen.agent),
  );
  if (!resolved.ok || resolved.listed === undefined) return resolved.ok ? resolved.model : chosen;
  const exact = resolved.listed.resolvedId ?? resolved.listed.id;
  return exact === chosen.model ? chosen : { ...chosen, model: exact };
};

/** The embedder's host provider, for the person whose host the orchestrator is on. */
export const embeddedSource = (
  hosts: OnDemandHosts,
  owner: string,
  machines: () => ReadonlyArray<JoiningMachine>,
): WorkerMachineSource => ({
  label: "This deployment",
  choices: choicesFor(hosts, owner),
  models: Effect.succeed(undefined),
  start: (ask) => startWorkerMachine(hosts, { ...ask, owner }),
  resize: (ask) => resizeWorkerMachine(hosts, owner, ask),
  sharing: Effect.map(choicesFor(hosts, owner), (offered) => offered?.sharing),
  seats: (ask) => seatsOnMachine(hosts, owner, ask),
  machines: providedMachines(hosts, owner),
  theirs: (machine) => machine.onDemand === "worker" && machine.owner === owner,
  arrive: (name) =>
    awaitWorkerMachine(machines, { name, owner }).pipe(
      Effect.map((id) => id ?? { failed: "timeout" }),
    ),
  timedOut: (name) =>
    Effect.succeed(
      `The machine ${name} was asked for but hasn't come online yet. Spawn again with the same clientRequestId in a minute, or put the worker on your machine.`,
    ),
  givesBack: false,
  unrelease: () => Effect.succeed(undefined),
  idOf: (name) =>
    machines().find(
      (machine) =>
        machine.name === name && machine.owner === owner && machine.onDemand === "worker",
    )?.id,
  abandon: () => Effect.void,
});
