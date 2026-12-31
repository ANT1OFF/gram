import { type ModelRef, ModelRef as ModelRefSchema, type Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { attachmentsDir } from "../attachments/attachments.ts";
import { ServerConfig } from "../config.ts";
import { mayReachThread, NOT_YOUR_MACHINE, RoutedFor } from "../host/ownership.ts";
import { WorkerHosts } from "../host/worker-host.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { actorEventsOf } from "../rpc/actor-guard.ts";
import { prepareBranchPlace } from "../runtime/branch-place.ts";
import { makeThreadCreator } from "../runtime/create-in-checkout.ts";
import { CheckoutService } from "../runtime/hooks.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { answer, EmbedInbound, type EmbedAnswer, refusal } from "./inbound.ts";
import {
  attachmentsOf,
  planMessageAttachments,
  THREAD_MESSAGE_BODY_MAX,
} from "./message-attachments.ts";
import { ObjectStore } from "./object-store.ts";
import { ActingPerson } from "./person.ts";
import { NOT_READABLE, privacyOf, readerMay } from "./readable-by.ts";
import { makeStartParts, START_KEY, uuidOfStart } from "./start-parts.ts";
import { personOf, quotedUnlessTyped, THREAD_MESSAGE_MAX } from "./thread-messages.ts";
import { isStartMode, THREAD_START_MODES } from "./thread-starts.ts";

const decodeModel = Schema.decodeUnknownOption(ModelRefSchema);

/** The thread a person's branch makes: the same for the same person and key, and no one else's. */
export const threadIdOfBranch = (person: string, key: string): ThreadId =>
  ThreadId.make(uuidOfStart("thread-branch", person, key));

/** What an inbound call on a point of a thread is refused with, once its body was read. */
export const refusedPoint = (error: {
  readonly _tag?: string;
  readonly message?: string;
}): EmbedAnswer =>
  error._tag === "ThreadNotFound"
    ? refusal(404, NOT_READABLE)
    : refusal(409, error.message ?? "the thread can't do that now");

const modelOnSourcesAccount = (source: ModelRef, asked: ModelRef | undefined): ModelRef => {
  if (asked === undefined || asked.agent !== source.agent) return asked ?? source;
  return asked.model === source.model
    ? { ...source, ...asked }
    : { ...asked, ...(source.profileId === undefined ? {} : { profileId: source.profileId }) };
};

/**
 * Who may read a branch: whoever may read its source, with the person who made it in the place of
 * the source's own, so that a reader's branch is theirs to write in.
 */
export const privacyOfBranch = (source: ThreadId, person: string) => {
  const privacy = privacyOf(source);
  if (privacy === undefined) return undefined;
  const readers = [privacy.readableBy, ...privacy.readers].filter((each) => each !== person);
  return { readableBy: person, ...(readers.length === 0 ? {} : { readers }) };
};

const made = (thread: Thread, created: boolean) =>
  answer({
    threadId: thread.id,
    created,
    ...(thread.checkout.branch === undefined ? {} : { branch: thread.checkout.branch }),
    conversation: thread.branchedAt?.conversation ?? "retold",
    files: thread.branchedAt?.files ?? "latest",
  });

/** Serves the path; provides nothing. */
export const ThreadBranchesInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const hosts = yield* WorkerHosts;
    const checkouts = yield* CheckoutService;
    const { prepare } = makeThreadCreator({ store, checkouts, runtimes });
    const config = yield* ServerConfig;
    const objects = yield* ObjectStore;
    const { joinedOrOutlivingItsCaller } = yield* makeStartParts;

    yield* inbound.route(
      "POST",
      "thread-branches",
      (body) =>
        Effect.gen(function* () {
          const person = personOf(body?.["person"]);
          if (typeof person === "string") return refusal(400, person);
          const key = body?.["key"];
          if (typeof key !== "string" || !START_KEY.test(key))
            return refusal(400, "`key` is 1 to 128 letters, digits, `_` or `-`");
          const asked = body?.["threadId"];
          if (typeof asked !== "string" || asked === "")
            return refusal(400, "`threadId` is a thread's id");
          const messageId = body?.["messageId"];
          if (messageId !== undefined && (typeof messageId !== "string" || messageId === ""))
            return refusal(400, "`messageId` is a message's id");
          const text = body?.["text"];
          if (
            text !== undefined &&
            (typeof text !== "string" || text.trim() === "" || text.length > THREAD_MESSAGE_MAX)
          )
            return refusal(400, `\`text\` is 1 to ${THREAD_MESSAGE_MAX} characters`);
          const title = body?.["title"];
          if (title !== undefined && (typeof title !== "string" || title.trim() === ""))
            return refusal(400, "`title` is the thread's name");
          const modelAsked = body?.["model"];
          const model =
            modelAsked === undefined ? Option.none<ModelRef>() : decodeModel(modelAsked);
          if (modelAsked !== undefined && Option.isNone(model))
            return refusal(400, "`model` is `{ agent, model }`");
          const mode = body?.["mode"];
          if (mode !== undefined && !isStartMode(mode))
            return refusal(400, `\`mode\` is one of ${THREAD_START_MODES.join(", ")}`);
          const files = attachmentsOf(body?.["attachments"]);
          if (typeof files === "string") return refusal(400, files);
          if (files.length > 0 && text === undefined)
            return refusal(400, "`attachments` go with a `text`");

          const sourceId = ThreadId.make(asked);
          const id = threadIdOfBranch(person.id, key);
          const start = Effect.gen(function* () {
            const before = Option.getOrUndefined(yield* store.getThread(id).pipe(Effect.option));
            if (before !== undefined) return made(before, false);
            const source = Option.getOrUndefined(
              yield* store.getThread(sourceId).pipe(Effect.option),
            );
            if (source === undefined || !readerMay({ subject: person.id }, privacyOf(sourceId)))
              return refusal(404, NOT_READABLE);
            if (!(yield* mayReachThread(store.getThread, hosts.ownerOf, sourceId)))
              return refusal(409, NOT_YOUR_MACHINE);
            const point = yield* runtimes.branchPoint(
              sourceId,
              messageId,
              Option.getOrUndefined(model),
            );
            const planned = planMessageAttachments(attachmentsDir(config.dataDir), id, key, files);
            const branch = `thread/${id.slice(0, 8)}`;
            const place = yield* prepareBranchPlace({ hosts, store, prepare }, point, branch);
            const thread = yield* planned.write(objects).pipe(
              Effect.andThen(
                runtimes.branch(point, {
                  id,
                  projectRoot: place.projectRoot,
                  place: {
                    checkout: place.checkout,
                    extraCheckouts: place.extraCheckouts,
                    additionalDirectories: place.additionalDirectories,
                  },
                  files: place.files,
                  title: title?.trim(),
                  model: modelOnSourcesAccount(source.model, Option.getOrUndefined(model)),
                  mode,
                  privacy: privacyOfBranch(sourceId, person.id),
                  input:
                    text === undefined
                      ? undefined
                      : {
                          text,
                          ...quotedUnlessTyped(body?.["typed"]),
                          ...(planned.attachments.length === 0
                            ? {}
                            : { attachments: planned.attachments }),
                        },
                }),
              ),
              Effect.onError(() =>
                store.getThread(id).pipe(
                  Effect.asVoid,
                  Effect.catch(() => Effect.andThen(planned.discard, place.remove)),
                ),
              ),
            );
            const at = Date.now();
            yield* store.appendActorEvents([
              ...actorEventsOf(person, "thread.branch", { threadId: sourceId, messageId }, at),
              ...actorEventsOf(
                person,
                "thread.create",
                { projectRoot: place.projectRoot },
                at,
                thread,
              ),
            ]);
            return made(thread, true);
          });
          return yield* joinedOrOutlivingItsCaller(
            id,
            start.pipe(
              Effect.provideService(ActingPerson, person.id),
              Effect.provideService(RoutedFor, { person: person.id }),
              Effect.catch((error) => Effect.succeed(refusedPoint(error))),
            ),
          );
        }),
      { maxBytes: THREAD_MESSAGE_BODY_MAX },
    );
  }),
);
