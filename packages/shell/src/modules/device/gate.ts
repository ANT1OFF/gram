import {
  DEVICE_ASK_WAIT_MS,
  type DeviceAllowedAs,
  type DeviceApproval,
  type DeviceAppResult,
  type DeviceExecEvent,
  type DeviceListResult,
  type DeviceReadResult,
  type DeviceRefusalReason,
  deviceCommandProblem,
  deviceTimeout,
  displayCommand,
} from "@gram/contracts";
import { type AppPayload, makeAppUse } from "./app-use.ts";
import type { Allowance } from "./beforehand.ts";
import type { DeviceLogEntry } from "./log.ts";
import type { Admitted, AskOutcome } from "./limits.ts";
import {
  listLentFolder,
  readLentFile,
  resolveLentFile,
  resolveLentFolder,
  resolveWorkingFolder,
} from "./folders.ts";
import { approvalHash, sameHash } from "./keys.ts";
import { type CommandResult, runCommand } from "./runner.ts";
import { makeAsking } from "./gate-asking.ts";
import { makeGateLog } from "./gate-log.ts";
import { askFields, fingerprint, type RequestBy } from "./request-by.ts";
import type {
  AskAnswer,
  AskRequest,
  DeviceGate,
  DeviceGateOptions,
  ExecPayload,
  FolderRequest,
  GateFolder,
  ListPayload,
  ReadPayload,
} from "./gate-types.ts";

export * from "./gate-log.ts";
export * from "./gate-types.ts";

/**
 * The device's gate: every request a hosted server makes of a lent machine passes here, in this
 * order, and the first check that fails answers it. Who is asking, whether the person is there,
 * a grant this device minted for this thread, what lending to this workspace allows, the request
 * itself, the folder and the path in it, how much the server has asked already, and then the
 * person, in a window the main process owns. What the person allowed is bound to a hash of what
 * the window showed, and what runs or is read is checked against it again just before.
 *
 * A request in a folder from a thread the server says works for the person (`standing`) needs no
 * grant. Where they allowed it beforehand (`beforehand`) it needs neither them there nor their
 * answer, and where they didn't, both. Everything else is checked the same.
 *
 * Nothing here draws a window or holds a connection: `ask` is the window, and the caller serves
 * `DeviceRpcs` over the dial and hands each request in.
 */

/** How many finished requests are remembered, so a repeat answers with how one ended. */
export const REQUESTS_REMEMBERED = 256;

type Refusal = { readonly kind: "refused"; readonly why: DeviceRefusalReason };
const refusal = (why: DeviceRefusalReason): Refusal => ({ kind: "refused", why });

const APP_STEP = "app-step";

interface Running {
  readonly kind: string;
  readonly fingerprint: string;
  readonly controller: AbortController;
  readonly events: Array<DeviceExecEvent>;
  readonly listeners: Set<(event: DeviceExecEvent) => void>;
  answer: Promise<unknown>;
  done: boolean;
  callers: number;
}

export const makeDeviceGate = (options: DeviceGateOptions): DeviceGate => {
  const requests = new Map<string, Running>();
  const run = options.run ?? runCommand;
  const askWaitMs = options.askWaitMs ?? DEVICE_ASK_WAIT_MS;
  const stoppedWith = new WeakMap<AbortSignal, "away" | "paused">();
  const allowedBeforehand = new WeakSet<AbortSignal>();
  const allowedAs = new WeakMap<AbortSignal, DeviceAllowedAs>();
  const asking = makeAsking((id) => {
    const request = requests.get(id);
    return request === undefined ? undefined : request.done ? "over" : "running";
  });
  const howAllowed = (signal: AbortSignal, allowance: Allowance | undefined) => ({
    ...(allowance === undefined ? {} : { standing: true as const }),
    allowed: allowance === undefined ? (allowedAs.get(signal) ?? "once") : ("beforehand" as const),
  });

  const takenBack = (signal: AbortSignal): Refusal | "withdrawn" => {
    const why = stoppedWith.get(signal);
    return why === undefined ? "withdrawn" : refusal(why);
  };

  const join = (entry: Running, left: AbortSignal | undefined) => {
    entry.callers += 1;
    if (left === undefined) return;
    const leave = () => {
      entry.callers -= 1;
      if (entry.callers <= 0 && !entry.done) entry.controller.abort();
    };
    if (left.aborted) leave();
    else left.addEventListener("abort", leave, { once: true });
  };

  const forget = () => {
    for (const [id, request] of requests) {
      if (requests.size <= REQUESTS_REMEMBERED) break;
      if (request.done) requests.delete(id);
    }
  };

  const { record, recordUnasked } = makeGateLog(options);

  const whoAndWhen = (
    payload: RequestBy,
    kind: DeviceLogEntry["kind"],
    how: "asked" | "beforehand" | "said-yes" = "asked",
  ): Refusal | undefined => {
    if (payload.actor.id !== options.personId) return refusal("not-for-this-person");
    const unlocked = options.unlocked ?? options.present;
    if (how === "beforehand") {
      if (options.awake?.() !== true) return refusal("away");
    } else if (how === "said-yes") {
      if (!unlocked()) return refusal("away");
    } else if (kind !== "app" && payload.standing === true) {
      if (!options.present()) return refusal("nobody-there");
    } else {
      if (payload.grant === undefined) return refusal("nobody-there");
      if (!options.present()) return refusal("away");
      const thread = {
        origin: options.origin,
        workspace: options.workspace,
        thread: payload.thread.id,
      };
      if (!options.grants.holds(payload.grant, thread, payload.waitedMs))
        return refusal("no-grant");
    }
    if (kind === "exec" && !options.capabilities().includes("exec")) return refusal("read-only");
    if (!options.capabilities().includes("read")) return refusal("read-only");
    if (options.limits.paused()) return refusal("paused");
    return undefined;
  };

  const admit = (payload: RequestBy): Admitted | Refusal => {
    const admitted = options.limits.admit(payload.thread.id);
    return typeof admitted === "string" ? refusal(admitted) : admitted;
  };

  const triesBeforehand = (payload: RequestBy): boolean =>
    options.beforehand !== undefined && payload.standing === true;

  const wroteAt = (payload: RequestBy): number =>
    payload.grant !== undefined &&
    options.grants.holds(
      payload.grant,
      { origin: options.origin, workspace: options.workspace, thread: payload.thread.id },
      payload.waitedMs,
    )
      ? payload.grant.grant.issuedAt
      : 0;

  const mayGoOn = async (
    payload: FolderRequest,
    kind: "exec" | "list" | "read",
    signal: AbortSignal,
  ): Promise<Refusal | { readonly admitted: Admitted; readonly allowance?: Allowance }> => {
    const { beforehand } = options;
    const tries = triesBeforehand(payload);
    if (tries) allowedBeforehand.add(signal);
    const early = whoAndWhen(payload, kind, tries ? "beforehand" : "asked");
    if (early !== undefined) return early;
    const folder = options.folders().get(payload.folderId);
    if (tries && beforehand !== undefined && folder !== undefined) {
      const allowance = await beforehand
        .allow(
          options.workspace,
          { id: payload.folderId, path: folder.path },
          { id: payload.thread.id },
        )
        .catch(() => undefined);
      if (allowance !== undefined) {
        const over = kind === "exec" ? options.limits.runUnasked() : () => undefined;
        if (over === undefined) {
          allowance.release();
          return refusal("too-many-requests");
        }
        const release = () => {
          over();
          allowance.release();
        };
        return { admitted: { settle: () => undefined }, allowance: { ...allowance, release } };
      }
    }
    if (tries) {
      allowedBeforehand.delete(signal);
      const attended = whoAndWhen(payload, kind);
      if (attended !== undefined) return attended;
    }
    const admitted = admit(payload);
    return "settle" in admitted ? { admitted } : admitted;
  };

  const stillAllowed = (
    payload: FolderRequest,
    kind: DeviceLogEntry["kind"],
    folder: GateFolder,
    signal: AbortSignal,
    allowance: Allowance | undefined,
  ): Refusal | "withdrawn" | undefined => {
    if (signal.aborted) return takenBack(signal);
    if (allowance?.ended.aborted === true) return refusal("nobody-there");
    const early = whoAndWhen(payload, kind, allowance === undefined ? "asked" : "beforehand");
    if (early !== undefined) return early;
    const now = options.folders().get(payload.folderId);
    if (
      now === undefined ||
      now.path !== folder.path ||
      now.device !== folder.device ||
      now.inode !== folder.inode
    )
      return refusal("outside-folders");
    return undefined;
  };

  const askPerson = async (
    request: AskRequest,
    admitted: Admitted,
    signal: AbortSignal,
    allowance?: Allowance,
  ): Promise<"allowed" | Refusal | "withdrawn"> => {
    if (allowance !== undefined) {
      admitted.settle("unasked");
      return "allowed";
    }
    if (signal.aborted) {
      admitted.settle(stoppedWith.has(signal) ? "stopped" : "withdrawn");
      return takenBack(signal);
    }
    const withdrawn = new AbortController();
    const onAbort = () => withdrawn.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((done) => {
      timer = setTimeout(() => done("late"), askWaitMs);
    });
    const aborted = new Promise<"aborted">((done) => {
      if (withdrawn.signal.aborted) done("aborted");
      withdrawn.signal.addEventListener("abort", () => done("aborted"), { once: true });
    });
    let outcome: AskOutcome = "refused";
    let answer: "allowed" | Refusal | "withdrawn" = refusal("not-allowed-by-person");
    try {
      const result = await Promise.race([
        Promise.resolve()
          .then(() =>
            options.ask(request, withdrawn.signal, () => {
              if (!withdrawn.signal.aborted) asking.starts(request.approval.requestId);
            }),
          )
          .catch((): AskAnswer => ({ allowed: false })),
        late,
        aborted,
      ]);
      if (result === "late") {
        outcome = "unanswered";
        answer = refusal("not-answered");
      } else if (result === "aborted" || signal.aborted) {
        outcome = stoppedWith.has(signal) ? "stopped" : "withdrawn";
        answer = takenBack(signal);
      } else if (
        result.allowed &&
        typeof result.hash === "string" &&
        sameHash(result.hash, request.hash)
      ) {
        outcome = "allowed";
        answer = "allowed";
        if (result.as !== undefined) allowedAs.set(signal, result.as);
      }
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      withdrawn.abort();
      asking.over(request.approval.requestId);
      admitted.settle(outcome);
    }
    return answer;
  };

  const approvalFor = (
    payload: FolderRequest,
    kind: DeviceApproval["kind"],
    folder: GateFolder,
    target: string,
    command: string,
    timeoutMs: number,
  ): { approval: DeviceApproval; hash: string } => {
    const approval: DeviceApproval = {
      origin: options.origin,
      workspace: options.workspace,
      requestId: payload.requestId,
      kind,
      folder: folder.path,
      target,
      command,
      timeoutMs,
    };
    return { approval, hash: approvalHash(approval) };
  };

  const once = <A>(
    kind: string,
    payload: RequestBy,
    left: AbortSignal | undefined,
    start: (signal: AbortSignal) => Promise<A>,
    changed: () => A,
    keeps = true,
  ): Promise<A> => {
    const print = fingerprint(kind, payload);
    const seen = requests.get(payload.requestId);
    if (seen !== undefined) {
      if (seen.fingerprint !== print) return Promise.resolve(changed());
      if (!seen.done) join(seen, left);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one request id with one fingerprint is one kind of request, whose answer has that kind's type
      return seen.answer as Promise<A>;
    }
    const controller = new AbortController();
    const entry: Running = {
      kind,
      fingerprint: print,
      controller,
      events: [],
      listeners: new Set(),
      answer: Promise.resolve(),
      done: false,
      callers: 0,
    };
    requests.set(payload.requestId, entry);
    join(entry, left);
    const answer = start(controller.signal).finally(() => {
      entry.done = true;
      asking.over(payload.requestId);
      if (!keeps) entry.answer = Promise.resolve(changed());
      forget();
    });
    entry.answer = answer;
    return answer;
  };

  const filesRequest = <A extends { readonly kind: string }>(
    kind: "list" | "read",
    payload: FolderRequest & { readonly path: string },
    signal: AbortSignal,
    resolve: (
      folder: GateFolder,
    ) => Promise<
      | { readonly ok: true; readonly path: string; readonly size?: number }
      | { readonly ok: false; readonly why: DeviceRefusalReason }
    >,
    fetch: (
      folder: GateFolder,
      target: { readonly path: string; readonly size?: number },
      how: ReturnType<typeof howAllowed>,
    ) => Promise<A | Refusal>,
  ): Promise<A | Refusal> =>
    (async () => {
      const goesOn = await mayGoOn(payload, kind, signal);
      const lent = options.folders().get(payload.folderId);
      if ("why" in goesOn) {
        recordUnasked(payload, kind, lent?.path ?? "", payload.path, goesOn.why);
        return goesOn;
      }
      const { admitted, allowance } = goesOn;
      allowance?.release();
      if (lent === undefined) {
        admitted.settle("unasked");
        recordUnasked(payload, kind, "", payload.path, "outside-folders");
        return refusal("outside-folders");
      }
      const folder = lent;
      const target = await resolve(folder);
      if (!target.ok) {
        admitted.settle("unasked");
        recordUnasked(payload, kind, folder.path, payload.path, target.why);
        return refusal(target.why);
      }
      const { approval, hash } = approvalFor(payload, kind, folder, target.path, "", 0);
      const answer = await askPerson(
        {
          approval,
          hash,
          folderLabel: folder.label,
          display: displayCommand(target.path),
          ...(target.size === undefined ? {} : { size: target.size }),
          ...askFields(payload, wroteAt(payload)),
        },
        admitted,
        signal,
        allowance,
      );
      const after =
        answer === "allowed" ? stillAllowed(payload, kind, folder, signal, allowance) : answer;
      if (after !== undefined) {
        void record(
          payload,
          kind,
          folder.path,
          target.path,
          after === "withdrawn" ? "withdrawn" : after.why,
        );
        return after === "withdrawn" ? refusal("not-answered") : after;
      }
      const fetched = await fetch(folder, target, howAllowed(signal, allowance));
      void record(
        payload,
        kind,
        folder.path,
        target.path,
        "why" in fetched ? fetched.why : "allowed",
        undefined,
        allowance,
      );
      return fetched;
    })();

  const list = (payload: ListPayload, left?: AbortSignal): Promise<DeviceListResult> =>
    once(
      "list",
      payload,
      left,
      (signal) =>
        filesRequest(
          "list",
          payload,
          signal,
          (folder) => resolveLentFolder(folder, payload.path),
          async (folder, target, how): Promise<DeviceListResult> => {
            const listed = await listLentFolder(folder, payload.path, payload.limit, target.path);
            return listed.ok
              ? {
                  kind: "listed",
                  ...how,
                  entries: [...listed.entries],
                  truncated: listed.truncated,
                }
              : refusal(listed.why);
          },
        ),
      () => refusal("changed-request"),
    );

  const read = (payload: ReadPayload, left?: AbortSignal): Promise<DeviceReadResult> =>
    once(
      "read",
      payload,
      left,
      (signal) =>
        filesRequest(
          "read",
          payload,
          signal,
          (folder) => resolveLentFile(folder, payload.path),
          async (folder, target, how): Promise<DeviceReadResult> => {
            const most = Math.min(payload.maxBytes, target.size ?? payload.maxBytes);
            if (most === 0) return { kind: "read", ...how, data: "", truncated: target.size === 0 };
            const file = await readLentFile(folder, payload.path, most, target.path);
            return file.ok
              ? {
                  kind: "read",
                  ...how,
                  data: file.data.toString("base64"),
                  truncated: file.truncated,
                }
              : refusal(file.why);
          },
        ),
      () => refusal("changed-request"),
    );

  const exec = async (
    payload: ExecPayload,
    emit: (event: DeviceExecEvent) => void,
    left?: AbortSignal,
  ): Promise<void> => {
    const print = fingerprint("exec", payload);
    const seen = requests.get(payload.requestId);
    if (seen !== undefined) {
      if (seen.fingerprint !== print) {
        emit(refusal("changed-request"));
        return;
      }
      for (const event of seen.events) emit(event);
      if (seen.done) return;
      seen.listeners.add(emit);
      join(seen, left);
      await seen.answer;
      seen.listeners.delete(emit);
      return;
    }
    const controller = new AbortController();
    const events: Array<DeviceExecEvent> = [];
    const listeners = new Set<(event: DeviceExecEvent) => void>([emit]);
    const send = (event: DeviceExecEvent) => {
      events.push(event);
      for (const listener of listeners) listener(event);
    };
    const entry: Running = {
      kind: "exec",
      fingerprint: print,
      controller,
      events,
      listeners,
      answer: Promise.resolve(),
      done: false,
      callers: 0,
    };
    requests.set(payload.requestId, entry);
    join(entry, left);
    const work = execNow(payload, controller.signal, send);
    entry.answer = work;
    try {
      await work;
    } finally {
      entry.done = true;
      asking.over(payload.requestId);
      listeners.clear();
      forget();
    }
  };

  const execNow = async (
    payload: ExecPayload,
    signal: AbortSignal,
    send: (event: DeviceExecEvent) => void,
  ): Promise<void> => {
    if (deviceCommandProblem(payload.command) !== undefined) {
      const early =
        whoAndWhen(payload, "exec", triesBeforehand(payload) ? "beforehand" : "asked") ??
        refusal("too-large");
      const where = options.folders().get(payload.folderId)?.path ?? "";
      recordUnasked(payload, "exec", where, payload.command, early.why);
      send(early);
      return;
    }
    const goesOn = await mayGoOn(payload, "exec", signal);
    if ("why" in goesOn) {
      const where = options.folders().get(payload.folderId)?.path ?? "";
      recordUnasked(payload, "exec", where, payload.command, goesOn.why);
      send(goesOn);
      return;
    }
    const { admitted, allowance } = goesOn;
    try {
      await execAllowed(payload, signal, send, admitted, allowance);
    } finally {
      allowance?.release();
    }
  };

  const execAllowed = async (
    payload: ExecPayload,
    signal: AbortSignal,
    send: (event: DeviceExecEvent) => void,
    admitted: Admitted,
    allowance: Allowance | undefined,
  ): Promise<void> => {
    const lent = options.folders().get(payload.folderId);
    if (lent === undefined) {
      admitted.settle("unasked");
      recordUnasked(payload, "exec", "", payload.command, "outside-folders");
      send(refusal("outside-folders"));
      return;
    }
    const folder = lent;
    const cwd = await resolveWorkingFolder(folder, payload.cwd);
    if (!cwd.ok) {
      admitted.settle("unasked");
      recordUnasked(payload, "exec", folder.path, payload.command, cwd.why);
      send(refusal(cwd.why));
      return;
    }
    const timeoutMs = deviceTimeout(payload.timeoutMs);
    const { approval, hash } = approvalFor(
      payload,
      "exec",
      folder,
      cwd.path,
      payload.command,
      timeoutMs,
    );
    if (!signal.aborted && allowance === undefined) {
      try {
        send({ kind: "asked" });
      } catch (error) {
        admitted.settle("unasked");
        throw error;
      }
    }
    const answer = await askPerson(
      {
        approval,
        hash,
        folderLabel: folder.label,
        display: displayCommand(payload.command),
        ...askFields(payload, wroteAt(payload)),
      },
      admitted,
      signal,
      allowance,
    );
    let after: Refusal | "withdrawn" | undefined = answer === "allowed" ? undefined : answer;
    let again: Awaited<ReturnType<typeof resolveWorkingFolder>> | undefined;
    if (after === undefined) {
      again = await resolveWorkingFolder(folder, payload.cwd);
      after = stillAllowed(payload, "exec", folder, signal, allowance);
      if (after === undefined && (!again.ok || again.path !== cwd.path))
        after = refusal("outside-folders");
    }
    if (after !== undefined || again === undefined || !again.ok) {
      const why = after ?? refusal("outside-folders");
      void record(
        payload,
        "exec",
        folder.path,
        payload.command,
        why === "withdrawn" ? "withdrawn" : why.why,
      );
      if (why !== "withdrawn") send(why);
      return;
    }
    const { env, secrets } = options.environment();
    send({ kind: "started", ...howAllowed(signal, allowance) });
    let result: CommandResult;
    try {
      result = await run({
        command: payload.command,
        cwd: again.path,
        env,
        secrets,
        timeoutMs,
        signal: allowance === undefined ? signal : AbortSignal.any([signal, allowance.ended]),
      });
    } catch {
      void record(payload, "exec", folder.path, payload.command, "allowed", undefined, allowance);
      send({ kind: "exit", truncated: false, timedOut: false });
      return;
    }
    void record(payload, "exec", folder.path, payload.command, "allowed", result, allowance);
    for (const output of result.output) send({ kind: "output", ...output });
    send({
      kind: "exit",
      ...(result.code === undefined ? {} : { code: result.code }),
      ...(result.signal === undefined ? {} : { signal: result.signal }),
      truncated: result.truncated,
      timedOut: result.timedOut,
    });
  };

  const appUse =
    options.apps === undefined
      ? undefined
      : makeAppUse({
          origin: options.origin,
          workspace: options.workspace,
          host: options.apps.host,
          apps: options.apps.lent,
          now: options.now,
          whoAndWhen: (payload, saidYes) =>
            whoAndWhen(payload, "app", saidYes ? "said-yes" : "asked"),
          admit,
          ask: askPerson,
          takenBack,
          over: () => options.apps?.over?.(),
          stopped: (thread) =>
            options.grants.withdraw({
              origin: options.origin,
              workspace: options.workspace,
              thread,
            }),
          record: (payload, what, answer) => void record(payload, "app", "", what, answer),
          recordUnasked: (payload, what, answer) => recordUnasked(payload, "app", "", what, answer),
        });

  const stopRequests = (why: "away" | "paused", which: (request: Running) => boolean) => {
    for (const request of requests.values()) {
      if (request.done || !which(request)) continue;
      if (!stoppedWith.has(request.controller.signal))
        stoppedWith.set(request.controller.signal, why);
      request.controller.abort();
    }
  };

  const app = (payload: AppPayload, left?: AbortSignal): Promise<DeviceAppResult> =>
    once(
      payload.action.kind === "open" ? "app-open" : APP_STEP,
      payload,
      left,
      async (signal) => appUse?.use(payload, signal) ?? refusal("app-not-lent"),
      () => refusal("changed-request"),
      false,
    );

  return {
    exec,
    list,
    read,
    app,
    asked: asking.asked,
    usingAnApp: () => appUse?.inUse() === true,
    cancel: (requestId) => {
      requests.get(requestId)?.controller.abort();
    },
    idle: async () => {
      await Promise.allSettled(
        [...requests.values()].filter((request) => !request.done).map((request) => request.answer),
      );
    },
    stopAll: (why) => {
      appUse?.end();
      stopRequests(why, () => true);
    },
    stepAway: ({ appsGoOn }) => {
      if (!appsGoOn) appUse?.end();
      stopRequests(
        "away",
        ({ controller, kind }) =>
          !allowedBeforehand.has(controller.signal) && !(appsGoOn && kind === APP_STEP),
      );
    },
  };
};
