import { sessionHostOf, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import { othersWrote } from "../persistence/thread-words.ts";
import { placedOn } from "./hosted-machine-use.ts";
import { answer, EmbedInbound, refusal } from "./inbound.ts";

const ID = /^[A-Za-z0-9_.:-]{1,200}$/;
const PERSON = /^[A-Za-z0-9_.:@|-]{1,200}$/;

type Reads = Pick<ThreadStoreShape, "placedThreads" | "threadWords">;

const threadsOn = (
  store: Reads,
  machine: string,
): Effect.Effect<ReadonlyArray<ThreadId> | undefined> =>
  Effect.gen(function* () {
    const { threads, missing } = yield* store.placedThreads;
    if (missing) return undefined;
    return threads
      .filter((each) => placedOn(each, machine) || sessionHostOf(each) === machine)
      .map(({ id }) => id);
  });

const othersWroteIn = (
  store: Reads,
  threads: ReadonlyArray<ThreadId> | undefined,
  person: string,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    if (threads === undefined || threads.length === 0) return true;
    for (const id of threads) if (othersWrote(yield* store.threadWords(id), person)) return true;
    return false;
  });

/**
 * Serves `thread-writers`: whether another person than the one named wrote in a thread, or in any
 * thread placed on a machine, archived and closed ones included. It says so too wherever that can't
 * be told: for no thread, and for a machine while any thread's row can't be read. Provides nothing.
 */
export const ThreadWritersInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const store = yield* ThreadStore;

    yield* inbound.route("POST", "thread-writers", (body) =>
      Effect.gen(function* () {
        const { person, threadId, machineId } = body ?? {};
        if (typeof person !== "string" || !PERSON.test(person))
          return refusal(400, "`person` is a person's id");
        if ((threadId === undefined) === (machineId === undefined))
          return refusal(400, "name a `threadId` or a `machineId`");
        const named = threadId ?? machineId;
        if (typeof named !== "string" || !ID.test(named))
          return refusal(400, "`threadId` is a thread's id, and `machineId` a machine's");
        const threads =
          threadId === undefined ? yield* threadsOn(store, named) : [ThreadId.make(named)];
        return answer({ othersWrote: yield* othersWroteIn(store, threads, person) });
      }),
    );
  }),
);
