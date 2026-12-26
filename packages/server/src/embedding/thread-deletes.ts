import { ThreadId } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { attachmentsDir } from "../attachments/attachments.ts";
import { ServerConfig } from "../config.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { EventSink } from "./event-sink.ts";
import { answer, EmbedInbound, refusal } from "./inbound.ts";

const THREAD = /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,199}$/;

/** Serves `thread-deletes`; provides nothing. */
export const ThreadDeletesInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const config = yield* ServerConfig;
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const sink = Option.getOrUndefined(yield* Effect.serviceOption(EventSink));

    const remove = (id: ThreadId) =>
      Effect.gen(function* () {
        yield* runtimes.close(id).pipe(Effect.catchTag("ThreadNotFound", () => Effect.void));
        yield* store.eraseClosed(id);
        yield* Effect.promise(() =>
          rm(join(attachmentsDir(config.dataDir), id), {
            recursive: true,
            force: true,
            maxRetries: 10,
            retryDelay: 100,
          }),
        );
        return sink === undefined || (yield* sink.forgetThread(id));
      });

    yield* inbound.route("POST", "thread-deletes", (body) =>
      Effect.gen(function* () {
        const threadId = body?.["threadId"];
        if (typeof threadId !== "string" || !THREAD.test(threadId))
          return refusal(400, "`threadId` is a thread's id");
        return yield* remove(ThreadId.make(threadId)).pipe(
          Effect.map((whole) =>
            whole ? answer({ deleted: true }) : refusal(500, "the thread isn't all gone yet"),
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logError("a thread could not be deleted", cause).pipe(
                  Effect.as(refusal(500, "the thread isn't all gone yet")),
                ),
          ),
        );
      }),
    );
  }),
);
