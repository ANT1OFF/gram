import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import { InvalidState, ThreadNotFound } from "../errors.ts";
import { SideChatAskFields, SideChatEvent, SideChatFields } from "../side-chat.ts";
import { errors } from "./shared.ts";

/**
 * A thread's side chat: questions about it, answered by a session of its own that knows the
 * conversation and can only read. `clear` forgets it, its session included, so the next question
 * starts a new one. Nothing of it reaches the thread, its agent or the thread list.
 */
export const SideChatRpcs = RpcGroup.make(
  Rpc.make("sideChat.watch", {
    payload: SideChatFields,
    success: SideChatEvent,
    error: errors(ThreadNotFound),
    stream: true,
  }),
  Rpc.make("sideChat.ask", {
    payload: SideChatAskFields,
    success: Schema.Void,
    error: errors(ThreadNotFound, InvalidState),
  }),
  Rpc.make("sideChat.stop", {
    payload: SideChatFields,
    success: Schema.Void,
    error: errors(ThreadNotFound),
  }),
  Rpc.make("sideChat.clear", {
    payload: SideChatFields,
    success: Schema.Void,
    error: errors(ThreadNotFound),
  }),
);
