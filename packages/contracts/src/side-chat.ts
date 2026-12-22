import * as Schema from "effect/Schema";
import { ThreadId } from "./ids.ts";

/** The longest question a side chat takes, and the longest passage it can be asked about. */
export const SIDE_CHAT_TEXT_MAX = 32_000;
/** How many messages a side chat keeps, the newest. */
export const SIDE_CHAT_KEPT = 200;

/** One thing the agent looked at for an answer: the tool, and the file or search it named. */
export const SideChatLook = Schema.Struct({
  tool: Schema.String,
  target: Schema.optionalKey(Schema.String),
});
export type SideChatLook = typeof SideChatLook.Type;

/** A question, or the answer to it: the answer so far while `SideChatState.status` isn't `idle`. */
export const SideChatMessage = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  /** A question's: the passage of the thread it is about. */
  about: Schema.optionalKey(Schema.String),
  /** An answer's: what the agent read for it, in order. */
  looks: Schema.optionalKey(Schema.Array(SideChatLook)),
  /** An answer's: why it ended early, `stopped` when the person stopped it. */
  ended: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("stopped") }),
      Schema.Struct({ kind: Schema.Literal("failed"), message: Schema.String }),
    ]),
  ),
  /** Epoch ms. */
  at: Schema.Number,
});
export type SideChatMessage = typeof SideChatMessage.Type;

/** `starting` while its session opens, `answering` while the agent works on the answer. */
export const SideChatStatus = Schema.Literals(["idle", "starting", "answering"]);
export type SideChatStatus = typeof SideChatStatus.Type;

/**
 * A thread's side chat as it stands, or one message of it that changed. A watch starts with
 * `state`, and sends another whenever anything but the answer's own words and looks changes.
 */
export const SideChatEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("state"),
    messages: Schema.Array(SideChatMessage),
    status: SideChatStatus,
    /** Why nothing can be asked beside this thread. */
    unavailable: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal("message"), message: SideChatMessage }),
]);
export type SideChatEvent = typeof SideChatEvent.Type;

export const SideChatFields = { threadId: ThreadId };

export const SideChatAskFields = {
  threadId: ThreadId,
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(SIDE_CHAT_TEXT_MAX)),
  about: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(SIDE_CHAT_TEXT_MAX))),
};
