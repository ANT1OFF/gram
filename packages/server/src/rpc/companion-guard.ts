import { isAbsolute, resolve } from "node:path";

import { QUESTIONS_FILE, ThreadId } from "@gram/contracts";
import { isStrictlyInside } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import { attachmentsDir } from "../attachments/attachments.ts";
import { ServerConfig } from "../config.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ActorGuard } from "./actor-guard.ts";
import { CompanionReach } from "./companion-reach.ts";
import { companionThreads } from "./companion-threads.ts";

/**
 * What the desktop companion may call on its own socket (`COMPANION_SOCKET_PATH`): what it shows
 * (the workspaces, their orchestrators' threads and what waits on the person) and what it does
 * (a message to a thread, an answer to a card, starting a workspace's orchestrator, reconnecting
 * a thread's tools, and reading and writing to the companion a hosted server keeps for the person). Everything else is refused, so an RPC added later is closed to the companion
 * until it is named here. Before naming one, find the companion window's call to it: the
 * companion renders content from more sources than any other window (imported skins, thread
 * text), so its reach is kept to what it uses. Settings (but the two awareness switches its own
 * Customize shows), connectors, git, pull requests, files beyond images, terminals, memory writes
 * and everything a workspace is set up with stay with the app's own windows.
 */
export const COMPANION_RPCS: ReadonlySet<string> = new Set([
  "app.handshake",
  "events.subscribe",
  "events.subscribeInParts",
  "settings.get",
  "settings.set",
  "palettes.list",
  "keybindings.get",
  "workspace.list",
  "projects.list",
  "memory.read",
  "orchestrator.ledger",
  "orchestrator.watchLedger",
  "orchestrator.open",
  "thread.subscribe",
  "thread.send",
  "thread.steer",
  "thread.restartSession",
  "thread.respond",
  "thread.respondMany",
  "thread.resolveWait",
  "workerQuestion.answer",
  "question.answer",
  "attachment.upload",
  "attachment.read",
  "docs.read",
  "fs.image",
  "thread.create",
  "computerView.subscribe",
  "computerView.stop",
  "hostedCompanion.targets",
  "hostedCompanion.watch",
  "hostedCompanion.send",
]);

const fieldsOf = (value: unknown): Record<string, unknown> =>
  Predicate.isObject(value) ? value : {};

const TYPED_KEYS: ReadonlySet<string> = new Set(["text", "attachments", "screen"]);

const onlyTyped = (input: unknown): boolean =>
  Predicate.isObject(input) && Object.keys(input).every((key) => TYPED_KEYS.has(key));

const CREATE_KEYS: ReadonlySet<string> = new Set([
  "projectRoot",
  "checkout",
  "mode",
  "title",
  "input",
]);

const createRefused = (fields: Record<string, unknown>): boolean => {
  const checkout = fieldsOf(fields["checkout"]);
  const input = fields["input"];
  return (
    !Object.keys(fields).every((key) => CREATE_KEYS.has(key)) ||
    typeof fields["projectRoot"] !== "string" ||
    checkout["kind"] !== "current" ||
    Object.keys(checkout).length !== 1 ||
    fields["mode"] !== "default" ||
    (input !== undefined && (!onlyTyped(input) || "attachments" in fieldsOf(input)))
  );
};

const AWARENESS_SWITCHES: ReadonlySet<string> = new Set(["ambient", "look"]);
const LOOK_MODES: ReadonlySet<unknown> = new Set(["ask", "allow", "off"]);

const settingsRefused = (fields: Record<string, unknown>): boolean => {
  const patch = fields["patch"];
  const companion = fieldsOf(fieldsOf(patch)["companion"]);
  const keys = Object.keys(companion);
  return (
    Object.keys(fields).length !== 1 ||
    !Predicate.isObject(patch) ||
    Object.keys(patch).length !== 1 ||
    keys.length === 0 ||
    !keys.every((key) => AWARENESS_SWITCHES.has(key)) ||
    ("ambient" in companion && typeof companion["ambient"] !== "boolean") ||
    ("look" in companion && !LOOK_MODES.has(companion["look"]))
  );
};

const answerAllowed = (answer: unknown): boolean => {
  const fields = fieldsOf(answer);
  if (fields["kind"] === "approval") return fields["scope"] === "once";
  if (fields["kind"] === "plan") return fields["decision"] === "reject" && !("mode" in fields);
  return true;
};

const answersOf = (fields: Record<string, unknown>): ReadonlyArray<Record<string, unknown>> =>
  Array.isArray(fields["answers"]) ? fields["answers"].map(fieldsOf) : [];

const companionRefusesPayload = (action: string, payload: unknown): boolean => {
  const fields = fieldsOf(payload);
  switch (action) {
    case "thread.send":
      return !onlyTyped(fields["input"]) || "deviceGrant" in fields || "deviceNone" in fields;
    case "thread.steer":
      return (
        !onlyTyped(fields["input"]) ||
        "interrupt" in fields ||
        "deviceGrant" in fields ||
        "deviceNone" in fields
      );
    case "question.answer":
      return "deviceGrant" in fields || "deviceNone" in fields;
    case "thread.restartSession":
      return fields["midTurn"] === "interrupt";
    case "thread.respond":
      return !answerAllowed(fields["answer"]);
    case "thread.respondMany":
      return (
        !Array.isArray(fields["answers"]) ||
        !answersOf(fields).every((each) => answerAllowed(each["answer"]))
      );
    case "orchestrator.open":
      return "projectId" in fields || typeof fields["workspaceId"] !== "string";
    case "thread.create":
      return createRefused(fields);
    case "settings.set":
      return settingsRefused(fields);
    case "memory.read":
      return fields["path"] !== QUESTIONS_FILE;
    case "attachment.upload":
    case "fs.image":
      return typeof fields["threadId"] !== "string";
    default:
      return false;
  }
};

/** Whether the companion's sign-in may make this call, from the call alone. */
export const companionMay = (action: string, payload: unknown): boolean =>
  COMPANION_RPCS.has(action) && !companionRefusesPayload(action, payload);

/** The threads a call acts on, each of which must belong to a workspace. */
export const threadsNamed = (action: string, payload: unknown): ReadonlyArray<string> => {
  const fields = fieldsOf(payload);
  if (action === "thread.respondMany")
    return answersOf(fields).flatMap((each) =>
      typeof each["threadId"] === "string" ? [each["threadId"]] : [],
    );
  return (action.startsWith("thread.") ||
    action.startsWith("attachment.") ||
    action.startsWith("computerView.") ||
    action === "fs.image") &&
    typeof fields["threadId"] === "string"
    ? [fields["threadId"]]
    : [];
};

/** The attachment paths a message carries, each of which must be in its thread's own folder. */
export const attachedPaths = (action: string, payload: unknown): ReadonlyArray<string> => {
  if (action !== "thread.send" && action !== "thread.steer") return [];
  const attachments = fieldsOf(fieldsOf(fieldsOf(payload)["input"]))["attachments"];
  return Array.isArray(attachments)
    ? attachments.map((each: unknown) => {
        const path = fieldsOf(each)["path"];
        return typeof path === "string" ? path : "";
      })
    : [];
};

/** Whether `path` lies inside the thread's own attachment folder under `dataDir`. */
export const inThreadAttachments = (dataDir: string, threadId: string, path: string): boolean =>
  isAbsolute(path) && isStrictlyInside(resolve(attachmentsDir(dataDir), threadId), path);

export const COMPANION_REFUSAL = "forbidden: the companion's sign-in can't make this call";

/**
 * Applied to every RPC on the companion's socket: refuses what `companionMay` doesn't allow, a
 * thread outside every workspace that the companion didn't start itself (it follows workspaces'
 * orchestrators and workers, and starts a focus's thread), a new thread outside the projects Gram
 * knows, and an attachment outside its thread's own folder; then hands the rest to `ActorGuard`,
 * as on the app's own socket.
 */
export class CompanionGuard extends RpcMiddleware.Service<CompanionGuard>()(
  "@gram/server/CompanionGuard",
) {
  static readonly layer = Layer.effect(
    CompanionGuard,
    Effect.gen(function* () {
      const actorGuard = yield* ActorGuard;
      const store = yield* ThreadStore;
      const { dataDir } = yield* ServerConfig;
      const started = yield* companionThreads(dataDir);
      const reachable = (threadId: string) =>
        started.has(threadId)
          ? Effect.succeed(true)
          : store.getThread(ThreadId.make(threadId)).pipe(
              Effect.map((thread) => thread.workspaceId !== undefined),
              Effect.orElseSucceed(() => true),
            );
      const reach = CompanionReach.of({
        reaches: reachable,
        reachesThread: (thread) => thread.workspaceId !== undefined || started.has(thread.id),
      });
      const knownProject = (root: unknown) =>
        store.listProjects.pipe(
          Effect.map((projects) =>
            projects.some((project) => project.root === root || project.repoRoot === root),
          ),
        );
      const refuse = Effect.die(new Error(COMPANION_REFUSAL));
      return CompanionGuard.of((unscoped, options) => {
        const call = unscoped.pipe(Effect.provideService(CompanionReach, reach));
        const action = options.rpc._tag;
        const payload = options.payload;
        if (!companionMay(action, payload)) return refuse;
        if (action === "thread.create")
          return knownProject(fieldsOf(payload)["projectRoot"]).pipe(
            Effect.flatMap((known) =>
              known
                ? actorGuard(call, options).pipe(
                    Effect.tap((thread: unknown) => {
                      const id = fieldsOf(thread)["id"];
                      return typeof id === "string" ? started.add(id) : Effect.void;
                    }),
                  )
                : refuse,
            ),
          );
        const threads = threadsNamed(action, payload);
        const paths = attachedPaths(action, payload);
        const threadId = threads[0];
        if (
          paths.length > 0 &&
          (threadId === undefined ||
            !paths.every((path) => inThreadAttachments(dataDir, threadId, path)))
        )
          return refuse;
        return Effect.forEach(threads, reachable).pipe(
          Effect.flatMap((each) => (each.every(Boolean) ? actorGuard(call, options) : refuse)),
        );
      });
    }),
  );
}
