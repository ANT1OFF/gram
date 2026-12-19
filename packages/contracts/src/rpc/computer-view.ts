import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import { InvalidState } from "../errors.ts";
import { ThreadId } from "../ids.ts";
import { errors } from "./shared.ts";

/** The private screen an agent drives: its size, whose it is and what was last done on it. */
export const ComputerScreenState = Schema.Struct({
  width: Schema.Number,
  height: Schema.Number,
  threadId: ThreadId,
  action: Schema.optionalKey(Schema.Struct({ summary: Schema.String, at: Schema.Number })),
});
export type ComputerScreenState = typeof ComputerScreenState.Type;

export const ComputerViewEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("screen"),
    screen: Schema.NullOr(ComputerScreenState),
    status: Schema.optionalKey(
      Schema.Union([
        Schema.Struct({ kind: Schema.Literal("starting") }),
        Schema.Struct({ kind: Schema.Literal("failed"), message: Schema.String }),
      ]),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("frame"),
    jpeg: Schema.String,
    width: Schema.Number,
    height: Schema.Number,
  }),
]);
export type ComputerViewEvent = typeof ComputerViewEvent.Type;

/**
 * The private screen an agent uses in the background, for a person to watch and stop: what it is
 * now, then each change and frame. Only the machine's own user reaches either call, and each is
 * recorded. Stop names the thread whose screen the caller saw, and ends no other's. `InvalidState`
 * where this server can run no such screen.
 */
export const ComputerViewRpcs = RpcGroup.make(
  Rpc.make("computerView.subscribe", {
    /** `frames: false` asks for the screen's state alone, which costs the server no captures. */
    payload: Schema.Struct({ frames: Schema.optionalKey(Schema.Boolean) }),
    success: ComputerViewEvent,
    error: errors(InvalidState),
    stream: true,
  }),
  Rpc.make("computerView.stop", {
    payload: Schema.Struct({ threadId: ThreadId }),
    error: errors(InvalidState),
  }),
);
