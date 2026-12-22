import { SideChatRpcs } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { ThreadRuntimes } from "../../runtime/thread-runtimes.ts";
import { logDefects } from "./common.ts";

/** `sideChat.*`: a thread's side chat, which `ThreadRuntimes.sideChats` runs. */
export const SideChatHandlersLive = SideChatRpcs.toLayer(
  Effect.gen(function* () {
    const { sideChats } = yield* ThreadRuntimes;
    return SideChatRpcs.of(
      logDefects(SideChatRpcs, {
        "sideChat.watch": ({ threadId }) => sideChats.watch(threadId),
        "sideChat.ask": ({ threadId, text, about }) => sideChats.ask(threadId, { text, about }),
        "sideChat.stop": ({ threadId }) => sideChats.stop(threadId),
        "sideChat.clear": ({ threadId }) => sideChats.clear(threadId),
      }),
    );
  }),
);
