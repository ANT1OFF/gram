import {
  DEVICE_ASK_WAIT_MS,
  DEVICE_LIST_MAX_ENTRIES,
  type DeviceAllowedAs,
  type DeviceExecEvent,
  type DeviceFolder,
  type DeviceRefusalReason,
  type SignedTurnGrant,
  deviceCommandProblem,
  type ThreadId,
} from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { randomUUID } from "node:crypto";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { defineAppTool, type AppToolDefinition } from "../app-tools/definition.ts";
import { EventSink, type EventSinkShape } from "../embedding/event-sink.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import { deviceAppTool } from "./app-tool.ts";
import { commandTimeout, RunInput } from "./command-input.ts";
import { whenConnectionEnds } from "./connection-end.ts";
import { anotherPersonWrote, othersWrote } from "../persistence/thread-words.ts";
import {
  type DeviceAsksInChat,
  makeDeviceAsksInChat,
  type ShownInChat,
  machineOf,
} from "./asks-in-chat.ts";
import type { Devices, OnlineDevice } from "./devices.ts";
import { fileText, keepEnd, relativePath } from "./paths-and-text.ts";
import {
  tooLongNow,
  type DeviceRefused,
  type DeviceToolRefusal,
  FINAL,
  refused,
  refusedIn,
  refusedWithReason,
} from "./refusals.ts";
import { LentDevices } from "./service.ts";
import {
  type AppTask,
  type DeviceRefusal,
  type DeviceTurn,
  type DeviceTurns,
  type DeviceStanding,
  LentDeviceTurns,
  type Wants,
} from "./turns.ts";

export const DEVICE_RUN = "device_run";
export const DEVICE_READ_FILE = "device_read_file";
export const DEVICE_LIST_FILES = "device_list_files";

/** How long past the device's own limits this side waits before it gives a request up. */
export const DEVICE_REQUEST_SLACK_MS = 30_000;
const WHEN =
  "Works in a worker's thread too. The computer may be offline, and an older desktop app takes " +
  "requests only for ten minutes after its person wrote in the thread.";
const REQUEST_RECHECKS_PER_TASK_RECHECK = 3;
const CONNECTION_SPARE_MS = 5_000;
/** A read asks for at most this much of a file. */
export const DEVICE_TOOL_READ_BYTES = 256 * 1024;
/** Each of a command's streams is given back to the agent up to this many characters, the end kept. */
export const DEVICE_TOOL_OUTPUT_CHARS = 100_000;

const allowedHow = ({
  allowed,
  standing,
}: {
  readonly allowed?: DeviceAllowedAs | undefined;
  readonly standing?: boolean | undefined;
}) => ({ allowed, standing });

interface HowItWent {
  readonly allowed?: DeviceAllowedAs | undefined;
  readonly asked: boolean;
  readonly machine: string;
}

const howItWent = ({ allowed, asked, machine }: HowItWent) => ({
  ...(allowed === undefined ? {} : { allowed }),
  ...(asked ? { asked } : {}),
  ...(asked || allowed !== undefined ? { machine } : {}),
});

const withdraw = (device: OnlineDevice, requestId: string) =>
  device.client["device.cancel"]({ requestId }).pipe(
    Effect.timeout(Duration.seconds(2)),
    Effect.ignore,
    whenConnectionEnds(Effect.void),
  );

export type Refusal = DeviceRefused | ReturnType<typeof refusedWithReason>;

/** The turn and the device it may ask, or why there is none. */
export type DeviceReached =
  | { readonly ok: true; readonly turn: DeviceTurn; readonly device: OnlineDevice }
  | { readonly ok: false; readonly result: Refusal };

/** What a call reached: the turn, device and folder it may ask, and the path inside, or why not. */
export type DeviceTarget<I> =
  | {
      readonly ok: true;
      readonly input: I;
      readonly turn: DeviceTurn;
      readonly device: OnlineDevice;
      readonly folder: DeviceFolder;
      readonly path: string;
    }
  | { readonly ok: false; readonly result: Refusal };

const no = (why: DeviceToolRefusal, folders?: ReadonlyArray<DeviceFolder>) => ({
  ok: false as const,
  result: refused(why, folders),
});

interface RequestBy {
  readonly requestId: string;
  readonly grant?: SignedTurnGrant;
  readonly standing?: true;
  readonly othersWrote?: true;
  readonly anotherPerson?: true;
  readonly inChat?: true;
  readonly waitedMs?: number;
  readonly thread: { readonly id: string; readonly title: string };
  readonly actor: { readonly id: string; readonly name: string };
}

/** `standing`: the device says it asked nobody, under a permission from beforehand. */
export type Outcome<A> =
  | {
      readonly kind: "answered";
      readonly value: A;
      readonly standing?: boolean | undefined;
      readonly allowed?: DeviceAllowedAs | undefined;
    }
  | {
      readonly kind: "refused";
      readonly why: DeviceRefusal;
      /** They said no in the thread or the Inbox, and the device still asks. */
      readonly declinedHere?: true | undefined;
    }
  | { readonly kind: "gone"; readonly why: "timed-out" | "away" | "turn-changed" | "cut-off" };

/**
 * Sends one request of the turn to its device, and withdraws it when the turn stops being able to
 * ask. `key` names what is asked: refused for good, the same isn't sent again in the turn. `detail`
 * is what the audit's event says of it.
 */
export type AskWhileBound = <A>(
  threadId: ThreadId,
  target: DeviceReached,
  kind: "exec" | "read" | "list" | "app",
  key: string,
  detail: Record<string, unknown>,
  deadlineMs: number,
  send: (by: RequestBy, started: () => void) => Effect.Effect<Outcome<A>, unknown>,
  shown: ShownInChat,
  task?: AppTask,
) => Effect.Effect<
  | (Outcome<A> & {
      readonly requestId: string;
      /** The thread showed that the person was asked. */
      readonly asked: boolean;
      readonly machine: string;
    })
  | { readonly kind: "not-sent"; readonly result: Refusal }
>;

const decisionOf = <I>(
  kind: "exec" | "read" | "list",
  target: DeviceTarget<I>,
  extra: Record<string, unknown> = {},
) =>
  target.ok
    ? {
        action: "device" as const,
        detail: {
          kind,
          device: target.turn.deviceId,
          person: target.turn.person,
          folder: target.folder.label,
          ...(kind === "exec" ? { cwd: target.path } : { path: target.path }),
          ...extra,
        },
      }
    : undefined;

export interface DeviceToolsDeps {
  readonly devices: Pick<Devices, "during" | "lasting" | "ownedBy">;
  readonly turns: Pick<DeviceTurns, "current" | "standing" | "usingApps" | "wantDevice">;
  readonly store: Pick<ThreadStoreShape, "getThread" | "threadWords">;
  readonly sink?: EventSinkShape | undefined;
  /** Shows in the thread that the device asks. Left out, nothing there does. */
  readonly chat?: DeviceAsksInChat | undefined;
  /** How long the server is there, for what waits on a turn that uses apps. */
  readonly scope: Scope.Scope;
  /** How often a request under way checks that its turn may still ask; a second by default. */
  readonly recheckEvery?: Duration.Duration;
}

/**
 * `device_run`, `device_read_file` and `device_list_files`: one request to the computer of the
 * person the thread works for (`makeDeviceTurns`). Listed on every session, and checked at each
 * call: outside such a turn every call is
 * refused with `no-device-turn` and why, nothing is asked and the decision hook isn't either. Where
 * their app can still be asked, the person is offered to lend first, and the call waits for it. Inside one the hook is asked first, with the folder's
 * label and the path as the device will take it, then the person on their computer. A request
 * whose turn stops being able to ask is withdrawn.
 */
export const deviceTools = (deps: DeviceToolsDeps): ReadonlyArray<AppToolDefinition> => {
  const recheckEvery = deps.recheckEvery ?? Duration.seconds(1);

  const record = (
    turn: DeviceTurn,
    type: "device.requested" | "device.answered" | "device.finished",
    data: Record<string, unknown>,
  ) =>
    deps.sink === undefined
      ? Effect.void
      : deps.sink.record({
          type,
          threadId: turn.threadId,
          workspaceId: turn.workspace,
          actor: { kind: "thread", id: turn.threadId, onBehalfOf: turn.person },
          data: { ...data, turnId: turn.turnId },
        });

  const deviceOf = ({ deviceId, person, workspace }: DeviceTurn) =>
    deps.devices.ownedBy(person, workspace, deviceId);

  const reached = (standing: DeviceStanding): DeviceReached => {
    if (standing.turn === undefined) return { ok: false, result: refusedWithReason(standing.none) };
    const { turn } = standing;
    const device = deviceOf(turn);
    return device === undefined ? no("away") : { ok: true, turn, device };
  };

  const reachForApps = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const using = yield* deps.turns.usingApps(threadId);
      if (using !== undefined) return reached({ turn: using });
      const standing = yield* deps.turns.standing(threadId, "app");
      const why = (standing.none ?? standing.turn.noGrant)?.why;
      if (why === "not-lent") return { ok: false, result: refused("nothing-lent") } as const;
      const asked =
        why === "not-connected" ? yield* deps.turns.wantDevice(threadId, "app") : standing;
      return reached(
        asked.turn !== undefined && asked.turn.grant === undefined
          ? { none: asked.turn.noGrant ?? { why: "no-word" } }
          : asked,
      );
    });

  const reach = <I extends { readonly folder?: string | undefined }>(
    threadId: ThreadId,
    input: I,
    path: string | undefined,
    needs: "read" | "exec",
  ): Effect.Effect<DeviceTarget<I>> =>
    Effect.gen(function* () {
      const asked = reached(yield* deps.turns.wantDevice(threadId));
      if (!asked.ok) return asked;
      const { turn, device } = asked;
      if (!device.hello.capabilities.includes(needs)) return no("read-only");
      const folders = device.hello.folders;
      const named = (input.folder ?? "").trim();
      const byLabel = folders.filter((folder) => folder.label === named);
      const folder =
        folders.find((entry) => entry.id === named) ??
        (byLabel.length === 1
          ? byLabel[0]
          : named === "" && folders.length === 1
            ? folders[0]
            : undefined);
      if (folder === undefined) return no("unknown-folder", folders);
      if (path === undefined) return no("outside-folders");
      return { ok: true, input, turn, device, folder, path };
    });

  const onLastingConnection = <I extends { readonly folder?: string | undefined }, A>(
    threadId: ThreadId,
    target: Extract<DeviceTarget<I>, { ok: true }>,
    timeoutMs: number,
    run: (on: DeviceTarget<I>) => Effect.Effect<A>,
  ): Effect.Effect<A> =>
    deps.devices.lasting(target.device, timeoutMs + DEVICE_ASK_WAIT_MS, (lasting) =>
      Effect.gen(function* () {
        if (lasting === undefined) return yield* run(no("away"));
        const holdsMs = lasting.leftMs - CONNECTION_SPARE_MS;
        if (holdsMs < timeoutMs)
          return yield* run({ ok: false, result: tooLongNow(holdsMs, lasting) });
        if (lasting.device === target.device) return yield* run(target);
        const again = yield* reach(threadId, target.input, target.path, "exec");
        const same =
          !again.ok || (again.turn === target.turn && again.folder.id === target.folder.id);
        return yield* run(same ? again : no("turn-changed"));
      }),
    );

  const lostTurn = (turn: DeviceTurn, wants: Wants, task: AppTask | undefined) =>
    Effect.gen(function* () {
      const now =
        task === undefined
          ? deps.turns.current(turn.threadId, wants)
          : deps.turns.usingApps(turn.threadId);
      while ((yield* now) === turn) yield* Effect.sleep(recheckEvery);
      return { kind: "gone", why: "turn-changed" } as const;
    });

  const askWhileBound: AskWhileBound = (
    threadId,
    target,
    kind,
    key,
    detail,
    deadlineMs,
    send,
    shown,
    task,
  ) =>
    Effect.gen(function* () {
      if (!target.ok) return { kind: "not-sent", result: target.result } as const;
      const { turn, device } = target;
      const wants = kind === "app" ? "app" : "folder";
      const using = task === undefined ? undefined : yield* deps.turns.usingApps(threadId);
      const standing: DeviceStanding =
        using === undefined ? yield* deps.turns.standing(threadId, wants) : { turn: using };
      if (standing.turn !== turn)
        return {
          kind: "not-sent",
          result:
            standing.turn === undefined
              ? refusedWithReason(standing.none)
              : refused("no-device-turn"),
        } as const;
      const before = turn.refused.get(key);
      if (before !== undefined) return { kind: "not-sent", result: refused(before) } as const;
      const requestId = randomUUID();
      const title = yield* deps.store.getThread(threadId).pipe(
        Effect.map((thread) => thread.title ?? ""),
        Effect.orElseSucceed(() => ""),
      );
      const words = yield* deps.store.threadWords(threadId);
      const others = othersWrote(words, turn.person);
      const grant = task?.grant ?? turn.grant;
      const asks = {
        ...(grant === undefined ? {} : { grant }),
        ...(turn.waitedMs === undefined || turn.waitedMs === 0 ? {} : { waitedMs: turn.waitedMs }),
        ...(others ? { othersWrote: true as const } : {}),
        ...(anotherPersonWrote(words, turn.person) ? { anotherPerson: true as const } : {}),
        ...(deps.chat !== undefined && device.hello.asks === true ? { inChat: true as const } : {}),
        ...(kind !== "app" &&
        (turn.anyThread === true || (!others && device.hello.standing === true))
          ? { standing: true as const }
          : {}),
      };
      const current = deviceOf(turn);
      if (current !== device)
        return {
          kind: "not-sent",
          result: refused(current === undefined ? "away" : "renewed"),
        } as const;
      const startedAt = Date.now();
      yield* record(turn, "device.requested", {
        requestId,
        deviceId: turn.deviceId,
        threadId,
        kind,
        ...detail,
      });
      const answered = Deferred.makeUnsafe<void>();
      let wasAsked = false;
      const inChat =
        deps.chat === undefined
          ? Effect.never
          : deps.chat.asks(
              {
                threadId,
                device,
                requestId,
                answered: Deferred.await(answered),
                shows: () => {
                  wasAsked = true;
                },
              },
              shown,
            );
      const outcome = yield* Effect.raceAllFirst([
        send(
          {
            requestId,
            ...asks,
            thread: { id: threadId, title: [...title].slice(0, 200).join("") },
            actor: {
              id: turn.person,
              name: [...device.owner.name].slice(0, 120).join(""),
            },
          },
          () => void Deferred.doneUnsafe(answered, Effect.void),
        ).pipe(
          Effect.timeoutOption(Duration.millis(deadlineMs)),
          Effect.map((answer) =>
            Option.getOrElse(answer, () => ({ kind: "gone", why: "timed-out" }) as const),
          ),
          Effect.orElseSucceed(() => ({ kind: "gone", why: "away" }) as const),
          whenConnectionEnds(Effect.succeed({ kind: "gone", why: "cut-off" } as const)),
        ),
        lostTurn(turn, wants, task),
        inChat.pipe(whenConnectionEnds(Effect.never)),
      ]).pipe(
        (request) => deps.devices.during(device, kind, request),
        Effect.onInterrupt(() => withdraw(device, requestId)),
      );
      if (outcome.kind === "gone" || (outcome.kind === "refused" && outcome.declinedHere === true))
        yield* withdraw(device, requestId);
      if (outcome.kind === "refused" && FINAL.has(outcome.why)) turn.refused.set(key, outcome.why);
      yield* record(turn, "device.answered", {
        requestId,
        allowed: outcome.kind === "answered",
        ...(outcome.kind === "answered" && outcome.standing === true ? { standing: true } : {}),
        ...(outcome.kind === "answered" && outcome.allowed !== undefined
          ? { as: outcome.allowed }
          : {}),
        ...(outcome.kind === "answered" ? {} : { why: outcome.why }),
        ms: Date.now() - startedAt,
      });
      return { ...outcome, requestId, asked: wasAsked, machine: machineOf(device) };
    });

  const runOn = (threadId: ThreadId, target: DeviceTarget<RunInput>) =>
    Effect.gen(function* () {
      if (!target.ok) return target.result;
      const { device, input, path: cwd } = target;
      const timeoutMs = commandTimeout(target.turn, input.timeoutSeconds);
      const out = { stdout: "", stderr: "" };
      let exit: Extract<DeviceExecEvent, { kind: "exit" }> | undefined;
      const outcome = yield* askWhileBound(
        threadId,
        target,
        "exec",
        JSON.stringify(["exec", target.folder.id, cwd, input.command]),
        { folder: target.folder.label, cwd, command: input.command },
        timeoutMs + DEVICE_ASK_WAIT_MS + DEVICE_REQUEST_SLACK_MS,
        (by, goesOn) =>
          Effect.gen(function* () {
            let why: DeviceRefusalReason | undefined;
            let started: Extract<DeviceExecEvent, { kind: "started" }> | undefined;
            yield* device.client["device.exec"]({
              ...by,
              folderId: target.folder.id,
              command: input.command,
              timeoutMs,
              reason: [...input.reason].slice(0, 1000).join(""),
              ...(cwd === "" ? {} : { cwd }),
            }).pipe(
              Stream.runForEach((event) =>
                Effect.sync(() => {
                  if (event.kind === "started") {
                    started = event;
                    goesOn();
                  } else if (event.kind === "output")
                    out[event.stream] = keepEnd(
                      out[event.stream] + event.text,
                      DEVICE_TOOL_OUTPUT_CHARS,
                    );
                  else if (event.kind === "exit") exit = event;
                  else if (event.kind === "refused") why = event.why;
                }),
              ),
            );
            if (why !== undefined) return { kind: "refused", why } as const;
            return started !== undefined && exit !== undefined
              ? ({ kind: "answered", value: exit, ...allowedHow(started) } as const)
              : ({ kind: "gone", why: "away" } as const);
          }),
        {
          tool: DEVICE_RUN,
          call: { command: input.command, folder: input.folder, cwd: input.cwd },
          does: "Run a command",
          input: {
            command: input.command,
            folder: target.folder.label,
            ...(cwd === "" ? {} : { cwd }),
          },
          reason: input.reason,
        },
      );
      if (outcome.kind === "not-sent") return outcome.result;
      if (outcome.kind === "refused")
        return { ...refusedIn(target.turn, outcome.why), ...howItWent(outcome) };
      if (outcome.kind === "gone") {
        yield* record(target.turn, "device.finished", {
          requestId: outcome.requestId,
          truncated: false,
          timedOut: outcome.why === "timed-out",
          ended: outcome.why,
        });
        return {
          ...refused(outcome.why),
          ...howItWent(outcome),
          stdout: out.stdout,
          stderr: out.stderr,
        };
      }
      const ended = outcome.value;
      yield* record(target.turn, "device.finished", {
        requestId: outcome.requestId,
        ...(ended.code === undefined ? {} : { code: ended.code }),
        ...(ended.signal === undefined ? {} : { signal: ended.signal }),
        truncated: ended.truncated,
        timedOut: ended.timedOut,
        bytes: out.stdout.length + out.stderr.length,
      });
      return {
        ...howItWent(outcome),
        ...(ended.code === undefined ? {} : { exitCode: ended.code }),
        ...(ended.signal === undefined ? {} : { signal: ended.signal }),
        stdout: out.stdout,
        stderr: out.stderr,
        ...(ended.truncated ? { truncated: true } : {}),
        ...(ended.timedOut ? { timedOut: true } : {}),
      };
    });

  const run = defineAppTool({
    descriptor: {
      name: DEVICE_RUN,
      class: "outwardGated",
      description:
        "Run one command on the computer of the person this thread works for, in a folder " +
        "they lent: `folder` is its name, `cwd` a path inside it, `reason` why you need it, shown " +
        "to them. It runs at once where they allowed that beforehand; otherwise they are asked on " +
        "their computer and see the command exactly. A refusal is final for this turn. When " +
        `nothing is lent yet, calling this may offer them to lend a folder there. ${WHEN} ` +
        "The computer going offline stops the command. `timeoutSeconds` is at most 600.",
    },
    input: RunInput,
    audience: ["plain", "orchestrator", "worker"],
    resolve: (threadId, input) =>
      deviceCommandProblem(input.command) !== undefined
        ? Effect.succeed(no("too-large"))
        : reach(threadId, input, relativePath(input.cwd), "exec"),
    decision: (_threadId, target) =>
      decisionOf("exec", target, target.ok ? { command: target.input.command } : {}),
    handle: (threadId, decided) =>
      decided.ok
        ? onLastingConnection(
            threadId,
            decided,
            commandTimeout(decided.turn, decided.input.timeoutSeconds),
            (target) => runOn(threadId, target),
          )
        : Effect.succeed(decided.result),
  });

  const read = defineAppTool({
    descriptor: {
      name: DEVICE_READ_FILE,
      class: "outwardGated",
      description:
        "Read one file on the computer of the person this thread works for, in a folder " +
        "they lent: `folder` is its name and `path` a path inside it. They are asked on their " +
        "computer, unless they allowed that beforehand; a refusal is final for this turn. Text " +
        `comes back as text, up to 256 KiB. ${WHEN}`,
    },
    input: Schema.Struct({ folder: Schema.optionalKey(Schema.String), path: Schema.String }),
    audience: ["plain", "orchestrator", "worker"],
    resolve: (threadId, input) => {
      const path = relativePath(input.path);
      return reach(threadId, input, path === "" ? undefined : path, "read");
    },
    decision: (_threadId, target) => decisionOf("read", target),
    handle: (threadId, target) =>
      Effect.gen(function* () {
        if (!target.ok) return target.result;
        const { device, path } = target;
        const outcome = yield* askWhileBound(
          threadId,
          target,
          "read",
          JSON.stringify(["read", target.folder.id, path]),
          { folder: target.folder.label, path },
          DEVICE_ASK_WAIT_MS + DEVICE_REQUEST_SLACK_MS,
          (by) =>
            device.client["device.files.read"]({
              ...by,
              folderId: target.folder.id,
              path,
              maxBytes: DEVICE_TOOL_READ_BYTES,
            }).pipe(
              Effect.map((answer) =>
                answer.kind === "refused"
                  ? ({ kind: "refused", why: answer.why } as const)
                  : ({ kind: "answered", value: answer, ...allowedHow(answer) } as const),
              ),
            ),
          {
            tool: DEVICE_READ_FILE,
            call: { path: target.input.path, folder: target.input.folder },
            does: "Read a file",
            input: { path: path === "" ? "." : path, folder: target.folder.label },
          },
        );
        if (outcome.kind === "not-sent") return outcome.result;
        if (outcome.kind !== "answered")
          return { ...refusedIn(target.turn, outcome.why), ...howItWent(outcome) };
        const bytes = Buffer.from(outcome.value.data, "base64");
        const text = fileText(bytes, outcome.value.truncated);
        const cut = outcome.value.truncated ? { truncated: true } : {};
        return text === undefined
          ? { ...howItWent(outcome), binary: true, bytes: bytes.length, ...cut }
          : { ...howItWent(outcome), text, ...cut };
      }),
  });

  const list = defineAppTool({
    descriptor: {
      name: DEVICE_LIST_FILES,
      class: "outwardGated",
      description:
        "List a folder on the computer of the person this thread works for. With no " +
        "`folder`, names the folders they lent, asking nothing. With one, lists `path` inside it " +
        "(its top when absent); they are asked on their computer, unless they allowed that " +
        "beforehand. When nothing is lent yet, calling this may offer them to lend a folder, and " +
        `waits for it. ${WHEN}`,
    },
    input: Schema.Struct({
      folder: Schema.optionalKey(Schema.String),
      path: Schema.optionalKey(Schema.String),
    }),
    audience: ["plain", "orchestrator", "worker"],
    resolve: (threadId, input) => reach(threadId, input, relativePath(input.path), "read"),
    decision: (_threadId, target) =>
      target.ok && target.input.folder !== undefined ? decisionOf("list", target) : undefined,
    handle: (threadId, target) =>
      Effect.gen(function* () {
        if (!target.ok) return target.result;
        const { device, path } = target;
        if (target.input.folder === undefined)
          return {
            folders: device.hello.folders.map((folder) => folder.label),
            runs: device.hello.capabilities.includes("exec"),
          };
        const outcome = yield* askWhileBound(
          threadId,
          target,
          "list",
          JSON.stringify(["list", target.folder.id, path]),
          { folder: target.folder.label, path },
          DEVICE_ASK_WAIT_MS + DEVICE_REQUEST_SLACK_MS,
          (by) =>
            device.client["device.files.list"]({
              ...by,
              folderId: target.folder.id,
              path,
              limit: DEVICE_LIST_MAX_ENTRIES,
            }).pipe(
              Effect.map((answer) =>
                answer.kind === "refused"
                  ? ({ kind: "refused", why: answer.why } as const)
                  : ({ kind: "answered", value: answer, ...allowedHow(answer) } as const),
              ),
            ),
          {
            tool: DEVICE_LIST_FILES,
            call: { path: target.input.path, folder: target.input.folder },
            does: "List a folder",
            input: { path: path === "" ? "." : path, folder: target.folder.label },
          },
        );
        if (outcome.kind === "not-sent") return outcome.result;
        if (outcome.kind !== "answered")
          return { ...refusedIn(target.turn, outcome.why), ...howItWent(outcome) };
        const entries = outcome.value.entries.slice(0, DEVICE_LIST_MAX_ENTRIES);
        return {
          ...howItWent(outcome),
          entries,
          ...(outcome.value.truncated || entries.length < outcome.value.entries.length
            ? { truncated: true }
            : {}),
        };
      }),
  });

  return [
    run,
    read,
    list,
    deviceAppTool({
      reach: reachForApps,
      deviceOf,
      usingApps: deps.turns.usingApps,
      recheckEvery: Duration.times(recheckEvery, REQUEST_RECHECKS_PER_TASK_RECHECK),
      askWhileBound,
      refused,
      scope: deps.scope,
    }),
  ];
};

/** Registers the device tools where people lend devices to this server, and nowhere else. */
export const DeviceToolsLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const devices = yield* LentDevices;
    const turns = yield* LentDeviceTurns;
    if (devices === undefined || turns === undefined) return;
    const sink = Option.getOrUndefined(yield* Effect.serviceOption(EventSink));
    const runtimes = yield* ThreadRuntimes;
    yield* runtimes.holdSteers(turns.keepsNewsOut);
    yield* (yield* AppToolRegistry).register(
      deviceTools({
        devices,
        turns,
        store: yield* ThreadStore,
        sink,
        chat: makeDeviceAsksInChat(runtimes),
        scope: yield* Effect.scope,
      }),
    );
  }),
);

/**
 * The lent devices, their turns and their tools, for the server's routes: none of it where nobody
 * signs in through a front.
 */
export const LentDevicesLive = DeviceToolsLive.pipe(
  Layer.provideMerge(LentDeviceTurns.layer),
  Layer.provideMerge(LentDevices.layer),
);
