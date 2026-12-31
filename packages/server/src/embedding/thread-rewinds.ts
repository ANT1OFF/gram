import { GitError, hostOf, InvalidState, ThreadId } from "@gram/contracts";
import { samePath } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { mayReachThread, NOT_YOUR_MACHINE, RoutedFor } from "../host/ownership.ts";
import { WorkerHosts } from "../host/worker-host.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { actorEventsOf } from "../rpc/actor-guard.ts";
import { filesOfPoint } from "../runtime/branch-place.ts";
import { usedCheckoutPaths } from "../runtime/create-in-checkout.ts";
import type { ThreadPoint } from "../runtime/thread-runtimes-shape.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { findCheckpoints, restoreCheckpoints, saveCheckpoints } from "../runtime/turn-files.ts";
import { answer, EmbedInbound, refusal } from "./inbound.ts";
import { ActingPerson } from "./person.ts";
import { NOT_READABLE, ONLY_READS, privacyOf, readableByOf, readerMay } from "./readable-by.ts";
import { makeStartParts } from "./start-parts.ts";
import { refusedPoint } from "./thread-branches.ts";
import { personOf } from "./thread-messages.ts";

export const FILES_NOT_SAVED =
  "The thread's files weren't saved at that message, so they can't go back. Go back without the files, and nothing in them changes.";
export const INSIDE_A_TURN =
  "That message is in the middle of a turn, and files are only saved before and after one. Go back without the files, or to another message.";
export const FOLDER_SHARED =
  "Another thread works in this thread's folder, so its files can't go back for this one alone. Go back without the files.";
export const MAIN_FOLDER =
  "This thread works in the repository's own folder and not in one of its own, so its files can't go back. Go back without the files.";
const NOT_SAVED_NOW =
  "The thread's files couldn't be saved as they are now, so nothing was changed.";

const BEFORE_REWIND = "rewind";

/** Serves the path; provides nothing. */
export const ThreadRewindsInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const hosts = yield* WorkerHosts;
    const { joinedOrOutlivingItsCaller } = yield* makeStartParts;

    const undoableFilesOf = (point: ThreadPoint) =>
      Effect.gen(function* () {
        const { thread } = point;
        if (point.insideTurn) return yield* new InvalidState({ message: INSIDE_A_TURN });
        const own = [thread.checkout, ...(thread.extraCheckouts ?? [])];
        if (own.some((checkout) => checkout.kind !== "worktree"))
          return yield* new InvalidState({ message: MAIN_FOLDER });
        const others = (yield* store.listThreads).filter(
          (each) => each.id !== thread.id && !each.parked,
        );
        const shared = own.some((checkout) =>
          usedCheckoutPaths(others, hostOf(checkout)).some((path) => samePath(path, checkout.path)),
        );
        if (shared) return yield* new InvalidState({ message: FOLDER_SHARED });
        yield* hosts.awaited(hostOf(thread.checkout), thread.id);
        const saved = yield* filesOfPoint(hosts, point);
        if (saved === undefined) return yield* new InvalidState({ message: FILES_NOT_SAVED });
        const checkouts = saved.map(({ checkout }) => checkout);
        const back = findCheckpoints(hosts, thread.id, BEFORE_REWIND, checkouts).pipe(
          Effect.flatMap((before) => restoreCheckpoints(hosts, before ?? [])),
          Effect.catch((error) =>
            Effect.logError("a rewind's files couldn't be put back").pipe(
              Effect.annotateLogs({ threadId: thread.id, reason: error.message }),
            ),
          ),
        );
        const put = Effect.gen(function* () {
          if (!(yield* saveCheckpoints(hosts, thread.id, BEFORE_REWIND, checkouts)))
            return yield* new GitError({ message: NOT_SAVED_NOW });
          yield* restoreCheckpoints(hosts, saved).pipe(Effect.onError(() => back));
        });
        return { put, back };
      });

    yield* inbound.route("POST", "thread-rewinds", (body) =>
      Effect.gen(function* () {
        const person = personOf(body?.["person"]);
        if (typeof person === "string") return refusal(400, person);
        const asked = body?.["threadId"];
        if (typeof asked !== "string" || asked === "")
          return refusal(400, "`threadId` is a thread's id");
        const messageId = body?.["messageId"];
        if (typeof messageId !== "string" || messageId === "")
          return refusal(400, "`messageId` is a message's id");
        const files = body?.["files"];
        if (typeof files !== "boolean")
          return refusal(400, "`files` says whether the files go back too");
        const id = ThreadId.make(asked);
        const rewind = Effect.gen(function* () {
          const thread = Option.getOrUndefined(yield* store.getThread(id).pipe(Effect.option));
          const reader = { subject: person.id };
          if (thread === undefined || !readerMay(reader, privacyOf(id)))
            return refusal(404, NOT_READABLE);
          if (!readerMay(reader, readableByOf(id))) return refusal(409, ONLY_READS);
          if (!(yield* mayReachThread(store.getThread, hosts.ownerOf, id)))
            return refusal(409, NOT_YOUR_MACHINE);
          const point = yield* runtimes.rewindPoint(id, messageId);
          yield* runtimes.rewindTo(point, files ? yield* undoableFilesOf(point) : undefined);
          yield* store.appendActorEvents(
            actorEventsOf(person, "thread.rewind", { threadId: id, messageId, files }, Date.now()),
          );
          return answer({
            rewound: true,
            conversation: point.conversation,
            files: files ? "point" : "untouched",
          });
        });
        return yield* joinedOrOutlivingItsCaller(
          `rewind ${person.id} ${id} ${messageId} ${files}`,
          rewind.pipe(
            Effect.provideService(ActingPerson, person.id),
            Effect.provideService(RoutedFor, { person: person.id }),
            Effect.catch((error) => Effect.succeed(refusedPoint(error))),
          ),
        );
      }),
    );
  }),
);
