import { readableByOf, readerMay } from "./readable-by.ts";
import {
  ConversationRef,
  conversationRefProblem,
  InvalidState,
  ModelRef,
  ThreadId,
  ThreadRpcs,
  type UserInput,
} from "@gram/contracts";
import * as Schema from "effect/Schema";
import { Conversations } from "./conversations.ts";
import { Orchestration } from "../orchestration/service.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { mayReachThread, NOT_YOUR_MACHINE, ownersOf, RoutedFor } from "../host/ownership.ts";
import { mayActOnThread, NOT_YOUR_WORKSPACE } from "../host/workspace-owner.ts";
import { personsRuntimes } from "../host/person-wants.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import type { Actor } from "../http/fronted-identity.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { actorEventsOf } from "../rpc/actor-guard.ts";
import { resumeAfterMachineLost } from "../runtime/machine-lost.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { answer, EmbedInbound, refusal, type EmbedAnswer } from "./inbound.ts";
import { ObjectStore } from "./object-store.ts";
import { ActingPerson } from "./person.ts";
import {
  attachmentsOf,
  planMessageAttachments,
  THREAD_MESSAGE_BODY_MAX,
} from "./message-attachments.ts";
import { attachmentsDir } from "../attachments/attachments.ts";
import { ServerConfig } from "../config.ts";
import * as Predicate from "effect/Predicate";

/**
 * What of a platform's text its person didn't write. `typed` is the platform's word that the person
 * it names typed the whole of it, signed in at its own page. Without it an agent, an automation or
 * another app may have, and the platform only passed it on.
 */
export const quotedUnlessTyped = (typed: unknown): Pick<UserInput, "quotesOthers"> =>
  typed === true ? {} : { quotesOthers: true };

/** The longest message, as the platform's own API takes it. */
export const THREAD_MESSAGE_MAX = 20_000;

export const THREAD_MESSAGE_MODES = ["queue", "steer", "interrupt"] as const;
export type ThreadMessageMode = (typeof THREAD_MESSAGE_MODES)[number];

/**
 * How long the platform waits for the agent to say it took a steer. Past it the platform is told
 * the message is unconfirmed, before its own call gives up and a person sends the message again.
 */
export const STEER_TOLD_WITHIN_MS = 20_000;

const THREAD = /^[A-Za-z0-9_.:-]{1,200}$/;
const KEY = /^[A-Za-z0-9_-]{1,128}$/;
/** A person as the platform names them. */
export const PERSON = /^[A-Za-z0-9_.:@|-]{1,200}$/;

const sendRpc = [...ThreadRpcs.requests.values()].find((rpc) => rpc._tag === "thread.send")!;

/** The person the platform signed in, as a call's `person` names them, or what is wrong with it. */
export const personOf = (value: unknown): Actor | string => {
  if (!Predicate.isObject(value))
    return "`person` is the person the platform signed in, with their `id`";
  const { id, name } = value;
  if (typeof id !== "string" || !PERSON.test(id)) return "`person.id` is a person's id";
  if (name !== undefined && (typeof name !== "string" || name.trim() === "" || name.length > 200))
    return "`person.name` is 1 to 200 characters";
  return { id, name: typeof name === "string" ? name.trim() : id, role: "member" };
};

const failed = (error: { readonly _tag: string; readonly message?: string }): EmbedAnswer =>
  error._tag === "ThreadNotFound"
    ? refusal(404, "there is no such thread")
    : refusal(409, error.message ?? "the thread can't take that now");

interface Told {
  readonly queued: boolean;
  readonly unconfirmed?: true;
}

/**
 * What the platform is told of a steer: what `received` says, or that it is unconfirmed, when the
 * agent may or may not have taken it or hasn't said so in `STEER_TOLD_WITHIN_MS`. `received` is a
 * message's receipt, which goes on once nobody waits on it.
 */
export const toldInTime = <E extends { readonly _tag: string }, R>(
  received: Effect.Effect<Told, E | InvalidState, R>,
): Effect.Effect<Told, E | InvalidState, R> => {
  const unconfirmed = Effect.succeed<Told>({ queued: false, unconfirmed: true });
  return received.pipe(
    Effect.catch((error) =>
      error instanceof InvalidState && error.kept === "conversation"
        ? unconfirmed
        : Effect.fail(error),
    ),
    Effect.timeoutOrElse({ duration: STEER_TOLD_WITHIN_MS, orElse: () => unconfirmed }),
  );
};

/**
 * Steers a message Gram then holds until it lands, or sends it where the turn takes none. One the
 * agent may or may not have taken fails as kept in the `conversation`, for `toldInTime`.
 */
export const steerKept = (
  runtimes: Pick<ThreadRuntimesShape, "steer" | "send">,
  threadId: ThreadId,
  input: UserInput,
  interrupt = false,
) =>
  runtimes.steer(threadId, input, { keep: true, ...(interrupt ? { interrupt } : {}) }).pipe(
    Effect.as({ queued: false }),
    Effect.catchTag("InvalidState", ({ kept }) =>
      kept === undefined
        ? runtimes.send(threadId, input)
        : Effect.succeed({ queued: kept === "queue" }),
    ),
    Effect.catchTag("SteerUnconfirmed", ({ message }) =>
      Effect.fail(new InvalidState({ message, threadId, kept: "conversation" })),
    ),
  );

/** Serves both paths; provides nothing. */
export const ThreadMessagesInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const remoteHosts = Option.getOrUndefined(yield* Effect.serviceOption(RemoteHosts));
    const runtimes = personsRuntimes(yield* ThreadRuntimes, remoteHosts?.stops);
    const store = yield* ThreadStore;
    const machines = remoteHosts?.machines;
    const ownerOf = ownersOf(machines);
    const orchestration = Option.getOrUndefined(yield* Effect.serviceOption(Orchestration));
    const conversations = Option.getOrUndefined(yield* Effect.serviceOption(Conversations));
    const config = yield* ServerConfig;
    const objects = yield* ObjectStore;

    const asPerson = <A, E>(
      person: Actor,
      threadId: ThreadId,
      action: string,
      payload: Record<string, unknown>,
      effect: Effect.Effect<A, E>,
      from: "here" | "outside" = "here",
    ): Effect.Effect<A | "not-yours", E | InvalidState> =>
      Effect.gen(function* () {
        if (!(yield* mayReachThread(store.getThread, ownerOf, threadId)))
          return "not-yours" as const;
        if (!readerMay({ subject: person.id }, readableByOf(threadId))) return "not-yours" as const;
        const stopsForWhomeverThePlatformLets = action === "thread.interrupt";
        if (!stopsForWhomeverThePlatformLets && !(yield* mayActOnThread(store, threadId)))
          return yield* new InvalidState({ message: NOT_YOUR_WORKSPACE, threadId });
        yield* store.addThreadWords(
          threadId,
          from === "outside" ? { outside: [person.id] } : { people: [person.id] },
        );
        const result = yield* effect;
        yield* store.appendActorEvents(actorEventsOf(person, action, payload, Date.now(), result));
        return result;
      }).pipe(
        Effect.provideService(ActingPerson, person.id),
        Effect.provideService(RoutedFor, { person: person.id }),
      );

    const sendMessage = (body: Readonly<Record<string, unknown>> | undefined) =>
      Effect.gen(function* () {
        const threadId = body?.["threadId"];
        const key = body?.["key"];
        const text = body?.["text"];
        const mode = body?.["mode"] ?? "queue";
        if (typeof threadId !== "string" || !THREAD.test(threadId))
          return refusal(400, "`threadId` is a thread's id");
        const person = personOf(body?.["person"]);
        if (typeof person === "string") return refusal(400, person);
        if (typeof key !== "string" || !KEY.test(key))
          return refusal(400, "`key` is 1 to 128 letters, digits, `_` or `-`");
        if (typeof text !== "string" || text.trim() === "" || text.length > THREAD_MESSAGE_MAX)
          return refusal(400, `\`text\` is 1 to ${THREAD_MESSAGE_MAX} characters`);
        if (typeof mode !== "string" || !(THREAD_MESSAGE_MODES as readonly string[]).includes(mode))
          return refusal(400, "`mode` is `queue`, `steer` or `interrupt`");
        const given = body?.["conversation"];
        const problem = given === undefined ? undefined : conversationRefProblem(given);
        if (problem !== undefined) return refusal(400, problem);
        const conversation = Schema.is(ConversationRef)(given) ? given : undefined;
        if (conversation !== undefined && conversations === undefined)
          return refusal(409, "this server keeps no conversations");
        const claiming = body?.["claimConversation"];
        if (claiming !== undefined && typeof claiming !== "boolean")
          return refusal(400, "`claimConversation` is `true` or `false`");
        if (claiming === true && conversation === undefined)
          return refusal(400, "`claimConversation` needs a `conversation`");
        const files = attachmentsOf(body?.["attachments"]);
        if (typeof files === "string") return refusal(400, files);
        const id = ThreadId.make(threadId);
        if (Option.isNone(yield* store.getThread(id).pipe(Effect.option)))
          return refusal(404, "there is no such thread");
        const planned = planMessageAttachments(attachmentsDir(config.dataDir), id, key, files);

        const writer = body?.["person"];
        const input: UserInput = {
          text,
          ...quotedUnlessTyped(body?.["typed"]),
          ...(Predicate.isObject(writer) && typeof writer["name"] === "string"
            ? { writtenBy: writer["name"].trim() }
            : {}),
          ...(planned.attachments.length === 0 ? {} : { attachments: planned.attachments }),
          ...(conversation === undefined
            ? {}
            : {
                conversation: {
                  id: conversation.id,
                  ...(conversation.label === undefined ? {} : { label: conversation.label.trim() }),
                },
              }),
        };
        const keyed: UserInput = { ...input, clientMessageId: key };
        const deliver =
          mode === "queue"
            ? runtimes.send(id, keyed)
            : steerKept(runtimes, id, keyed, mode === "interrupt");
        const { quotesOthers: _typed, ...same } = input;
        const received = store.messageReceipt(
          id,
          key,
          ["embed", mode, same],
          sendRpc.successSchema,
          sendRpc.errorSchema,
          Effect.andThen(
            planned.write(objects),
            input.conversation === undefined || conversations === undefined
              ? deliver
              : Effect.andThen(
                  claiming === true
                    ? conversations.claim(id, input.conversation)
                    : conversations.arrive(id, input.conversation),
                  deliver,
                ),
          ),
        );
        const told: Effect.Effect<Told, Effect.Error<typeof received>> = mode === "queue"
          ? received
          : toldInTime(received);
        const outcome = yield* asPerson(
          person,
          id,
          mode === "queue" ? "thread.send" : "thread.steer",
          { threadId: id, clientMessageId: key },
          told,
          conversation === undefined || body?.["typed"] === true ? "here" : "outside",
        ).pipe(
          Effect.map((result) =>
            result === "not-yours"
              ? refusal(409, NOT_YOUR_MACHINE)
              : answer({
                  queued: result.queued,
                  ...(result.unconfirmed === true ? { unconfirmed: true } : {}),
                }),
          ),
          Effect.catch((error) => Effect.succeed(failed(error))),
        );
        return outcome;
      });
    yield* inbound.route("POST", "thread-messages", sendMessage, {
      maxBytes: THREAD_MESSAGE_BODY_MAX,
    });

    yield* inbound.route("POST", "thread-interrupt", (body) =>
      Effect.gen(function* () {
        const threadId = body?.["threadId"];
        if (typeof threadId !== "string" || !THREAD.test(threadId))
          return refusal(400, "`threadId` is a thread's id");
        const person = personOf(body?.["person"]);
        if (typeof person === "string") return refusal(400, person);
        const id = ThreadId.make(threadId);
        if (Option.isNone(yield* store.getThread(id).pipe(Effect.option)))
          return refusal(404, "there is no such thread");
        return yield* asPerson(
          person,
          id,
          "thread.interrupt",
          { threadId: id },
          runtimes.interrupt(id, { endLimitWait: true, by: { kind: "user" } }),
        ).pipe(
          Effect.map((result) =>
            result === "not-yours" ? refusal(409, NOT_YOUR_MACHINE) : answer({ interrupted: true }),
          ),
          Effect.catch((error) => Effect.succeed(failed(error))),
        );
      }),
    );

    yield* inbound.route("POST", "thread-fresh-session", (body) =>
      Effect.gen(function* () {
        const threadId = body?.["threadId"];
        if (typeof threadId !== "string" || !THREAD.test(threadId))
          return refusal(400, "`threadId` is a thread's id");
        const person = personOf(body?.["person"]);
        if (typeof person === "string") return refusal(400, person);
        const checkpoint = body?.["checkpoint"];
        if (checkpoint !== undefined && typeof checkpoint !== "boolean")
          return refusal(400, "`checkpoint` is true or false");
        const rawModel = body?.["model"];
        const model =
          rawModel === undefined
            ? undefined
            : Option.getOrUndefined(Schema.decodeUnknownOption(ModelRef)(rawModel));
        if (rawModel !== undefined && model === undefined)
          return refusal(400, "`model` is an agent and a model it lists");
        const id = ThreadId.make(threadId);
        const thread = Option.getOrUndefined(yield* store.getThread(id).pipe(Effect.option));
        if (thread === undefined) return refusal(404, "there is no such thread");
        if (thread.role !== "orchestrator") {
          if (model === undefined)
            return refusal(
              409,
              "a thread that isn't an orchestrator starts fresh only on another model: name `model`",
            );
          return yield* asPerson(
            person,
            id,
            "thread.startFreshOn",
            { threadId: id, model },
            runtimes.startFreshOn(id, model),
          ).pipe(
            Effect.map((result) =>
              result === "not-yours" ? refusal(409, NOT_YOUR_MACHINE) : answer({ started: true }),
            ),
            Effect.catch((error) => Effect.succeed(failed(error))),
          );
        }
        if (thread.workspaceId === undefined)
          return refusal(409, "only a workspace's orchestrator starts a fresh session");
        if (orchestration === undefined) return refusal(409, "this server runs no orchestration");
        const workspaceId = thread.workspaceId;
        const holder = yield* store.getWorkspace(workspaceId).pipe(
          Effect.map((state) => state.workspace.orchestratorThreadId),
          Effect.orElseSucceed(() => undefined),
        );
        if (holder !== id)
          return refusal(409, "this thread no longer holds its workspace's orchestrator");
        return yield* asPerson(
          person,
          id,
          "orchestrator.handoff",
          {
            workspaceId,
            ...(checkpoint === undefined ? {} : { checkpoint }),
            ...(model === undefined ? {} : { model }),
          },
          orchestration.handoff(workspaceId, "user", model, {
            ...(checkpoint === undefined ? {} : { checkpoint }),
            ...(model === undefined ? {} : { fresh: true }),
          }),
        ).pipe(
          Effect.map((result) =>
            result === "not-yours" ? refusal(409, NOT_YOUR_MACHINE) : answer({ started: true }),
          ),
          Effect.catch((error) => Effect.succeed(failed(error))),
        );
      }),
    );

    yield* inbound.route("POST", "thread-resume-machine-lost", (body) =>
      Effect.gen(function* () {
        const threadId = body?.["threadId"];
        if (typeof threadId !== "string" || !THREAD.test(threadId))
          return refusal(400, "`threadId` is a thread's id");
        const person = personOf(body?.["person"]);
        if (typeof person === "string") return refusal(400, person);
        const id = ThreadId.make(threadId);
        if (Option.isNone(yield* store.getThread(id).pipe(Effect.option)))
          return refusal(404, "there is no such thread");
        return yield* asPerson(
          person,
          id,
          "thread.resumeAfterMachineLost",
          { threadId: id },
          resumeAfterMachineLost(store, runtimes, id),
        ).pipe(
          Effect.map((result) =>
            result === "not-yours"
              ? refusal(409, NOT_YOUR_MACHINE)
              : result
                ? answer({ resumed: true })
                : refusal(409, "this thread's last turn wasn't cut off by a lost machine"),
          ),
          Effect.catch((error) => Effect.succeed(failed(error))),
        );
      }),
    );
  }),
);
