import {
  type CheckoutRequest,
  defaultSlotOf,
  ModelRef,
  type PermissionMode,
  ThreadId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { RoutedFor } from "../host/ownership.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { actorEventsOf } from "../rpc/actor-guard.ts";
import { makeThreadCreator, prepareWithOthers } from "../runtime/create-in-checkout.ts";
import { CheckoutService } from "../runtime/hooks.ts";
import { AgentHosts } from "../runtime/agent-hosts.ts";
import { discoverDefaultModel } from "../runtime/default-model.ts";
import { resolveSessionModelHere, slotHereNow } from "../runtime/model-slots.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { answer, EmbedInbound, refusal } from "./inbound.ts";
import { ObjectStore } from "./object-store.ts";
import { ActingPerson } from "./person.ts";
import { makeStartParts, remotesOf, START_KEY, uuidOfStart } from "./start-parts.ts";
import { attachmentsDir } from "../attachments/attachments.ts";
import { ServerConfig } from "../config.ts";
import {
  attachmentsOf,
  planMessageAttachments,
  THREAD_MESSAGE_BODY_MAX,
} from "./message-attachments.ts";
import { personOf, quotedUnlessTyped, THREAD_MESSAGE_MAX } from "./thread-messages.ts";

const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._/-]{1,200}(?<![./])$/;

const decodeModel = Schema.decodeUnknownOption(ModelRef);

/**
 * The permission modes a start may ask for: the ones New task offers. `dontAsk` is not one of them,
 * since nothing can ask in it and an outward gate doesn't hold there.
 */
export const THREAD_START_MODES: ReadonlyArray<PermissionMode> = [
  "default",
  "acceptEdits",
  "plan",
  "auto",
  "bypassPermissions",
];
export const isStartMode = (mode: unknown): mode is PermissionMode =>
  THREAD_START_MODES.some((each) => each === mode);

/**
 * The thread a person's start makes: the same for the same person and key, so a start sent again
 * finds the one it made, and another person's key never names it.
 */
export const threadIdOfStart = (person: string, key: string): ThreadId =>
  ThreadId.make(uuidOfStart("thread-start", person, key));

const person0 = (body: Record<string, unknown> | undefined): string => {
  const person = personOf(body?.["person"]);
  return typeof person === "string" ? "" : person.id;
};

/** Serves the path; provides nothing. */
export const ThreadStartsInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const checkouts = yield* CheckoutService;
    const creator = makeThreadCreator({ store, checkouts, runtimes });
    const hosts = yield* AgentHosts;
    const config = yield* ServerConfig;
    const objects = yield* ObjectStore;
    const { projectsOf, joinedOrOutlivingItsCaller } = yield* makeStartParts;

    yield* inbound.route(
      "POST",
      "thread-starts",
      (body) =>
        Effect.gen(function* () {
          const person = personOf(body?.["person"]);
          if (typeof person === "string") return refusal(400, person);
          const key = body?.["key"];
          if (typeof key !== "string" || !START_KEY.test(key))
            return refusal(400, "`key` is 1 to 128 letters, digits, `_` or `-`");
          const text = body?.["text"];
          if (typeof text !== "string" || text.trim() === "" || text.length > THREAD_MESSAGE_MAX)
            return refusal(400, `\`text\` is 1 to ${THREAD_MESSAGE_MAX} characters`);
          const title = body?.["title"];
          if (title !== undefined && (typeof title !== "string" || title.trim() === ""))
            return refusal(400, "`title` is the thread's name");
          const named = body?.["branch"];
          const existing = Predicate.isObject(named);
          const branchAsked = existing ? named["existing"] : named;
          if (
            (branchAsked !== undefined || existing) &&
            (typeof branchAsked !== "string" || !BRANCH.test(branchAsked))
          )
            return refusal(400, "`branch` is a branch name, or `{ existing }` with one");
          const modelAsked = body?.["model"];
          const model = modelAsked === undefined ? undefined : decodeModel(modelAsked);
          if (model !== undefined && Option.isNone(model))
            return refusal(400, "`model` is `{ agent, model }`");
          const mode = body?.["mode"];
          if (mode !== undefined && !isStartMode(mode))
            return refusal(400, `\`mode\` is one of ${THREAD_START_MODES.join(", ")}`);
          const listed = body?.["repositories"];
          const remotes = remotesOf(listed);
          if (typeof remotes === "string") return refusal(400, remotes);

          const files = attachmentsOf(body?.["attachments"]);
          if (typeof files === "string") return refusal(400, files);

          const id = threadIdOfStart(person.id, key);
          const planned = planMessageAttachments(attachmentsDir(config.dataDir), id, key, files);
          const attached = Effect.map(planned.kept, (kept) =>
            kept ? { attached: files.length } : {},
          );
          const start = Effect.gen(function* () {
            const before = yield* store.getThread(id).pipe(Effect.option);
            if (Option.isSome(before))
              return answer({
                threadId: id,
                created: false,
                ...(yield* attached),
                ...(before.value.checkout.branch === undefined
                  ? {}
                  : { branch: before.value.checkout.branch }),
              });
            const [own, ...others] = yield* projectsOf(remotes);
            const branch = branchAsked ?? `thread/${id.slice(0, 8)}`;
            const base = existing ? `origin/${branch}` : undefined;
            const request: CheckoutRequest = {
              kind: "newWorktree",
              branch,
              ...(base === undefined ? {} : { base, fromOrigin: true }),
            };
            const place = yield* prepareWithOthers(
              { prepare: creator.prepare, discard: checkouts.discard },
              request,
              own.root,
              others.map((other) => other.root),
            );
            const discard = Effect.forEach(
              [place.checkout, ...place.extraCheckouts],
              checkouts.discard,
              { discard: true },
            );
            const create = runtimes.create({
              id,
              projectRoot: own.root,
              checkout: place.checkout,
              ...(place.extraCheckouts.length === 0
                ? {}
                : { extraCheckouts: place.extraCheckouts }),
              ...(place.additionalDirectories.length === 0
                ? {}
                : { additionalDirectories: place.additionalDirectories }),
              ...(model === undefined ? {} : { model: model.value }),
              ...(isStartMode(mode) ? { mode } : {}),
              ...(typeof title === "string" ? { title: title.trim() } : {}),
              input: {
                text,
                ...quotedUnlessTyped(body?.["typed"]),
                ...(planned.attachments.length === 0 ? {} : { attachments: planned.attachments }),
              },
            });
            const thread = yield* Effect.andThen(planned.write(objects), create).pipe(
              Effect.onError(() => Effect.andThen(planned.discard, discard)),
            );
            yield* store.appendActorEvents(
              actorEventsOf(
                person,
                "thread.create",
                { projectRoot: own.root, repositories: listed },
                Date.now(),
                thread,
              ),
            );
            return answer({ threadId: thread.id, created: true, branch, ...(yield* attached) });
          });
          return yield* joinedOrOutlivingItsCaller(
            id,
            start.pipe(
              Effect.provideService(ActingPerson, person.id),
              Effect.provideService(RoutedFor, { person: person.id }),
              Effect.catch((error: { readonly message?: string }) =>
                Effect.succeed(refusal(409, error.message ?? "the thread couldn't start now")),
              ),
            ),
          );
        }),
      { maxBytes: THREAD_MESSAGE_BODY_MAX },
    );

    yield* inbound.route("POST", "thread-start-model", (body) =>
      Effect.gen(function* () {
        const person = personOf(body?.["person"]);
        if (typeof person === "string") return refusal(400, person);
        const settings = yield* store.getSettings;
        const selected =
          (yield* slotHereNow(hosts, defaultSlotOf(settings)).pipe(
            Effect.map((here) => here.model),
          )) ?? (yield* discoverDefaultModel(hosts));
        const model = yield* resolveSessionModelHere(hosts, selected, { exact: true });
        return answer({
          model: { agent: model.agent, model: model.model },
          mode: settings.agents.defaultMode,
        });
      }).pipe(
        Effect.provideService(ActingPerson, person0(body)),
        Effect.provideService(RoutedFor, { person: person0(body) }),
        Effect.catch((error: { readonly message?: string }) =>
          Effect.succeed(refusal(409, error.message ?? "no model can run a thread here now")),
        ),
      ),
    );
  }),
);
