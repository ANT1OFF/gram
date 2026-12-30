import { sessionHostOf, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import { othersWrote } from "../persistence/thread-words.ts";
import { placedOn } from "./hosted-machine-use.ts";
import { answer, EmbedInbound, refusal } from "./inbound.ts";

const ID = /^[A-Za-z0-9_.:-]{1,200}$/;
const PERSON = /^[A-Za-z0-9_.:@|-]{1,200}$/;

type Why = "wrote" | "untold";

type Reads = Pick<ThreadStoreShape, "placedThreads" | "threadWords">;

const threadsOn = (
  store: Reads,
  machine: string,
  startedAt: number | undefined,
): Effect.Effect<ReadonlyArray<ThreadId> | undefined> =>
  Effect.gen(function* () {
    const { threads, missing } = yield* store.placedThreads(startedAt);
    if (missing) return undefined;
    return threads
      .filter((each) => placedOn(each, machine) || sessionHostOf(each) === machine)
      .map(({ id }) => id);
  });

const othersWroteIn = (
  store: Reads,
  threads: ReadonlyArray<ThreadId> | undefined,
  person: string,
): Effect.Effect<Why | undefined> =>
  Effect.gen(function* () {
    let found: Why | undefined =
      threads === undefined || threads.length === 0 ? "untold" : undefined;
    for (const id of threads ?? []) {
      const words = yield* store.threadWords(id);
      if (words.writers.some((each) => each !== person)) return "wrote";
      if (othersWrote(words, person)) found = "untold";
    }
    return found;
  });

/**
 * Serves `thread-writers`: whether another person than the one named wrote in a thread, or in any
 * thread placed on a machine, archived and closed ones included. It says so too wherever that can't
 * be told: for no thread, and for a machine while any thread's row can't be read or a thread closed
 * since it started may be forgotten. `why` says which:
 * somebody `wrote`, or it is `untold`. With `startedAt`, the platform's word of when the machine
 * started afresh, threads closed before it are left out: nothing of theirs can still run there.
 * Provides nothing.
 */
export const ThreadWritersInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const store = yield* ThreadStore;

    yield* inbound.route("POST", "thread-writers", (body) =>
      Effect.gen(function* () {
        const { person, threadId, machineId, startedAt } = body ?? {};
        if (typeof person !== "string" || !PERSON.test(person))
          return refusal(400, "`person` is a person's id");
        if ((threadId === undefined) === (machineId === undefined))
          return refusal(400, "name a `threadId` or a `machineId`");
        const named = threadId ?? machineId;
        if (typeof named !== "string" || !ID.test(named))
          return refusal(400, "`threadId` is a thread's id, and `machineId` a machine's");
        if (startedAt !== undefined && (typeof startedAt !== "number" || machineId === undefined))
          return refusal(400, "`startedAt` is when the machine started, in epoch milliseconds");
        const threads =
          threadId === undefined
            ? yield* threadsOn(store, named, startedAt)
            : [ThreadId.make(named)];
        const why = yield* othersWroteIn(store, threads, person);
        return answer(why === undefined ? { othersWrote: false } : { othersWrote: true, why });
      }),
    );
  }),
);
