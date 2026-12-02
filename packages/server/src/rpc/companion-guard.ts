import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import { ActorGuard } from "./actor-guard.ts";

/**
 * What the desktop companion may call on its own socket (`COMPANION_SOCKET_PATH`): what it shows
 * (the workspaces, their orchestrators' threads and what waits on the person) and what it does
 * (a message to a thread, an answer to a card, starting a workspace's orchestrator, reconnecting
 * a thread's tools). Everything else is refused, so an RPC added later is closed to the companion
 * until it is named here. Before naming one, find the companion window's call to it: the
 * companion renders content from more sources than any other window (imported skins, thread
 * text), so its reach is kept to what it uses. Settings, connectors, git, pull requests, files
 * beyond images, terminals, memory writes and everything a workspace is set up with stay with the
 * app's own windows.
 */
export const COMPANION_RPCS: ReadonlySet<string> = new Set([
  "app.handshake",
  "events.subscribe",
  "settings.get",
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
]);

const fieldsOf = (value: unknown): Record<string, unknown> =>
  Predicate.isObject(value) ? value : {};

const onlyTyped = (input: unknown): boolean =>
  Predicate.isObject(input) &&
  Object.keys(input).every((key) => key === "text" || key === "attachments");

const answersOnce = (answer: unknown): boolean => {
  const fields = fieldsOf(answer);
  return fields["kind"] !== "approval" || fields["scope"] === "once";
};

const companionRefusesPayload = (action: string, payload: unknown): boolean => {
  const fields = fieldsOf(payload);
  switch (action) {
    case "thread.send":
      return !onlyTyped(fields["input"]) || "deviceGrant" in fields;
    case "thread.steer":
      return !onlyTyped(fields["input"]) || "interrupt" in fields;
    case "thread.respond":
      return !answersOnce(fields["answer"]);
    case "thread.respondMany":
      return (
        !Array.isArray(fields["answers"]) ||
        !fields["answers"].every((each: unknown) => answersOnce(fieldsOf(each)["answer"]))
      );
    case "orchestrator.open":
      return "projectId" in fields || typeof fields["workspaceId"] !== "string";
    default:
      return false;
  }
};

/** Whether the companion's sign-in may make this call. */
export const companionMay = (action: string, payload: unknown): boolean =>
  COMPANION_RPCS.has(action) && !companionRefusesPayload(action, payload);

export const COMPANION_REFUSAL = "forbidden: the companion's sign-in can't make this call";

/**
 * Applied to every RPC on the companion's socket: refuses what `companionMay` doesn't allow, then
 * hands the rest to `ActorGuard`, as on the app's own socket.
 */
export class CompanionGuard extends RpcMiddleware.Service<CompanionGuard>()(
  "@gram/server/CompanionGuard",
) {
  static readonly layer = Layer.effect(
    CompanionGuard,
    Effect.gen(function* () {
      const actorGuard = yield* ActorGuard;
      return CompanionGuard.of((call, options) =>
        companionMay(options.rpc._tag, options.payload)
          ? actorGuard(call, options)
          : Effect.die(new Error(COMPANION_REFUSAL)),
      );
    }),
  );
}
