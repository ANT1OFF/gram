import { InvalidState, type LabelId, type Thread, ThreadId } from "@gram/contracts";
import { noteActed } from "../rpc/acted-words.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { GitStatePublisher } from "../git/publisher.ts";
import { mayReachThread, NOT_YOUR_MACHINE, ownersOf, RoutedFor } from "../host/ownership.ts";
import { mayActOnThread, NOT_YOUR_WORKSPACE } from "../host/workspace-owner.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { actorEventsOf } from "../rpc/actor-guard.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { answer, EmbedInbound, refusal } from "./inbound.ts";
import { ActingPerson } from "./person.ts";
import { NOT_READABLE, ONLY_READS, privacyOf, readableByOf, readerMay } from "./readable-by.ts";
import { personOf } from "./thread-messages.ts";

/** What a person may change of a thread from outside; at least one field. */
export const ThreadChange = Schema.Struct({
  title: Schema.optionalKey(
    Schema.Trim.check(Schema.isMinLength(1)).check(Schema.isMaxLength(200)),
  ),
  archived: Schema.optionalKey(Schema.Boolean),
  /** A label's name, or `null` for none. */
  label: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(200)))),
});
export type ThreadChange = typeof ThreadChange.Type;

const invalid = (message: string) => new InvalidState({ message });

/** Serves a thread's name, label and place on the active list to a person signed in outside. */
export const ThreadChangeInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const publisher = Option.getOrUndefined(yield* Effect.serviceOption(GitStatePublisher));
    const machines = Option.getOrUndefined(yield* Effect.serviceOption(RemoteHosts))?.machines;
    const ownerOf = ownersOf(machines);

    const refuseArchive = (thread: Thread) =>
      Effect.gen(function* () {
        if (thread.role === "orchestrator")
          return yield* invalid("An orchestrator isn't archived. Pause its workspace instead.");
        const status = yield* runtimes
          .status(thread.id)
          .pipe(Effect.orElseSucceed(() => "cold" as const));
        const asking = (yield* store.listRequests(thread.id)).length > 0;
        if (asking || status === "running" || status === "starting")
          return yield* invalid("The thread is working or waiting on an answer. Stop it first.");
      });

    const labelsNamed = (name: string | null) =>
      Effect.gen(function* () {
        if (name === null) return [];
        const labels = yield* store.listLabels;
        const wanted = name.trim().toLowerCase();
        const found = labels.find((label) => label.name.toLowerCase() === wanted);
        if (found !== undefined) return [found.id];
        const known = labels.map((label) => label.name).join(", ");
        return yield* invalid(
          known === ""
            ? "There are no labels here."
            : `There is no such label. There are: ${known}.`.slice(0, 500),
        );
      });

    const changeOne = (thread: Thread, change: ThreadChange) =>
      Effect.gen(function* () {
        if (thread.transferredTo !== undefined)
          return yield* invalid("The thread was moved elsewhere, so this copy stays as it is.");
        if (change.archived === true && !thread.parked) yield* refuseArchive(thread);
        const labels: ReadonlyArray<LabelId> | undefined =
          change.label === undefined ? undefined : yield* labelsNamed(change.label);
        yield* runtimes.updateThread(thread.id, (current) => ({
          ...current,
          ...(change.title === undefined ? {} : { title: change.title, userNamed: true }),
          ...(change.archived === undefined ? {} : { parked: change.archived }),
          ...(labels === undefined ? {} : { labels }),
        }));
        if (change.archived !== undefined && publisher !== undefined) yield* publisher.sync;
      });

    yield* inbound.route("POST", "thread-change", (body) =>
      Effect.gen(function* () {
        const person = personOf(body?.["person"]);
        if (typeof person === "string") return refusal(400, person);
        const asked = body?.["threadId"];
        if (typeof asked !== "string" || asked === "")
          return refusal(400, "`threadId` is a thread's id");
        const decoded = Schema.decodeUnknownOption(ThreadChange)(body?.["change"], {
          onExcessProperty: "error",
        });
        if (Option.isNone(decoded) || Object.keys(decoded.value).length === 0)
          return refusal(400, "`change` takes `title`, `archived` and `label`, at least one");
        const id = ThreadId.make(asked);
        return yield* Effect.gen(function* () {
          const thread = Option.getOrUndefined(yield* store.getThread(id).pipe(Effect.option));
          const reader = { subject: person.id };
          if (thread === undefined || !readerMay(reader, privacyOf(id)))
            return refusal(404, NOT_READABLE);
          if (!readerMay(reader, readableByOf(id))) return refusal(409, ONLY_READS);
          if (!(yield* mayReachThread(store.getThread, ownerOf, id)))
            return refusal(409, NOT_YOUR_MACHINE);
          if (!(yield* mayActOnThread(store, id))) return refusal(409, NOT_YOUR_WORKSPACE);
          if (decoded.value.title !== undefined)
            yield* noteActed(store, person.id, { threadId: id });
          yield* changeOne(thread, decoded.value);
          yield* store.appendActorEvents(
            actorEventsOf(
              person,
              "thread.change",
              { threadId: id, fields: Object.keys(decoded.value).toSorted() },
              Date.now(),
            ),
          );
          return answer({ changed: true });
        }).pipe(
          Effect.provideService(ActingPerson, person.id),
          Effect.provideService(RoutedFor, { person: person.id }),
          Effect.catch((error) =>
            Effect.succeed(
              error._tag === "ThreadNotFound"
                ? refusal(404, NOT_READABLE)
                : refusal(409, error.message),
            ),
          ),
        );
      }),
    );
  }),
);
