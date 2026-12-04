import { InvalidState, NotFound, plainWaitText, waitTitleOf, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { ThreadStore } from "../../persistence/thread-store.ts";
import { ActingPerson } from "../../embedding/person.ts";
import { ThreadWaits } from "../../waits/service.ts";
import type { Handlers } from "./common.ts";

const waitsFull = (threadId: ThreadId) => (full: { readonly open: number }) =>
  Effect.fail(
    new InvalidState({
      message: `${full.open} items already wait on you; mark one done first`,
      threadId,
    }),
  );

/**
 * `thread.resolveWait` and `thread.addWait`: what the user does to a thread's
 * Waiting on you. Done, Dismiss (not done, with why) and Undo resolve or reopen an item; the agent
 * hears of each with the next message, and of a Done or Dismiss of an item it raised without one,
 * once Undo has lapsed (`makeWaitWakes`).
 */
export const threadWaitHandlers = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const waits = yield* ThreadWaits;

  return {
    "thread.resolveWait": ({ threadId, id, undo, dismiss, note }) =>
      Effect.gen(function* () {
        yield* store.getThread(threadId);
        const person = yield* ActingPerson;
        const why = note === undefined ? "" : plainWaitText(note);
        const { item } = yield* waits
          .resolve(
            threadId,
            id,
            undo === true
              ? undefined
              : {
                  by: "user",
                  at: Date.now(),
                  ...(dismiss === true ? { ending: "dismissed" as const } : {}),
                  ...(dismiss === true && why !== "" ? { note: why } : {}),
                },
            undefined,
            person,
          )
          .pipe(Effect.catchTag("WaitsFull", waitsFull(threadId)));
        return item;
      }),
    "thread.addWait": ({ threadId, messageId, kind, title }) =>
      Effect.gen(function* () {
        yield* store.getThread(threadId);
        const message = yield* store.getMessage(threadId, messageId);
        if (message === undefined) {
          return yield* new NotFound({
            entity: "message",
            id: messageId,
            message: "That message isn't saved yet; try again once the reply has finished.",
          });
        }
        const named =
          title === undefined
            ? waitTitleOf(
                message.parts
                  .flatMap((part) => (part.type === "text" ? [part.text] : []))
                  .join("\n"),
              )
            : plainWaitText(title);
        if (named === undefined || named === "") {
          return yield* new InvalidState({
            message: "That message has no text to name the item by; give it a title.",
            threadId,
          });
        }
        const { item } = yield* waits
          .put(threadId, { kind: kind ?? "draft", title: named, anchor: messageId }, "user")
          .pipe(Effect.catchTag("WaitsFull", waitsFull(threadId)));
        return item;
      }),
  } satisfies Partial<Handlers>;
});
