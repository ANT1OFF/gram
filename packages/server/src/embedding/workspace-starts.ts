import {
  Autonomy,
  DISCOVER_MESSAGE,
  ModelRef,
  ThreadRpcs,
  WORKSPACE_MACHINE_NOT_RUNNING,
  WorkspaceEnvironment,
  WorkspaceId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { RoutedFor } from "../host/ownership.ts";
import { Orchestration } from "../orchestration/service.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { actorEventsOf } from "../rpc/actor-guard.ts";
import { personsRuntimes } from "../host/person-wants.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { answer, type EmbedHandler, EmbedInbound, refusal } from "./inbound.ts";
import { ObjectStore } from "./object-store.ts";
import { ActingPerson } from "./person.ts";
import { attachmentsDir } from "../attachments/attachments.ts";
import { ServerConfig } from "../config.ts";
import {
  attachmentsOf,
  planMessageAttachments,
  THREAD_MESSAGE_BODY_MAX,
} from "./message-attachments.ts";
import { makeStartParts, remotesOf, START_KEY, uuidOfStart } from "./start-parts.ts";
import {
  personOf,
  quotedUnlessTyped,
  steerKept,
  THREAD_MESSAGE_MAX,
  toldInTime,
} from "./thread-messages.ts";
import { workspaceMachineName } from "./workspace-machines.ts";

const isAutonomy = Schema.is(Autonomy);
const isEnvironment = Schema.is(WorkspaceEnvironment);
const NAME_MAX = 100;
const decodeModel = Schema.decodeUnknownOption(ModelRef);
const sendRpc = [...ThreadRpcs.requests.values()].find((rpc) => rpc._tag === "thread.send")!;

/** The workspace a person's start makes, the same for the same person and key. */
export const workspaceIdOfStart = (person: string, key: string): WorkspaceId =>
  WorkspaceId.make(uuidOfStart("workspace-start", person, key));

/**
 * Starts a workspace in repositories, with its orchestrator, for a person signed in outside. One
 * with an `environment` runs on a machine of its own: while that isn't online the answer is 409
 * with the `machine` to start, and the same start is sent again once it is. The same start answers
 * at `workspace-environment-starts`, which a server too old to know `environment` doesn't have.
 */
export const WorkspaceStartsInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const runtimes = personsRuntimes(
      yield* ThreadRuntimes,
      Option.getOrUndefined(yield* Effect.serviceOption(RemoteHosts))?.stops,
    );
    const store = yield* ThreadStore;
    const orchestration = Option.getOrUndefined(yield* Effect.serviceOption(Orchestration));
    if (orchestration === undefined) return;
    const config = yield* ServerConfig;
    const objects = yield* ObjectStore;
    const { projectsOf, joinedOrOutlivingItsCaller } = yield* makeStartParts;

    const begin: EmbedHandler = (body) =>
      Effect.gen(function* () {
        const person = personOf(body?.["person"]);
        if (typeof person === "string") return refusal(400, person);
        const key = body?.["key"];
        if (typeof key !== "string" || !START_KEY.test(key))
          return refusal(400, "`key` is 1 to 128 letters, digits, `_` or `-`");
        const text = body?.["text"];
        if (
          text !== undefined &&
          (typeof text !== "string" || text.trim() === "" || text.length > THREAD_MESSAGE_MAX)
        )
          return refusal(400, `\`text\` is 1 to ${THREAD_MESSAGE_MAX} characters`);
        const writer = body?.["person"];
        const named = Predicate.isObject(writer) && writer["name"] !== undefined;
        const files = attachmentsOf(body?.["attachments"]);
        if (typeof files === "string") return refusal(400, files);
        if (files.length > 0 && text === undefined)
          return refusal(400, "`attachments` go with a `text`");
        const name = body?.["name"];
        if (
          name !== undefined &&
          (typeof name !== "string" || name.trim() === "" || name.trim().length > NAME_MAX)
        )
          return refusal(400, `\`name\` is 1 to ${NAME_MAX} characters`);
        const autonomy = body?.["autonomy"];
        if (autonomy !== undefined && !isAutonomy(autonomy))
          return refusal(400, "`autonomy` is `supervised`, `publish` or `full`");
        const modelAsked = body?.["model"];
        const model = modelAsked === undefined ? undefined : decodeModel(modelAsked);
        if (model !== undefined && Option.isNone(model))
          return refusal(400, "`model` is `{ agent, model }`");
        const workerAsked = body?.["workerModel"];
        const workerModel = workerAsked === undefined ? undefined : decodeModel(workerAsked);
        if (workerModel !== undefined && Option.isNone(workerModel))
          return refusal(400, "`workerModel` is `{ agent, model }`");
        const discover = body?.["discover"];
        if (discover !== undefined && typeof discover !== "boolean")
          return refusal(400, "`discover` is true or false");
        const environment = body?.["environment"];
        if (environment !== undefined && !isEnvironment(environment))
          return refusal(400, "`environment` is an environment's id");
        const listed = body?.["repositories"];
        const remotes = remotesOf(listed);
        if (typeof remotes === "string") return refusal(400, remotes);

        const workspaceId = workspaceIdOfStart(person.id, key);
        const start = Effect.gen(function* () {
          const { thread, ...made } = yield* orchestration.startNew({
            workspaceId,
            projects: projectsOf(remotes),
            ...(typeof name === "string" ? { name: name.trim() } : {}),
            ...(autonomy === undefined ? {} : { autonomy }),
            ...(model === undefined ? {} : { model: model.value }),
            ...(workerModel === undefined ? {} : { workerModel: workerModel.value }),
            ...(environment === undefined ? {} : { environment }),
          });
          if (made.created)
            yield* store.appendActorEvents(
              actorEventsOf(
                person,
                "workspace.start",
                { workspaceId, repositories: listed },
                Date.now(),
                thread,
              ),
            );
          const planned = planMessageAttachments(
            attachmentsDir(config.dataDir),
            thread.id,
            key,
            files,
          );
          const input =
            text === undefined
              ? undefined
              : {
                  text,
                  ...quotedUnlessTyped(body?.["typed"]),
                  ...(named ? { writtenBy: person.name } : {}),
                  ...(planned.attachments.length === 0 ? {} : { attachments: planned.attachments }),
                };
          const unsent =
            input === undefined
              ? undefined
              : yield* toldInTime(
                  store.messageReceipt(
                    thread.id,
                    key,
                    ["embed", "start", input.text],
                    sendRpc.successSchema,
                    sendRpc.errorSchema,
                    Effect.andThen(planned.write(objects), steerKept(runtimes, thread.id, input)),
                  ),
                ).pipe(
                  Effect.map(({ unconfirmed }) =>
                    unconfirmed === true ? "it hasn't confirmed the message yet" : undefined,
                  ),
                  Effect.catch((error: { readonly message?: string }) =>
                    Effect.succeed(error.message ?? "the message couldn't be sent"),
                  ),
                );
          const undiscovered =
            discover === true
              ? yield* toldInTime(
                  store.messageReceipt(
                    thread.id,
                    `${key}:discover`,
                    ["embed", "discover"],
                    sendRpc.successSchema,
                    sendRpc.errorSchema,
                    steerKept(runtimes, thread.id, {
                      text: DISCOVER_MESSAGE,
                      ...quotedUnlessTyped(undefined),
                    }),
                  ),
                ).pipe(
                  Effect.map(({ unconfirmed }) =>
                    unconfirmed === true ? "it hasn't confirmed it yet" : undefined,
                  ),
                  Effect.catch((error: { readonly message?: string }) =>
                    Effect.succeed(error.message ?? "it couldn't be asked"),
                  ),
                )
              : undefined;
          return answer({
            workspaceId,
            threadId: thread.id,
            ...made,
            ...(undiscovered === undefined ? {} : { undiscovered }),
            ...(unsent !== undefined
              ? { unsent }
              : (yield* planned.kept)
                ? { attached: files.length }
                : {}),
          });
        });
        return yield* joinedOrOutlivingItsCaller(
          workspaceId,
          start.pipe(
            Effect.provideService(ActingPerson, person.id),
            Effect.provideService(RoutedFor, { person: person.id }),
            Effect.catch((error: { readonly message?: string }) =>
              Effect.succeed({
                status: 409,
                body: {
                  error: error.message ?? "the workspace couldn't start now",
                  ...(environment !== undefined &&
                  error.message?.startsWith(WORKSPACE_MACHINE_NOT_RUNNING) === true
                    ? {
                        machine: {
                          workspace: workspaceId,
                          name: workspaceMachineName(person.id, workspaceId),
                        },
                      }
                    : {}),
                },
              }),
            ),
          ),
        );
      });
    const limits = { maxBytes: THREAD_MESSAGE_BODY_MAX };
    yield* inbound.route("POST", "workspace-starts", begin, limits);
    yield* inbound.route("POST", "workspace-environment-starts", begin, limits);
  }),
);
