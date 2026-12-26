import { Autonomy, ModelRef, ThreadRpcs, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { RoutedFor } from "../host/ownership.ts";
import { Orchestration } from "../orchestration/service.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { actorEventsOf } from "../rpc/actor-guard.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { answer, EmbedInbound, refusal } from "./inbound.ts";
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

const isAutonomy = Schema.is(Autonomy);
const NAME_MAX = 100;
const decodeModel = Schema.decodeUnknownOption(ModelRef);
const sendRpc = [...ThreadRpcs.requests.values()].find((rpc) => rpc._tag === "thread.send")!;

/** The workspace a person's start makes, the same for the same person and key. */
export const workspaceIdOfStart = (person: string, key: string): WorkspaceId =>
  WorkspaceId.make(uuidOfStart("workspace-start", person, key));

/** Starts a workspace in repositories, with its orchestrator, for a person signed in outside. */
export const WorkspaceStartsInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const orchestration = Option.getOrUndefined(yield* Effect.serviceOption(Orchestration));
    if (orchestration === undefined) return;
    const config = yield* ServerConfig;
    const { projectsOf, joinedOrOutlivingItsCaller } = yield* makeStartParts;

    yield* inbound.route(
      "POST",
      "workspace-starts",
      (body) =>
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
                    ...(planned.attachments.length === 0
                      ? {}
                      : { attachments: planned.attachments }),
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
                      Effect.andThen(planned.write, steerKept(runtimes, thread.id, input)),
                    ),
                  ).pipe(
                    Effect.map(({ unconfirmed }) =>
                      unconfirmed === true ? "it hasn't confirmed the message yet" : undefined,
                    ),
                    Effect.catch((error: { readonly message?: string }) =>
                      Effect.succeed(error.message ?? "the message couldn't be sent"),
                    ),
                  );
            return answer({
              workspaceId,
              threadId: thread.id,
              ...made,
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
                Effect.succeed(refusal(409, error.message ?? "the workspace couldn't start now")),
              ),
            ),
          );
        }),
      { maxBytes: THREAD_MESSAGE_BODY_MAX },
    );
  }),
);
