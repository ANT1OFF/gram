import {
  DEVICE_ASK_WAIT_MS,
  DEVICE_LIST_MAX_ENTRIES,
  type DeviceExecEvent,
  type DeviceFolder,
  type DeviceRefusalReason,
  type SignedTurnGrant,
  deviceCommandProblem,
  deviceTimeout,
  type ThreadId,
} from "@gram/contracts";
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
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import { deviceAppTool } from "./app-tool.ts";
import { anotherPersonWrote, othersWrote } from "../persistence/thread-words.ts";
import type { Devices, OnlineDevice } from "./devices.ts";
import { LentDevices } from "./service.ts";
import {
  type AppTask,
  type DeviceRefusal,
  type DeviceTurn,
  type DeviceTurns,
  type DeviceStanding,
  LentDeviceTurns,
  type NoDeviceTurn,
  type NoDeviceTurnReason,
} from "./turns.ts";

export const DEVICE_RUN = "device_run";
export const DEVICE_READ_FILE = "device_read_file";
export const DEVICE_LIST_FILES = "device_list_files";

/** How long past the device's own limits this side waits before it gives a request up. */
export const DEVICE_REQUEST_SLACK_MS = 30_000;
const REQUEST_RECHECKS_PER_TASK_RECHECK = 3;
/** A read asks for at most this much of a file. */
export const DEVICE_TOOL_READ_BYTES = 256 * 1024;
/** Each of a command's streams is given back to the agent up to this many characters, the end kept. */
export const DEVICE_TOOL_OUTPUT_CHARS = 100_000;

/** Why a request wasn't made or didn't run, as the agent is told it. A fixed set, as the device's. */
export type DeviceToolRefusal =
  | DeviceRefusal
  | "no-device-turn"
  | "nothing-lent"
  | "unknown-folder"
  | "unknown-app"
  | "one-app"
  | "bad-step"
  | "timed-out"
  | "turn-changed";

const SAID: Record<DeviceToolRefusal, string> = {
  "not-allowed-by-person": "The person refused this on their computer.",
  "not-answered": "Nobody answered the ask on the person's computer in time.",
  "no-grant": "The person's computer didn't take this turn's grant.",
  away: "The person's computer isn't connected now.",
  "outside-folders": "That path is outside the folder the person lent.",
  "credential-path": "That path is a credential location, which the computer never lends.",
  "not-a-file": "That path isn't a file (or a folder, for a listing).",
  "too-many-requests": "The person's computer is answering too many requests; wait for one to end.",
  paused: "The person paused lending on their computer.",
  "read-only": "The person lent this computer for reading only; it runs no commands.",
  "too-large": "The command is empty, too long or not plain text.",
  "not-for-this-person": "The person's computer refused a request on another person's behalf.",
  "changed-request": "A request with this id asked something else.",
  "app-not-lent": "The person doesn't lend that app.",
  "app-not-open": "That app isn't open for this thread now. Open it first, which asks the person.",
  "app-busy": "Another app or thread is being used on the person's computer now.",
  "app-stopped": "The person stopped this on their computer.",
  "app-unavailable":
    "The person's computer can't let an app be used now. They can see why there, in the app's menu.",
  "app-failed": "The app didn't answer. Open it again, which asks the person.",
  "app-cant-start":
    "The person's computer couldn't start using apps, and trying again won't help, for this app " +
    "or another. It told the person. Go on without it, or say what you needed it for.",
  "nobody-there":
    "The person hasn't said beforehand that this may run while they are away, so they must be " +
    "there to be asked. They can allow a folder for that in their desktop app's menu for lending " +
    "this computer.",
  "no-device-turn": "No computer can be asked in this turn.",
  "nothing-lent":
    "The person wrote from their desktop app, but it lends this workspace nothing. They can lend " +
    "an app in their desktop app's menu for lending this computer, then write again.",
  "unknown-app": "The person lent no app by that name.",
  "one-app":
    "The person's desktop app is an older one that opens one app at a time. Name one, and close it " +
    "before you open another.",
  "bad-step":
    "That step is missing something: click needs `element` or `x` and `y`; type needs `text`; " +
    "key needs `key`; scroll needs `direction`.",
  "unknown-folder": "The person lent no folder by that name.",
  "timed-out": "The person's computer didn't finish in time; the request was withdrawn.",
  "turn-changed":
    "This turn can no longer ask the computer (it ended, its grant ran out, or other input " +
    "joined it); the request was withdrawn.",
};

const FINAL: ReadonlySet<DeviceToolRefusal> = new Set([
  "not-allowed-by-person",
  "credential-path",
  "outside-folders",
  "not-a-file",
  "read-only",
  "not-for-this-person",
  "app-not-lent",
  "app-stopped",
  "app-cant-start",
]);

export interface DeviceRefused {
  readonly refused: DeviceToolRefusal;
  readonly message: string;
  readonly folders?: ReadonlyArray<string>;
}

const refused = (why: DeviceToolRefusal, folders?: ReadonlyArray<DeviceFolder>): DeviceRefused => ({
  refused: why,
  message: SAID[why] + (FINAL.has(why) ? " Don't ask for the same thing again in this turn." : ""),
  ...(folders === undefined ? {} : { folders: folders.map((folder) => folder.label) }),
});

const AGAIN = "Ask them to write again from their desktop app once this turn has ended.";

const inApp = (how: string | undefined, otherwise: string) =>
  how === undefined ? otherwise : `in the app under "${how}"`;

const LEND = "in their desktop app's menu for lending this computer";

const SAID_NO_TURN: Record<NoDeviceTurnReason, (how: string | undefined) => string> = {
  worker: () =>
    "A worker's thread can't ask a person's computer. Tell your orchestrator what you need from it.",
  "not-their-thread": () =>
    "This thread was started by someone else than the person who wrote, so it can't ask their " +
    "computer. They can ask in a thread they started themselves.",
  "other-input": () =>
    "This turn also took in something the person didn't write (someone else's or another " +
    `thread's message, someone else's answer to a card or change to Waiting on you, a wake or a notice), so it can't ask their computer. ${AGAIN}`,
  "no-word": () =>
    "A message in this turn didn't come straight from the person's desktop app: it was written " +
    "in a browser or on a phone, started the thread, or waited in the queue. So this turn can't " +
    `ask their computer. ${AGAIN}`,
  "grant-over": () =>
    "It is more than ten minutes since the person's message, so this turn can't ask their " +
    "computer any more. Ask them to write again from their desktop app; they can do it now.",
  declined: (how) =>
    "The person was just offered to lend a folder of their computer to this workspace, and " +
    `didn't. Don't ask for it again in this turn. They can still do it ${inApp(how, LEND)}.`,
  "turn-over": () => `The turn that could ask the person's computer is over. ${AGAIN}`,
  "not-lent": (how) =>
    "The person wrote from their desktop app, but it lends this workspace no folder. They can " +
    `lend one ${inApp(how, LEND)}, then write again.`,
  "not-connected": (how) =>
    "The person's computer lends this workspace a folder but isn't connected for it now. Ask " +
    `them to write again in a moment. They can see how lending stands ${inApp(how, LEND)}.`,
  paused: (how) =>
    "The person's computer has stopped taking requests until they say otherwise. They can let " +
    `threads ask again ${inApp(how, LEND)}, then write again.`,
  unknown: (how) =>
    "The person's desktop app gave no permission with their message. Most often no folder is " +
    `lent to this workspace: they can lend one ${inApp(how, LEND)}, then write again. An older ` +
    "app doesn't say why; updating it may help.",
};

const refusedWithReason = ({ why, how }: NoDeviceTurn) => ({
  refused: "no-device-turn" as const,
  why,
  message: SAID_NO_TURN[why](how),
});

const refusedIn = (turn: DeviceTurn, why: DeviceToolRefusal): DeviceRefused => {
  const plain = refused(why);
  return why === "nobody-there" && turn.noGrant !== undefined
    ? { ...plain, message: `${plain.message} ${SAID_NO_TURN[turn.noGrant.why](turn.noGrant.how)}` }
    : plain;
};

const keepEnd = (text: string, most: number) =>
  text.length <= most ? text : text.slice(text.length - most);

const relativePath = (path: string | undefined): string | undefined => {
  const trimmed = (path ?? "").trim();
  if (trimmed === "" || trimmed === ".") return "";
  if (trimmed.startsWith("/") || trimmed.startsWith("~") || /^[A-Za-z]:/.test(trimmed))
    return undefined;
  const names = trimmed.split(/[/\\]+/).filter((name) => name !== "" && name !== ".");
  return names.includes("..") ? undefined : names.join("/");
};

const withdraw = (device: OnlineDevice, requestId: string) =>
  device.client["device.cancel"]({ requestId }).pipe(
    Effect.timeout(Duration.seconds(2)),
    Effect.ignore,
  );

/** A file's bytes as text, when they are text: a read cut mid-character keeps what came whole. */
export const fileText = (bytes: Uint8Array, truncated: boolean): string | undefined => {
  if (bytes.includes(0)) return undefined;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let cut = 0; cut <= (truncated ? 3 : 0) && cut <= bytes.length; cut++) {
    try {
      return decoder.decode(bytes.subarray(0, bytes.length - cut));
    } catch {
      continue;
    }
  }
  return undefined;
};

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
  readonly thread: { readonly id: string; readonly title: string };
  readonly actor: { readonly id: string; readonly name: string };
}

/** `standing`: the device says it asked nobody, under a permission from beforehand. */
export type Outcome<A> =
  | { readonly kind: "answered"; readonly value: A; readonly standing?: boolean | undefined }
  | { readonly kind: "refused"; readonly why: DeviceRefusal }
  | { readonly kind: "gone"; readonly why: "timed-out" | "away" | "turn-changed" };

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
  send: (by: RequestBy) => Effect.Effect<Outcome<A>, unknown>,
  task?: AppTask,
) => Effect.Effect<
  | (Outcome<A> & { readonly requestId: string })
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
  readonly devices: Pick<Devices, "ownedBy">;
  readonly turns: Pick<DeviceTurns, "current" | "standing" | "usingApps" | "wantDevice">;
  readonly store: Pick<ThreadStoreShape, "getThread" | "threadWords">;
  readonly sink?: EventSinkShape | undefined;
  /** How long the server is there, for what waits on a turn that uses apps. */
  readonly scope: Scope.Scope;
  /** How often a request under way checks that its turn may still ask; a second by default. */
  readonly recheckEvery?: Duration.Duration;
}

/**
 * `device_run`, `device_read_file` and `device_list_files`: one request to the computer of the
 * person who wrote this turn's messages, from that computer's app (`makeDeviceTurns`). Listed on
 * every session that isn't a worker's, and checked at each call: outside such a turn every call is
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
      const standing = yield* deps.turns.standing(threadId);
      const why = (standing.none ?? standing.turn.noGrant)?.why;
      if (why === "not-lent") return { ok: false, result: refused("nothing-lent") } as const;
      const asked = why === "not-connected" ? yield* deps.turns.wantDevice(threadId) : standing;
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

  const lostTurn = (turn: DeviceTurn, task: AppTask | undefined) =>
    Effect.gen(function* () {
      const now = task === undefined ? deps.turns.current : deps.turns.usingApps;
      while ((yield* now(turn.threadId)) === turn) yield* Effect.sleep(recheckEvery);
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
    task,
  ) =>
    Effect.gen(function* () {
      if (!target.ok) return { kind: "not-sent", result: target.result } as const;
      const { turn, device } = target;
      const using = task === undefined ? undefined : yield* deps.turns.usingApps(threadId);
      const standing: DeviceStanding =
        using === undefined ? yield* deps.turns.standing(threadId) : { turn: using };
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
        ...(others ? { othersWrote: true as const } : {}),
        ...(anotherPersonWrote(words, turn.person) ? { anotherPerson: true as const } : {}),
        ...(!others && kind !== "app" && device.hello.standing === true
          ? { standing: true as const }
          : {}),
      };
      const startedAt = Date.now();
      yield* record(turn, "device.requested", {
        requestId,
        deviceId: turn.deviceId,
        threadId,
        kind,
        ...detail,
      });
      const outcome = yield* Effect.raceFirst(
        send({
          requestId,
          ...asks,
          thread: { id: threadId, title: [...title].slice(0, 200).join("") },
          actor: {
            id: turn.person,
            name: [...device.owner.name].slice(0, 120).join(""),
          },
        }).pipe(
          Effect.timeoutOption(Duration.millis(deadlineMs)),
          Effect.map((answer) =>
            Option.getOrElse(answer, () => ({ kind: "gone", why: "timed-out" }) as const),
          ),
          Effect.orElseSucceed(() => ({ kind: "gone", why: "away" }) as const),
        ),
        lostTurn(turn, task),
      ).pipe(Effect.onInterrupt(() => withdraw(device, requestId)));
      if (outcome.kind === "gone") yield* withdraw(device, requestId);
      if (outcome.kind === "refused" && FINAL.has(outcome.why)) turn.refused.set(key, outcome.why);
      yield* record(turn, "device.answered", {
        requestId,
        allowed: outcome.kind === "answered",
        ...(outcome.kind === "answered" && outcome.standing === true ? { standing: true } : {}),
        ...(outcome.kind === "answered" ? {} : { why: outcome.why }),
        ms: Date.now() - startedAt,
      });
      return { ...outcome, requestId };
    });

  const run = defineAppTool({
    descriptor: {
      name: DEVICE_RUN,
      class: "outwardGated",
      description:
        "Run one command on the computer of the person who sent this turn's message, in a folder " +
        "they lent: `folder` is its name, `cwd` a path inside it, `reason` why you need it, shown " +
        "to them. They are asked on their computer, unless they allowed that folder beforehand, and see the command exactly; a " +
        "refusal is final for this turn. Works in a turn made of messages they wrote in " +
        "their desktop app, for ten minutes from the last one, and at any time in a folder they " +
        "allowed for that beforehand, while nobody else wrote in this thread; when nothing is lent yet, calling " +
        "this may offer them to lend a folder there. The computer may go offline at any time. `timeoutSeconds` is at most 600 and never past those ten minutes.",
    },
    input: Schema.Struct({
      folder: Schema.optionalKey(Schema.String),
      cwd: Schema.optionalKey(Schema.String),
      command: Schema.String,
      reason: Schema.String,
      timeoutSeconds: Schema.optionalKey(Schema.Int),
    }),
    audience: ["plain", "orchestrator"],
    resolve: (threadId, input) =>
      deviceCommandProblem(input.command) !== undefined
        ? Effect.succeed(no("too-large"))
        : reach(threadId, input, relativePath(input.cwd), "exec"),
    decision: (_threadId, target) =>
      decisionOf("exec", target, target.ok ? { command: target.input.command } : {}),
    handle: (threadId, target) =>
      Effect.gen(function* () {
        if (!target.ok) return target.result;
        const { input, device, path: cwd } = target;
        const timeoutMs = Math.min(
          deviceTimeout(
            input.timeoutSeconds === undefined ? undefined : input.timeoutSeconds * 1000,
          ),
          target.turn.grant === undefined
            ? Infinity
            : Math.max(1_000, target.turn.grant.grant.expiresAt - Date.now()),
        );
        const out = { stdout: "", stderr: "" };
        let exit: Extract<DeviceExecEvent, { kind: "exit" }> | undefined;
        const outcome = yield* askWhileBound(
          threadId,
          target,
          "exec",
          JSON.stringify(["exec", target.folder.id, cwd, input.command]),
          { folder: target.folder.label, cwd, command: input.command },
          timeoutMs + DEVICE_ASK_WAIT_MS + DEVICE_REQUEST_SLACK_MS,
          (by) =>
            Effect.gen(function* () {
              let why: DeviceRefusalReason | undefined;
              let started = false;
              let standing: boolean | undefined;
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
                      started = true;
                      standing = event.standing;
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
              return started && exit !== undefined
                ? ({ kind: "answered", value: exit, standing } as const)
                : ({ kind: "gone", why: "away" } as const);
            }),
        );
        if (outcome.kind === "not-sent") return outcome.result;
        if (outcome.kind === "refused") return refusedIn(target.turn, outcome.why);
        if (outcome.kind === "gone") {
          yield* record(target.turn, "device.finished", {
            requestId: outcome.requestId,
            truncated: false,
            timedOut: outcome.why === "timed-out",
            ended: outcome.why,
          });
          return { ...refused(outcome.why), stdout: out.stdout, stderr: out.stderr };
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
          ...(ended.code === undefined ? {} : { exitCode: ended.code }),
          ...(ended.signal === undefined ? {} : { signal: ended.signal }),
          stdout: out.stdout,
          stderr: out.stderr,
          ...(ended.truncated ? { truncated: true } : {}),
          ...(ended.timedOut ? { timedOut: true } : {}),
        };
      }),
  });

  const read = defineAppTool({
    descriptor: {
      name: DEVICE_READ_FILE,
      class: "outwardGated",
      description:
        "Read one file on the computer of the person who sent this turn's message, in a folder " +
        "they lent: `folder` is its name and `path` a path inside it. They are asked on their " +
        "computer every time; a refusal is final for this turn. Text comes back as text, up to " +
        "256 KiB. Works only in a turn made of messages they wrote in their desktop app.",
    },
    input: Schema.Struct({ folder: Schema.optionalKey(Schema.String), path: Schema.String }),
    audience: ["plain", "orchestrator"],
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
                  : ({ kind: "answered", value: answer, standing: answer.standing } as const),
              ),
            ),
        );
        if (outcome.kind === "not-sent") return outcome.result;
        if (outcome.kind !== "answered") return refusedIn(target.turn, outcome.why);
        const bytes = Buffer.from(outcome.value.data, "base64");
        const text = fileText(bytes, outcome.value.truncated);
        const cut = outcome.value.truncated ? { truncated: true } : {};
        return text === undefined
          ? { binary: true, bytes: bytes.length, ...cut }
          : { text, ...cut };
      }),
  });

  const list = defineAppTool({
    descriptor: {
      name: DEVICE_LIST_FILES,
      class: "outwardGated",
      description:
        "List a folder on the computer of the person who sent this turn's message. With no " +
        "`folder`, names the folders they lent, asking nothing. With one, lists `path` inside it " +
        "(its top when absent); they are asked on their computer each time. When nothing " +
        "is lent yet, calling this may offer them to lend a folder, and waits for it. Works only " +
        "in a turn made of messages they wrote in their desktop app.",
    },
    input: Schema.Struct({
      folder: Schema.optionalKey(Schema.String),
      path: Schema.optionalKey(Schema.String),
    }),
    audience: ["plain", "orchestrator"],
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
                  : ({ kind: "answered", value: answer, standing: answer.standing } as const),
              ),
            ),
        );
        if (outcome.kind === "not-sent") return outcome.result;
        if (outcome.kind !== "answered") return refusedIn(target.turn, outcome.why);
        const entries = outcome.value.entries.slice(0, DEVICE_LIST_MAX_ENTRIES);
        return {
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
    yield* (yield* AppToolRegistry).register(
      deviceTools({
        devices,
        turns,
        store: yield* ThreadStore,
        sink,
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
